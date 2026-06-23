// Frontend Application Logic for SSE Real-time Agent Streaming

let clientId = null;
let eventSource = null;
let isRunning = false;

// DOM Elements
const statusDot = document.querySelector(".status-dot");
const statusText = document.querySelector(".status-text");
const clientUuid = document.getElementById("client-id");
const chatForm = document.getElementById("chat-form");
const promptInput = document.getElementById("prompt");
const submitBtn = document.getElementById("submit-btn");
const timeline = document.getElementById("events-timeline");
const outputArea = document.getElementById("output-area");

/**
 * Updates the connection status indicator badge.
 */
function updateConnectionStatus(state, label) {
  statusDot.className = "status-dot";
  statusDot.classList.add(state);
  statusText.textContent = label;
}

/**
 * Simple client-side Markdown formatter to render LLM summaries beautifully.
 */
function formatMarkdown(text) {
  let html = text;
  
  // Format Headings
  html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
  html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
  html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');
  
  // Format Bold text
  html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  
  // Format inline code blocks
  html = html.replace(/`(.*?)`/g, '<code class="inline-code">$1</code>');
  
  // Format lists (multiline replacement)
  // First, identify lines starting with - or * and wrap them in <li>
  html = html.replace(/^\s*[-*]\s+(.*)$/gim, '<li>$1</li>');
  // Then wrap adjacent <li> elements in a <ul> (rough implementation)
  html = html.replace(/(<li>.*<\/li>)/gms, '<ul>$1</ul>');
  
  return html;
}

/**
 * Appends a new item to the Event Timeline.
 */
function addTimelineItem(eventType, title, details = null) {
  // Remove empty placeholder if it exists
  const emptyPlaceholder = timeline.querySelector(".timeline-empty");
  if (emptyPlaceholder) {
    emptyPlaceholder.remove();
  }

  const item = document.createElement("div");
  item.className = `timeline-item ${eventType}`;

  const now = new Date();
  const timeStr = now.toTimeString().split(" ")[0]; // HH:MM:SS

  let detailsHtml = "";
  if (details) {
    const serializedDetails = typeof details === "object" 
      ? JSON.stringify(details, null, 2) 
      : String(details);
    detailsHtml = `<pre class="timeline-details">${serializedDetails}</pre>`;
  }

  item.innerHTML = `
    <div class="timeline-time">${timeStr}</div>
    <div class="timeline-content">
      <div class="timeline-title">${title}</div>
      ${detailsHtml}
    </div>
  `;

  timeline.appendChild(item);
  
  // Auto-scroll timeline to the bottom
  timeline.scrollTop = timeline.scrollHeight;
}

/**
 * Initializes the Server-Sent Events connection.
 */
function initializeSSE() {
  console.log("Connecting to SSE event stream...");
  eventSource = new EventSource("/api/events");

  // Connection opened
  eventSource.onopen = () => {
    console.log("SSE Connection opened.");
    updateConnectionStatus("connected", "SSE: Connected");
  };

  // Connection encountered an error
  eventSource.onerror = (error) => {
    console.error("SSE Connection error:", error);
    updateConnectionStatus("disconnected", "SSE: Disconnected");
    clientUuid.textContent = "Reconnecting...";
  };

  // 1. Setup Event (Returns the allocated Client UUID)
  eventSource.addEventListener("setup", (event) => {
    const data = JSON.parse(event.data);
    clientId = data.clientId;
    clientUuid.textContent = clientId;
    console.log("Client SSE established. ID:", clientId);
  });

  // 2. Agent Started
  eventSource.addEventListener("agent_started", (event) => {
    const data = JSON.parse(event.data);
    updateConnectionStatus("running", "Agent running...");
    addTimelineItem("agent_started", "⚡ LangGraph agent started", data.message);
  });

  // 3. Tool Started
  eventSource.addEventListener("tool_started", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("tool_started", `🛠️ Calling tool "${data.tool}"`, data.input);
  });

  // 4. Tool Finished
  eventSource.addEventListener("tool_finished", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("tool_finished", `✅ Tool "${data.tool}" returned data`, {
      summary: data.summary,
      rawOutputLength: data.output ? data.output.length : 0
    });
  });

  // 5. LLM Token Streamed
  let llmBuffer = "";
  eventSource.addEventListener("llm_token", (event) => {
    const data = JSON.parse(event.data);
    
    // Clear output empty state on first token arrival
    const emptyState = outputArea.querySelector(".output-empty");
    if (emptyState) {
      outputArea.innerHTML = "";
    }

    // Append token to buffer and render
    llmBuffer += data.token;
    outputArea.innerHTML = formatMarkdown(llmBuffer);

    // Auto-scroll the output container
    const container = outputArea.parentElement;
    container.scrollTop = container.scrollHeight;
  });

  // 6. Agent Finished
  eventSource.addEventListener("agent_finished", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("agent_finished", "🏁 Agent successfully finished.");
    
    // Final render check (if buffer was empty)
    if (outputArea.querySelector(".output-empty")) {
      outputArea.innerHTML = formatMarkdown(data.summary || "Finished with no output.");
    }
    
    resetRunState();
  });

  // 7. Error Event
  eventSource.addEventListener("error", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("error", "❌ Agent error encountered", data.message);
    
    // If output is empty, display the error in the output box too
    if (outputArea.querySelector(".output-empty")) {
      outputArea.innerHTML = `<div style="color: var(--status-red)">Error: ${data.message}</div>`;
    }
    
    resetRunState();
  });
}

/**
 * Resets form state after agent terminates.
 */
function resetRunState() {
  isRunning = false;
  submitBtn.disabled = false;
  submitBtn.querySelector("span").textContent = "Run Agent Run";
  updateConnectionStatus("connected", "SSE: Connected");
}

/**
 * Handles Prompt Form submission.
 */
async function handleSubmit(event) {
  event.preventDefault();

  if (isRunning) return;
  if (!clientId) {
    alert("SSE connection not established yet. Please wait a moment.");
    return;
  }

  const prompt = promptInput.value.trim();
  if (!prompt) return;

  // Set running state and disable triggers
  isRunning = true;
  submitBtn.disabled = true;
  submitBtn.querySelector("span").textContent = "Executing...";

  // Clear visual panels for fresh run
  timeline.innerHTML = "";
  outputArea.innerHTML = `
    <div class="output-empty">
      <span class="empty-icon">⏳</span>
      <p>Agent is starting and fetching data from Jira...</p>
    </div>
  `;

  addTimelineItem("setup", "📤 Request sent to server", { prompt });

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientId,
        prompt
      })
    });

    if (!response.ok) {
      const errorData = await response.json();
      throw new Error(errorData.error || "Failed to trigger agent");
    }

    const result = await response.json();
    console.log("Chat accepted by server:", result);

  } catch (error) {
    console.error("Submit error:", error);
    addTimelineItem("error", "Submission failed", error.message);
    resetRunState();
  }
}

// Attach Event Listeners
chatForm.addEventListener("submit", handleSubmit);

// Initialize SSE on Page Load
window.addEventListener("DOMContentLoaded", () => {
  initializeSSE();
});
