import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import crypto from "crypto";
import dotenv from "dotenv";
import { HumanMessage } from "@langchain/core/messages";
import { JiraMcpClient } from "./mcp-client.js";
import { createAgent, createDispatcherModel, decideDispatcherRoute, streamDispatcherReply, } from "./agent.js";
dotenv.config();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 3000;
// Enable CORS and JSON parsing
app.use(cors());
app.use(express.json());
// Serve static frontend files
app.use(express.static(path.join(__dirname, "public")));
const clients = new Map();
// Global instances for MCP Client and LangGraph Agent
let mcpClient;
let agent;
let dispatcherModel;
function buildEnvelope(input) {
    return {
        messageId: crypto.randomUUID(),
        traceId: input.traceId,
        fromAgent: input.fromAgent,
        toAgent: input.toAgent,
        type: input.type,
        payload: {
            prompt: input.prompt,
            route: input.route,
            reason: input.reason,
        },
        timestamp: new Date().toISOString(),
    };
}
/**
 * Sends a structured SSE message to a specific client.
 */
function sendSSEEvent(clientId, type, data) {
    const client = clients.get(clientId);
    if (!client) {
        console.warn(`[SSE] Attempted to send event to disconnected client: ${clientId}`);
        return;
    }
    // Format standard Server-Sent Event block
    client.res.write(`event: ${type}\n`);
    client.res.write(`data: ${JSON.stringify(data)}\n\n`);
}
/**
 * SSE Connection Endpoint.
 * Browser connects here via `new EventSource('/api/events')`.
 */
app.get("/api/events", (req, res) => {
    // Set headers for Server-Sent Events
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        // Keep connection alive without buffering
        "X-Accel-Buffering": "no"
    });
    // Keep-alive heartbeat to prevent timeouts
    res.write(": ping\n\n");
    const clientId = crypto.randomUUID();
    clients.set(clientId, { id: clientId, res });
    console.log(`[SSE] Client connected. Assigned ID: ${clientId} (Total: ${clients.size})`);
    // Inform client of their ID so they can associate POST requests
    sendSSEEvent(clientId, "setup", { clientId });
    // Handle client disconnection
    req.on("close", () => {
        clients.delete(clientId);
        console.log(`[SSE] Client ${clientId} disconnected. (Total: ${clients.size})`);
    });
});
/**
 * Chat Submission Endpoint.
 * Initiates the LangGraph agent and streams events to the SSE socket.
 */
app.post("/api/chat", async (req, res) => {
    const { clientId, prompt } = req.body;
    if (!prompt || typeof prompt !== "string") {
        return res.status(400).json({ error: "Missing or invalid prompt in request body." });
    }
    if (!clientId || !clients.has(clientId)) {
        return res.status(400).json({ error: "Invalid or inactive client ID. Please connect to SSE first." });
    }
    // Acknowledge the request immediately (Asynchronous Processing pattern)
    res.status(202).json({ status: "processing", message: "Agent started running." });
    console.log(`[Server] Starting agent run for client ${clientId} with prompt: "${prompt}"`);
    try {
        sendSSEEvent(clientId, "agent_started", { message: "Agent execution started." });
        const traceId = crypto.randomUUID();
        const decision = await decideDispatcherRoute(dispatcherModel, prompt);
        const handoffRequest = buildEnvelope({
            traceId,
            fromAgent: "agent_dispatcher",
            toAgent: decision.route === "jira_analyst" ? "agent_jira_analyst" : "agent_dispatcher",
            type: "handoff_request",
            prompt,
            route: decision.route,
            reason: decision.reason,
        });
        sendSSEEvent(clientId, "a2a_handoff_started", handoffRequest);
        const handoffResult = buildEnvelope({
            traceId,
            fromAgent: "agent_dispatcher",
            toAgent: decision.route === "jira_analyst" ? "agent_jira_analyst" : "agent_dispatcher",
            type: "handoff_result",
            prompt,
            route: decision.route,
            reason: decision.reason,
        });
        sendSSEEvent(clientId, "a2a_handoff_completed", handoffResult);
        if (decision.route === "dispatcher_direct") {
            const summary = await streamDispatcherReply(dispatcherModel, prompt, (token) => {
                sendSSEEvent(clientId, "llm_token", { token });
            });
            sendSSEEvent(clientId, "agent_finished", { summary });
            return;
        }
        const eventStream = agent.streamEvents({ messages: [new HumanMessage(prompt)] }, { version: "v2", recursionLimit: 10 });
        for await (const event of eventStream) {
            const eventType = event.event;
            if (eventType === "on_tool_start") {
                sendSSEEvent(clientId, "tool_started", {
                    tool: event.name,
                    input: event.data.input
                });
            }
            else if (eventType === "on_tool_end") {
                let outputText = "";
                let rawOutput = event.data.output;
                if (rawOutput && typeof rawOutput === "object" && "content" in rawOutput) {
                    rawOutput = rawOutput.content;
                }
                try {
                    const parsed = JSON.parse(rawOutput);
                    outputText = parsed.total !== undefined ? `${parsed.total} issue(s) found` : "Completed successfully";
                }
                catch {
                    outputText = String(rawOutput).substring(0, 100) + "...";
                }
                sendSSEEvent(clientId, "tool_finished", {
                    tool: event.name,
                    output: rawOutput,
                    summary: outputText
                });
            }
            else if (eventType === "on_chat_model_stream") {
                const token = event.data.chunk?.content;
                if (token) {
                    sendSSEEvent(clientId, "llm_token", { token });
                }
            }
            else if (eventType === "on_chain_end" && event.name === "LangGraph") {
                const finalMessages = event.data.output?.messages || [];
                const lastMessage = finalMessages[finalMessages.length - 1];
                const summary = lastMessage ? lastMessage.content : "";
                sendSSEEvent(clientId, "agent_finished", { summary });
            }
        }
    }
    catch (error) {
        console.error(`[Server] Error processing agent run for client ${clientId}:`, error);
        sendSSEEvent(clientId, "error", { message: error.message || "An unexpected error occurred during execution." });
    }
});
/**
 * Realtime session bootstrap endpoint.
 * Returns ephemeral auth payload for browser-side WebRTC/WebSocket use.
 */
