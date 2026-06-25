import express, { Request, Response } from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import crypto from "crypto";
import dotenv from "dotenv";
import { HumanMessage } from "@langchain/core/messages";
import { JiraMcpClient } from "./mcp-client.js";
import { createAgent } from "./agent.js";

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

// Keep track of active Server-Sent Events (SSE) connections
interface ClientConnection {
  id: string;
  res: Response;
}
const clients = new Map<string, ClientConnection>();

// Global instances for MCP Client and LangGraph Agent
let mcpClient: JiraMcpClient;
let agent: any;

/**
 * Sends a structured SSE message to a specific client.
 */
function sendSSEEvent(clientId: string, type: string, data: any) {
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
app.get("/api/events", (req: Request, res: Response) => {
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
app.post("/api/chat", async (req: Request, res: Response) => {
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
    // Stream LangGraph event loop asynchronously
    const eventStream = agent.streamEvents(
      { messages: [new HumanMessage(prompt)] },
      { version: "v2", recursionLimit: 10 }
    );

    for await (const event of eventStream) {
      const eventType = event.event;

      // 1. Agent started
      if (eventType === "on_chain_start" && event.name === "LangGraph") {
        sendSSEEvent(clientId, "agent_started", { message: "Agent execution started." });
      }

      // 2. Tool starts execution
      else if (eventType === "on_tool_start") {
        sendSSEEvent(clientId, "tool_started", {
          tool: event.name,
          input: event.data.input
        });
      }

      // 3. Tool completes execution
      else if (eventType === "on_tool_end") {
        let outputText = "";
        let rawOutput = event.data.output;

        // Handle LangChain ToolMessage objects — extract content instead of stringifying
        if (rawOutput && typeof rawOutput === "object" && "content" in rawOutput) {
          rawOutput = rawOutput.content;
        }

        try {
          const parsed = JSON.parse(rawOutput);
          outputText = parsed.total !== undefined ? `${parsed.total} issue(s) found` : "Completed successfully";
        } catch {
          outputText = String(rawOutput).substring(0, 100) + "...";
        }

        sendSSEEvent(clientId, "tool_finished", {
          tool: event.name,
          output: rawOutput,
          summary: outputText
        });
      }

      // 4. Token streamed from OpenRouter model
      else if (eventType === "on_chat_model_stream") {
        const token = event.data.chunk?.content;
        if (token) {
          sendSSEEvent(clientId, "llm_token", { token });
        }
      }

      // 5. Agent completed execution
      else if (eventType === "on_chain_end" && event.name === "LangGraph") {
        const finalMessages = event.data.output?.messages || [];
        const lastMessage = finalMessages[finalMessages.length - 1];
        const summary = lastMessage ? lastMessage.content : "";
        
        sendSSEEvent(clientId, "agent_finished", { summary });
      }
    }
  } catch (error: any) {
    console.error(`[Server] Error processing agent run for client ${clientId}:`, error);
    sendSSEEvent(clientId, "error", { message: error.message || "An unexpected error occurred during execution." });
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

    app.listen(PORT, () => {
      let datetime = (new Date()).toLocaleString("ru-ru");
      console.log(`${datetime} [Server] Web application running at http://localhost:${PORT}`);
    });
  } catch (error) {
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
