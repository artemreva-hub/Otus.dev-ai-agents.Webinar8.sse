import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import dotenv from "dotenv";
dotenv.config();
export class JiraMcpClient {
    client = null;
    transport = null;
    /**
     * Connect to the MCP Jira server via stdio transport.
     * Spawns the mock server if USE_MOCK_JIRA is true or real Jira credentials are empty.
     */
    async connect() {
        const useMock = process.env.USE_MOCK_JIRA === "true" || !process.env.JIRA_URL;
        let command = "node";
        let args = [];
        // Build environments explicitly
        const env = {
            PATH: process.env.PATH || "",
            ...process.env
        };
        if (useMock) {
            console.log("[MCP Client] Connecting to MOCK Jira MCP Server subprocess...");
            command = "node";
            args = ["--import", "tsx", "src/mock-jira-mcp-server.ts"];
        }
        else {
            console.log("[MCP Client] Connecting to REAL Atlassian Jira MCP Server...");
            command = process.env.JIRA_MCP_COMMAND || "node";
            args = process.env.JIRA_MCP_ARGS
                ? JSON.parse(process.env.JIRA_MCP_ARGS)
                : ["node_modules/mcp-jira-cloud-server/dist/index.js"];
            env.JIRA_URL = process.env.JIRA_URL || "";
            env.JIRA_EMAIL = process.env.JIRA_EMAIL || "";
            env.JIRA_USER_EMAIL = process.env.JIRA_USER_EMAIL || process.env.JIRA_EMAIL || "";
            env.JIRA_API_TOKEN = process.env.JIRA_API_TOKEN || "";
            // Map keys expected by mcp-jira-cloud-server
            const jiraUrl = (process.env.ATLASSIAN_SITE_NAME || process.env.JIRA_URL || "").trim();
            env.ATLASSIAN_SITE_NAME = jiraUrl.replace(/^https?:\/\//, "");
            env.ATLASSIAN_USER_EMAIL = process.env.ATLASSIAN_USER_EMAIL || process.env.JIRA_EMAIL || "";
            env.ATLASSIAN_API_TOKEN = process.env.ATLASSIAN_API_TOKEN || process.env.JIRA_API_TOKEN || "";
        }
        this.transport = new StdioClientTransport({
            command,
            args,
            env
        });
        this.client = new Client({
            name: "realtime-webinar-client",
            version: "1.0.0",
        }, {
            capabilities: {
                tools: {},
            },
        });
        try {
            await this.client.connect(this.transport);
            console.log("[MCP Client] Successfully connected to Jira MCP Server.");
        }
        catch (err) {
            console.error("[MCP Client] Connection error:", err);
            throw err;
        }
    }
    /**
     * Retrieves tools advertised by the Jira MCP Server.
     */
    async listTools() {
        if (!this.client) {
            throw new Error("MCP Client not connected. Call connect() first.");
        }
        const response = await this.client.listTools();
        return response.tools;
    }
    /**
     * Invokes a tool on the Jira MCP server.
     */
    async callTool(name, args) {
        if (!this.client) {
            throw new Error("MCP Client not connected. Call connect() first.");
        }
        console.log(`[MCP Client] Invoking tool "${name}" with args:`, JSON.stringify(args));
        return await this.client.callTool({
            name,
            arguments: args
        });
    }
    /**
     * Closes transport and terminates the subprocess.
     */
    async disconnect() {
        try {
            if (this.transport) {
                await this.transport.close();
            }
        }
        catch (err) {
            console.error("[MCP Client] Error during disconnect:", err);
        }
        finally {
            this.client = null;
            this.transport = null;
            console.log("[MCP Client] Disconnected and transport closed.");
        }
    }
}