app.post("/api/realtime/session", async (req, res) => {
    const { clientId, voice } = req.body || {};
    const apiKey = process.env.OPENAI_API_KEY;
    const model = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime";
    const clientSecretsUrlRaw = process.env.OPENAI_REALTIME_CLIENT_SECRETS_URL || "https://api.openai.com/v1/realtime/client_secrets";
    console.log("[Realtime] Incoming /api/realtime/session request", {
        clientId,
        model,
        voice: voice || process.env.OPENAI_REALTIME_VOICE || "alloy",
        hasApiKey: Boolean(apiKey),
        clientSecretsUrlRaw,
    });
    if (!apiKey) {
        if (clientId && clients.has(clientId)) {
            sendSSEEvent(clientId, "realtime_session_error", {
                message: "OPENAI_API_KEY is missing on server",
            });
        }
        return res.status(500).json({ error: "OPENAI_API_KEY is missing on server" });
    }
    let clientSecretsUrl;
    try {
        clientSecretsUrl = new URL(clientSecretsUrlRaw).toString();
        console.log("[Realtime] Resolved client secrets URL", { clientSecretsUrl });
    }
    catch {
        const message = `Invalid OPENAI_REALTIME_CLIENT_SECRETS_URL: ${clientSecretsUrlRaw}`;
        console.error("[Realtime] URL validation failed", { clientSecretsUrlRaw });
        if (clientId && clients.has(clientId)) {
            sendSSEEvent(clientId, "realtime_session_error", { message });
        }
        return res.status(500).json({ error: message });
    }
    try {
        console.log("[Realtime] Creating OpenAI realtime client secret...");
        const realtimeResponse = await fetch(clientSecretsUrl, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                session: {
                    type: "realtime",
                    model,
                    audio: {
                        output: {
                            voice: voice || process.env.OPENAI_REALTIME_VOICE || "alloy",
                        },
                    },
                    instructions: "Ты — агент-диспетчер в демо OTUS. Отвечай кратко и структурно.",
                    turn_detection: {
                        type: "server_vad",
                        create_response: true,
                        interrupt_response: true,
                    },
                },
            }),
        });
        const payload = await realtimeResponse.json();
        console.log("[Realtime] OpenAI client secret response", {
            status: realtimeResponse.status,
            ok: realtimeResponse.ok,
            hasSessionId: Boolean(payload?.session_id || payload?.id),
            hasClientSecret: Boolean(payload?.value || payload?.client_secret?.value),
            errorMessage: payload?.error?.message || null,
        });
        if (!realtimeResponse.ok) {
            if (clientId && clients.has(clientId)) {
                sendSSEEvent(clientId, "realtime_session_error", {
                    message: payload?.error?.message || "Failed to create realtime session",
                });
            }
            return res.status(realtimeResponse.status).json({
                ...payload,
                debug: {
                    clientSecretsUrl,
                    status: realtimeResponse.status,
                },
            });
        }
        if (clientId && clients.has(clientId)) {
            sendSSEEvent(clientId, "realtime_session_started", {
                sessionId: payload?.session_id || payload?.id,
                model,
            });
        }
        return res.json(payload);
    }
    catch (error) {
        console.error("[Realtime] Unexpected error while creating session", {
            message: error?.message,
            name: error?.name,
            stack: error?.stack,
            clientSecretsUrlRaw,
        });
        if (clientId && clients.has(clientId)) {
            sendSSEEvent(clientId, "realtime_session_error", {
                message: error.message || "Realtime bootstrap failed",
            });
        }
        return res.status(500).json({ error: error.message || "Realtime bootstrap failed" });
    }
});
// Start express server and connect to MCP Server
async function startServer() {
    try {
        console.log("[Server] Starting MCP Client connection...");
        mcpClient = new JiraMcpClient();
        await mcpClient.connect();
        console.log("[Server] Compiling LangGraph Agent with MCP tools...");
        agent = await createAgent(mcpClient);
        dispatcherModel = createDispatcherModel();
        app.listen(PORT, () => {
            let datetime = (new Date()).toLocaleString("ru-ru");
            console.log(`${datetime} [Server] Web application running at http://localhost:${PORT}`);
        });
    }
    catch (error) {
        console.error("[Server] Startup failed:", error);
        process.exit(1);
    }
}
// Graceful Shutdown
process.on("SIGINT", async () => {
    console.log("\n[Server] Shutting down gracefully...");
    if (mcpClient) {
        await mcpClient.disconnect();
    }
    process.exit(0);
});
startServer();
