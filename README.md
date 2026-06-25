# Real-Time AI Agent Webinar Demo: LangGraph JS + MCP + SSE

This project is a complete, production-ready demonstration for a webinar explaining **real-time communication in AI agents**. It shows how to connect an AI agent to external systems (Jira) using the **Model Context Protocol (MCP)** and stream the agent's step-by-step execution timeline and live text generation to a browser using **Server-Sent Events (SSE)**.

---

## 1. Project Architecture

The application uses an asynchronous client-server architecture to decouple execution triggers from real-time events.

```mermaid
sequenceDiagram
    autonumber
    actor User as Browser (Frontend)
    participant Server as Express JS (Backend)
    participant Agent as LangGraph JS
    participant MCP as Jira MCP Server (Stdio)
    participant LLM as OpenRouter (API)

    User->>Server: GET /api/events (Establish SSE Connection)
    Server-->>User: event: setup (data: clientId)
    Note over User,Server: SSE Channel open & listening
    
    User->>Server: POST /api/chat {clientId, prompt}
    Server-->>User: 202 Accepted {status: "processing"}
    
    Note over Server,Agent: Server triggers Agent execution asynchronously
    
    Server->>User: event: agent_started
    
    rect rgb(30, 41, 59)
        Note over Agent,MCP: Tool Loop
        Agent->>MCP: List & Invoke Jira tools
        Server->>User: event: tool_started (JQL Search)
        MCP-->>Agent: Returns Bug listings
        Server->>User: event: tool_finished
    end
    
    Agent->>LLM: Generate summary (stream: true)
    
    rect rgb(15, 23, 42)
        Note over LLM,User: Live Token Stream
        LLM-->>Server: Token chunk
        Server-->>User: event: llm_token {token}
    end
    
    Server-->>User: event: agent_finished
```

### Key Architectural Concepts:
1. **SSE Decoupling**: Browser opens a persistent SSE connection via `GET /api/events`. The server yields a unique `clientId`. The prompt is submitted via `POST /api/chat` carrying the `clientId`. The Express server immediately returns `202 Accepted` and executes the LangGraph agent in the background, writing all execution events to the active SSE client response buffer.
2. **Dynamic Tool Mapping**: The agent connects to the Jira MCP server via Standard Input/Output (Stdio) transport, reads the advertised tools, translates their JSON-Schema schemas into Zod validation schemas, and registers them dynamically in LangGraph.
3. **LangGraph Event Streams**: We query LangGraph using the `streamEvents(..., { version: 'v2' })` API, matching events like `on_chain_start`, `on_tool_start`, `on_tool_end`, `on_chat_model_stream`, and `on_chain_end` directly to custom SSE events.

---

## 2. Folder Structure

```
.
├── package.json               # Dependencies and runner scripts
├── tsconfig.json              # TypeScript compilation setup
├── .env                       # Active environment variables
├── .env.example               # Config template
├── README.md                  # Detailed documentation (this file)
└── src/
    ├── index.ts               # Express.js REST and SSE server
    ├── agent.ts               # LangGraph agent definitions & dynamic tools
    ├── mcp-client.ts          # Generic Model Context Protocol stdio client
    ├── mock-jira-mcp-server.ts# Mock Jira MCP server for out-of-the-box demo
    └── public/                # Static frontend assets
        ├── index.html         # Glassmorphism dashboard layout
        ├── style.css          # Premium neon dark-mode CSS
        └── app.js             # EventSource client and UI updates
```

---

## 3. Configuration & Environment Variables

Create a `.env` file in the root directory (automatically created for you on initial run):

```ini
# Express Server Configuration
PORT=3000

# OpenRouter Configuration (OpenAI-Compatible LLM API provider)
OPENROUTER_API_KEY=your_openrouter_api_key_here
OPENROUTER_MODEL=google/gemini-2.5-flash

# Model Context Protocol (MCP) Mode Config
# If set to true, the client will spawn the local Mock Jira MCP Server.
# If set to false, it will spawn the official Atlassian Jira MCP Server.
USE_MOCK_JIRA=true

# Atlassian Jira Server configuration (required only if USE_MOCK_JIRA=false)
JIRA_URL=https://your-domain.atlassian.net
JIRA_EMAIL=your-jira-email@example.com
JIRA_API_TOKEN=your-jira-api-token-here
```

