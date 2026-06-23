import { Annotation, StateGraph, END } from "@langchain/langgraph";
import { BaseMessage, HumanMessage, AIMessage, ToolMessage } from "@langchain/core/messages";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { ChatOpenAI } from "@langchain/openai";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { JiraMcpClient, McpTool } from "./mcp-client.js";
import dotenv from "dotenv";

dotenv.config();

/**
 * Utility function to convert a standard JSON Schema input schema from MCP
 * to a Zod Object Schema that LangChain requires for StructuredTools.
 */
function jsonSchemaToZod(inputSchema: McpTool["inputSchema"]): z.ZodObject<any> {
  const shape: Record<string, any> = {};
  const properties = inputSchema.properties || {};
  const required = inputSchema.required || [];

  for (const [key, prop] of Object.entries(properties)) {
    let fieldSchema: any;
    const p = prop as any;
    
    // Convert JSON schema types to Zod types
    if (p.type === "string") {
      fieldSchema = z.string();
    } else if (p.type === "number" || p.type === "integer") {
      fieldSchema = z.number();
    } else if (p.type === "boolean") {
      fieldSchema = z.boolean();
    } else if (p.type === "array") {
      fieldSchema = z.array(z.any());
    } else {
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
  messages: Annotation<BaseMessage[]>({
    reducer: (x, y) => x.concat(y),
    default: () => [],
  }),
});

/**
 * Creates and compiles the LangGraph workflow with MCP tools.
 */
export async function createAgent(mcpClient: JiraMcpClient) {
  // 1. Fetch the advertised tools from the MCP server
  const mcpTools = await mcpClient.listTools();
  console.log(`[Agent] Dynamically registering ${mcpTools.length} tools from MCP Server...`);

  // 2. Map MCP tools to LangChain dynamic structured tools
  const langchainTools = mcpTools.map((mcpTool) => {
    const zodSchema = jsonSchemaToZod(mcpTool.inputSchema);
    console.log(`[Agent] Registered MCP Tool: ${mcpTool.name}`);

    return new DynamicStructuredTool({
      name: mcpTool.name,
      description: mcpTool.description || `MCP Tool: ${mcpTool.name}`,
      schema: zodSchema,
      func: async (args) => {
        // Intercept arguments and delegate to the MCP Server client
        const mcpResult = await mcpClient.callTool(mcpTool.name, args);
        
        // Extract and join text blocks from MCP content format
        if (mcpResult && Array.isArray(mcpResult.content)) {
          const textResponse = mcpResult.content
            .filter((chunk: any) => chunk.type === "text")
            .map((chunk: any) => chunk.text)
            .join("\n");
          return textResponse;
        }
        return JSON.stringify(mcpResult);
      }
    });
  });

  // 3. Initialize the OpenAI-compatible Chat Model targeting OpenRouter
  const model = new ChatOpenAI({
    modelName: process.env.OPENROUTER_MODEL || "google/gemini-2.5-flash", // Good, fast model default for OpenRouter
    openAIApiKey: process.env.OPENROUTER_API_KEY,
    configuration: {
      baseURL: "https://openrouter.ai/api/v1",
      defaultHeaders: {
        "HTTP-Referer": "https://github.com/otus-demo/realtime-agent-mcp",
        "X-Title": "Realtime AI Agent Webinar Demo",
      }
    },
    temperature: 0.2,
    streaming: true,
  });

  // Bind the tools to the model so the agent knows they are available
  const modelWithTools = model.bindTools(langchainTools);

  // 4. Define graph node functions
  
  // Model node: calls LLM and appends response message to state
  const callModel = async (state: typeof AgentState.State) => {
    const { messages } = state;
    const response = await modelWithTools.invoke(messages);
    return { messages: [response] };
  };

  // Prebuilt ToolNode executes the corresponding tool
  const toolNode = new ToolNode(langchainTools);

  // Conditional routing edge
  const shouldContinue = (state: typeof AgentState.State) => {
    const { messages } = state;
    const lastMessage = messages[messages.length - 1];
    
    // If the model output has tool calls, route to the 'tools' node
    if (lastMessage && (lastMessage as any).tool_calls?.length > 0) {
      return "tools";
    }
    // Otherwise, terminate
    return END;
  };

  // 5. Build and compile the workflow
  const workflow = new StateGraph(AgentState)
    .addNode("agent", callModel)
    .addNode("tools", toolNode)
    .addEdge("__start__", "agent")
    .addConditionalEdges("agent", shouldContinue)
    .addEdge("tools", "agent");

  const app = workflow.compile();
  return app;
}
