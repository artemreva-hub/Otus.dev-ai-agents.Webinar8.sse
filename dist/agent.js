import { Annotation, StateGraph, END } from "@langchain/langgraph";
import { HumanMessage, AIMessage, SystemMessage } from "@langchain/core/messages";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { ChatOpenAI } from "@langchain/openai";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import dotenv from "dotenv";
dotenv.config();
/**
 * Utility function to convert a standard JSON Schema input schema from MCP
 * to a Zod Object Schema that LangChain requires for StructuredTools.
 */
function jsonSchemaToZod(inputSchema) {
    const shape = {};
    const properties = inputSchema.properties || {};
    const required = inputSchema.required || [];
    for (const [key, prop] of Object.entries(properties)) {
        let fieldSchema;
        const p = prop;
        // Convert JSON schema types to Zod types
        if (p.type === "string") {
            fieldSchema = z.string();
        }
        else if (p.type === "number" || p.type === "integer") {
            fieldSchema = z.number();
        }
        else if (p.type === "boolean") {
            fieldSchema = z.boolean();
        }
        else if (p.type === "array") {
            fieldSchema = z.array(z.any());
        }
        else {
            // Fallback for nested objects or unknown types
            fieldSchema = z.any();
        }
        // Attach description for LLM's understanding if present
        if (p.description) {
            fieldSchema = fieldSchema.describe(p.description);
        }
        // Mark as optional if not in the required array
        if (!required.includes(key)) {
            fieldSchema = fieldSchema.optional();
        }
        shape[key] = fieldSchema;
    }
    return z.object(shape);
}
// Define the Agent's state using LangGraph Annotations
export const AgentState = Annotation.Root({
    messages: Annotation({
        reducer: (x, y) => x.concat(y),
        default: () => [],
    }),
    consecutiveToolErrors: Annotation({
        reducer: (_, y) => y,
        default: () => 0,
    }),
});
function createBaseModel(options) {
    return new ChatOpenAI({
        modelName: process.env.OPENROUTER_MODEL || "google/gemini-2.5-flash",
        apiKey: process.env.OPENROUTER_API_KEY,
        configuration: {
            baseURL: "https://openrouter.ai/api/v1",
            defaultHeaders: {
                "HTTP-Referer": "https://github.com/otus-demo/realtime-agent-mcp",
                "X-Title": "Realtime AI Agent Webinar Demo",
            }
        },
        temperature: 0.2,
        streaming: options?.streaming ?? true,
    });
}
export function createDispatcherModel() {
    return createBaseModel({ streaming: false });
}
export async function decideDispatcherRoute(dispatcherModel, prompt) {
    const sysPrompt = [
        "You are Agent A (Dispatcher).",
        "Route user prompts either to jira_analyst or dispatcher_direct.",
        "Return ONLY strict JSON with keys route and reason.",
        "Choose jira_analyst when prompt asks about Jira issues, bugs, tickets, boards, tasks, incidents, query/search/filter/list/summarize Jira data.",
        "Choose dispatcher_direct for general Q&A not requiring Jira tools.",
        "Example: {\"route\":\"jira_analyst\",\"reason\":\"Needs Jira tool data\"}",
    ].join(" ");
    const response = await dispatcherModel.invoke([
        new SystemMessage(sysPrompt),
        new HumanMessage(prompt),
    ]);
    const content = typeof response.content === "string"
        ? response.content
        : JSON.stringify(response.content);
    try {
        const parsed = JSON.parse(content);
        if (parsed.route === "jira_analyst" || parsed.route === "dispatcher_direct") {
            return {
                route: parsed.route,
                reason: parsed.reason || "Routed by dispatcher model",
            };
        }
    }
    catch {
        // Fallback below
    }
    const lower = prompt.toLowerCase();
    const jiraHint = ["jira", "bug", "ticket", "issue", "task", "jql", "incident"].some((keyword) => lower.includes(keyword));
    return jiraHint
        ? { route: "jira_analyst", reason: "Keyword fallback matched Jira-related intent" }
        : { route: "dispatcher_direct", reason: "Keyword fallback matched general prompt" };
}
export async function streamDispatcherReply(dispatcherModel, prompt, onToken) {
    const stream = await dispatcherModel.stream([
        new SystemMessage("You are Agent A (Dispatcher). Answer clearly and concisely in Russian."),
        new HumanMessage(prompt),
    ]);
    let fullText = "";
    for await (const chunk of stream) {
        const raw = chunk.content;
        const token = typeof raw === "string"
            ? raw
            : Array.isArray(raw)
                ? raw.map((part) => part?.text || "").join("")
                : "";
        if (!token)
            continue;
        fullText += token;
        onToken(token);
    }
    return fullText;
}
/**
 * Creates and compiles the LangGraph workflow with MCP tools.
 */
