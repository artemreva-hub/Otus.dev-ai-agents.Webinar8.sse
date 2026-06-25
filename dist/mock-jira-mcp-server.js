import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
// Initialize the MCP Server
const server = new Server({
    name: "mock-jira-mcp-server",
    version: "1.0.0",
}, {
    capabilities: {
        tools: {},
    },
});
// Define Mock Data for Frontend Bugs
const MOCK_ISSUES = [
    {
        key: "FE-101",
        summary: "React component crash on dashboard load due to undefined user settings",
        status: "Open",
        priority: "Highest",
        assignee: "Alex Mercer",
        created: "2026-06-20T10:00:00.000Z",
        description: "When a user logs in for the first time without custom settings, the main dashboard throws a TypeError: Cannot read properties of undefined (reading 'theme'). This crashes the entire browser tab."
    },
    {
        key: "FE-102",
        summary: "Mobile menu navigation toggle button is unresponsive in Safari",
        status: "In Progress",
        priority: "High",
        assignee: "Sarah Connor",
        created: "2026-06-21T14:30:00.000Z",
        description: "The mobile hamburger menu does not open when tapped on iOS Safari. Looks like a z-index overlay issue blocking click events or a standard touch event listener bug."
    },
    {
        key: "FE-103",
        summary: "Slow rendering on ticket table when rendering more than 150 items",
        status: "Open",
        priority: "Medium",
        assignee: "Bruce Wayne",
        created: "2026-06-22T09:15:00.000Z",
        description: "The table component is re-rendering all rows on scroll. We need to implement virtual scrolling or optimize useMemo hooks on row elements."
    },
    {
        key: "FE-104",
        summary: "Broken styling on checkout form coupon input field on screen sizes < 600px",
        status: "To Do",
        priority: "Low",
        assignee: "Clark Kent",
        created: "2026-06-23T11:00:00.000Z",
        description: "The coupon code submit button wraps to the next line and overlaps the discount warning banner in portrait mode on mobile devices."
    }
];
// Register Tools Handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
        tools: [
            {
                name: "search_issues",
                description: "Search for Jira issues using a JQL (Jira Query Language) string. Useful for querying open bugs, assignments, or project status.",
                inputSchema: {
                    type: "object",
                    properties: {
                        jql: {
                            type: "string",
                            description: "JQL query (e.g., 'project = FRONTEND AND status != Closed AND text ~ \"bug\"')"
                        }
                    },
                    required: ["jql"]
                }
            },
            {
                name: "add_comment",
                description: "Add a comment to an existing Jira issue by its key.",
                inputSchema: {
                    type: "object",
                    properties: {
                        issueKey: {
                            type: "string",
                            description: "The issue key (e.g., 'FE-101')"
                        },
                        body: {
                            type: "string",
                            description: "The body text of the comment to add."
                        }
                    },
                    required: ["issueKey", "body"]
                }
            }
        ]
    };
});
// Register Tool Execution Handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
        if (name === "search_issues") {
            const jql = String(args?.jql || "").toLowerCase();
            // Simulate JQL filtering (very basic parser for the demo)
            let results = [...MOCK_ISSUES];
            if (jql.includes("open") || jql.includes("!= closed")) {
                results = results.filter(issue => issue.status !== "Closed");
            }
            if (jql.includes("frontend") || jql.includes("fe")) {
                // All mock issues are frontend-related in this demo
            }
            // Format return structure standard to Jira response
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            total: results.length,
                            issues: results.map(issue => ({
                                key: issue.key,
                                fields: {
                                    summary: issue.summary,
                                    status: { name: issue.status },
                                    priority: { name: issue.priority },
                                    assignee: issue.assignee ? { displayName: issue.assignee } : null,
                                    created: issue.created,
                                    description: issue.description
                                }
                            }))
                        }, null, 2)
                    }
                ]
            };
        }
        if (name === "add_comment") {
            const issueKey = String(args?.issueKey || "");
            const body = String(args?.body || "");
            const issueExists = MOCK_ISSUES.some(i => i.key === issueKey);
            if (!issueExists) {
                throw new McpError(ErrorCode.InvalidParams, `Issue with key ${issueKey} not found.`);
            }
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            id: "comment-mock-12345",
                            author: { displayName: "AI Webinar Agent" },
                            body: body,
                            created: new Date().toISOString()
                        }, null, 2)
                    }
                ]
            };
        }
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }
    catch (error) {
        if (error instanceof McpError) {
            throw error;
        }
        throw new McpError(ErrorCode.InternalError, error.message || "Internal tool execution error");
    }
});
// Run the Stdio Transport Server
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Mock Jira MCP Server running on Stdio Transport");
}
main().catch((error) => {
    console.error("Mock Jira MCP Server failed to start:", error);
    process.exit(1);
});