---

## 4. Setup & Running Instructions

### Prerequisites
* [Node.js](https://nodejs.org/) (v18 or higher recommended)
* An OpenRouter API Key (sign up free at [OpenRouter](https://openrouter.ai/))

### Step 1: Install Dependencies
Run the package installation:
```bash
npm install
```

### Step 2: Set your OpenRouter API Key
Open the [.env](file:///.env) file and add your OpenRouter API key:
```ini
OPENROUTER_API_KEY=your_actual_key_here
```

### Step 3: Launch the application
Start the development server (runs with automatic reload using `tsx`):
```bash
npm run dev
```

### Step 4: Run the Demo in Browser
Open your browser and navigate to:
```
http://localhost:3000
```
Click **"Run Agent Run"** to see the full real-time stream of the agent calling the Mock Jira Server, parsing the response, and writing the summaries token-by-token.

---

## 5. Integrating a Real Jira MCP Server

To connect the agent to a live Atlassian Jira workspace instead of the mock server:

1. **Get an Atlassian API Token**:
   * Log in to your Atlassian account.
   * Go to **Security > Create API Token**.
   * Copy the generated token.
2. **Update your `.env`**:
   * Set `USE_MOCK_JIRA=false`.
   * Fill in your Jira Cloud URL (e.g. `https://mycompany.atlassian.net`).
   * Enter your registered Jira email address.
   * Paste the Atlassian API Token.
3. **Restart the server**:
   ```bash
   npm run dev
   ```
The client will automatically download `mcp-jira-cloud-server` via `npx` and start it as a background subprocess using Stdio transport, connecting the agent to your live ticket backlog. You can customize the command and arguments via `JIRA_MCP_COMMAND` and `JIRA_MCP_ARGS` in your environment.

---

## 6. How LangGraph Events convert to Server-Sent Events

The table below explains how events generated in [agent.ts](file:///src/agent.ts) are intercepted in [index.ts](file:///src/index.ts) and translated to SSE packets:

| LangGraph `streamEvents` Event (`v2`) | Custom SSE Event | Payload Properties | Frontend Reaction in [app.js](file:///src/public/app.js) |
| :--- | :--- | :--- | :--- |
| `on_chain_start` (where name matches `"LangGraph"`) | `agent_started` | `{ message: string }` | Appends "⚡ Agent started" to the event timeline, clears the response console. |
| `on_tool_start` | `tool_started` | `{ tool: string, input: object }` | Appends "🛠️ Calling tool..." to timeline, lists tool parameters (e.g., JQL). |
| `on_tool_end` | `tool_finished` | `{ tool: string, output: string, summary: string }` | Appends "✅ Tool returned..." to timeline, showing number of bugs retrieved. |
| `on_chat_model_stream` | `llm_token` | `{ token: string }` | Appends token to cumulative text buffer, parses simple Markdown, and auto-scrolls. |
| `on_chain_end` (where name matches `"LangGraph"`) | `agent_finished` | `{ summary: string }` | Adds "🏁 Agent finished" to timeline. Enables buttons for next request. |
| (Any caught node execution error) | `error` | `{ message: string }` | Renders red warning text, lists failure details on timeline, resets UI state. |

---

## 7. Code Implementations Reference

Here are the direct clickable links to review the codebase files:
* **Package configuration**: [package.json](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/package.json)
* **TypeScript configuration**: [tsconfig.json](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/tsconfig.json)
* **Express Entrypoint**: [src/index.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/index.ts)
* **LangGraph Agent Workflow**: [src/agent.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/agent.ts)
* **MCP Client**: [src/mcp-client.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/mcp-client.ts)
* **Mock MCP Server subprocess**: [src/mock-jira-mcp-server.ts](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/mock-jira-mcp-server.ts)
* **HTML Interface**: [src/public/index.html](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/public/index.html)
* **CSS Styling**: [src/public/style.css](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/public/style.css)
* **Client script**: [src/public/app.js](file:///Users/artemreva/MyLocalDocuments/webinars/otus/DEV-AI-Agents/08-/demo/src/public/app.js)