export async function createAgent(mcpClient) {
    // 1. Fetch the advertised tools from the MCP server
    const mcpTools = await mcpClient.listTools();
    const datetime = (new Date()).toLocaleString("ru-ru");
    console.log(`${datetime} [Agent] Dynamically registering ${mcpTools.length} tools from MCP Server...`);
    // Helper: check if text content signals an auth or fatal error
    function isAuthError(text) {
        const lower = text.toLowerCase();
        return lower.includes("401") || lower.includes("unauthorized") || lower.includes("authenticated");
    }
    function isToolError(text) {
        try {
            const json = JSON.parse(text);
            if (json.success === false && json.error)
                return true;
        }
        catch {
            // not JSON
        }
        const lower = text.toLowerCase();
        return lower.includes("error") && !lower.includes("successfully");
    }
    // 2. Map MCP tools to LangChain dynamic structured tools
    const langchainTools = mcpTools.map((mcpTool) => {
        const zodSchema = jsonSchemaToZod(mcpTool.inputSchema);
        const datetime = (new Date()).toLocaleString("ru-ru");
        console.log(`${datetime} [Agent] Registered MCP Tool: ${mcpTool.name}`);
        return new DynamicStructuredTool({
            name: mcpTool.name,
            description: mcpTool.description || `MCP Tool: ${mcpTool.name}`,
            schema: zodSchema,
            func: async (args) => {
                const mcpResult = await mcpClient.callTool(mcpTool.name, args);
                // Extract and join text blocks from MCP content format
                let textResponse = "";
                if (mcpResult && Array.isArray(mcpResult.content)) {
                    textResponse = mcpResult.content
                        .filter((chunk) => chunk.type === "text")
                        .map((chunk) => chunk.text)
                        .join("\n");
                }
                else {
                    textResponse = JSON.stringify(mcpResult);
                }
                if (mcpResult?.isError || isToolError(textResponse)) {
                    const prefix = `[CRITICAL_TOOL_ERROR] The tool "${mcpTool.name}" encountered a fatal error and cannot complete this request. `;
                    const suffix = "STOP attempting different tools. Report this error to the user.";
                    return prefix + textResponse + "\n" + suffix;
                }
                return textResponse;
            }
        });
    });
    // 3. Initialize the OpenAI-compatible Chat Model targeting OpenRouter
    const model = createBaseModel({ streaming: true });
    // Bind the tools to the model so the agent knows they are available
    const modelWithTools = model.bindTools(langchainTools);
    // 4. Define graph node functions
    // Model node: calls LLM and appends response message to state
    const callModel = async (state) => {
        const { messages, consecutiveToolErrors } = state;
        // If too many consecutive tool errors, abort with a final error message
        if (consecutiveToolErrors >= 2) {
            const errorMsg = new AIMessage({
                content: "I apologize, but I've encountered repeated errors while trying to connect to Jira. Most likely the API token is invalid or expired, or there's no permission to access Jira data. Please check your Jira credentials and try again.",
            });
            return { messages: [errorMsg], consecutiveToolErrors: 0 };
        }
        const response = await modelWithTools.invoke(messages);
        return { messages: [response], consecutiveToolErrors };
    };
    // Prebuilt ToolNode executes the corresponding tool, but we need to count errors
    const rawToolNode = new ToolNode(langchainTools);
    const trackedToolNode = async (state) => {
        // Run the tool node
        const result = await rawToolNode.invoke(state);
        const toolMsgs = result.messages || [];
        // Count errors in tool messages
        let errorCount = 0;
        for (const msg of toolMsgs) {
            if (msg.content && typeof msg.content === "string" && msg.content.includes("[CRITICAL_TOOL_ERROR]")) {
                errorCount++;
            }
        }
        const newConsecutive = errorCount > 0 ? (state.consecutiveToolErrors || 0) + errorCount : 0;
        return { messages: result.messages, consecutiveToolErrors: newConsecutive };
    };
    // Conditional routing edge
    const shouldContinue = (state) => {
        const { messages, consecutiveToolErrors } = state;
        const lastMessage = messages[messages.length - 1];
        // Abort loop on repeated tool failures
        if (consecutiveToolErrors >= 2) {
            return END;
        }
        // If the model output has tool calls, route to the 'tools' node
        if (lastMessage && lastMessage.tool_calls?.length > 0) {
            return "tools";
        }
        // Otherwise, terminate
        return END;
    };
    // 5. Build and compile the workflow
    const workflow = new StateGraph(AgentState)
        .addNode("agent", callModel)
        .addNode("tools", trackedToolNode)
        .addEdge("__start__", "agent")
        .addConditionalEdges("agent", shouldContinue)
        .addEdge("tools", "agent");
    const app = workflow.compile();
    return app;
}
