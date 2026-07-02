// Frontend Application Logic for SSE + A2A + Realtime demo

let clientId = null;
let eventSource = null;
let isRunning = false;
let llmBuffer = "";

let runMode = "a2a_sse";
let rtcPeer = null;
let rtcDataChannel = null;
let rtcLocalStream = null;
let remoteAudioEl = null;
let micState = "not_requested";
let micMuted = false;

const statusDot = document.querySelector(".status-dot");
const statusText = document.querySelector(".status-text");
const clientUuid = document.getElementById("client-id");
const chatForm = document.getElementById("chat-form");
const promptInput = document.getElementById("prompt");
const submitBtn = document.getElementById("submit-btn");
const stopRealtimeBtn = document.getElementById("stop-realtime-btn");
const runModeSelect = document.getElementById("run-mode");
const micStatus = document.getElementById("mic-status");
const enableMicBtn = document.getElementById("enable-mic-btn");
const disableMicBtn = document.getElementById("disable-mic-btn");
const muteMicBtn = document.getElementById("mute-mic-btn");
const clearTimelineBtn = document.getElementById("clear-timeline-btn");
const clearOutputBtn = document.getElementById("clear-output-btn");
const timeline = document.getElementById("events-timeline");
const outputArea = document.getElementById("output-area");

function updateConnectionStatus(state, label) {
  statusDot.className = "status-dot";
  statusDot.classList.add(state);
  statusText.textContent = label;
}

function formatMarkdown(text) {
  let html = text;
  html = html.replace(/^### (.*$)/gim, "<h3>$1</h3>");
  html = html.replace(/^## (.*$)/gim, "<h2>$1</h2>");
  html = html.replace(/^# (.*$)/gim, "<h1>$1</h1>");
  html = html.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/`(.*?)`/g, '<code class="inline-code">$1</code>');
  html = html.replace(/^\s*[-*]\s+(.*)$/gim, "<li>$1</li>");
  html = html.replace(/(<li>.*<\/li>)/gms, "<ul>$1</ul>");
  return html;
}

function addTimelineItem(eventType, title, details = null) {
  const emptyPlaceholder = timeline.querySelector(".timeline-empty");
  if (emptyPlaceholder) emptyPlaceholder.remove();

  const item = document.createElement("div");
  item.className = `timeline-item ${eventType}`;

  const now = new Date();
  const timeStr = now.toTimeString().split(" ")[0];

  let detailsHtml = "";
  if (details) {
    const serializedDetails = typeof details === "object" ? JSON.stringify(details, null, 2) : String(details);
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
  timeline.scrollTop = timeline.scrollHeight;
}

function resetOutputPlaceholder(text = "Response will stream here...") {
  outputArea.innerHTML = `
    <div class="output-empty">
      <span class="empty-icon">✍️</span>
      <p>${text}</p>
    </div>
  `;
}

function appendToken(token) {
  const emptyState = outputArea.querySelector(".output-empty");
  if (emptyState) outputArea.innerHTML = "";

  llmBuffer += token;
  outputArea.innerHTML = formatMarkdown(llmBuffer);

  const container = outputArea.parentElement;
  container.scrollTop = container.scrollHeight;
}

function clearRunPanels() {
  llmBuffer = "";
  timeline.innerHTML = "";
  resetOutputPlaceholder("Agent is running...");
}

function clearTimeline() {
  timeline.innerHTML = "";
  timeline.appendChild(document.createElement("div")).className = "timeline-empty";
  timeline.querySelector(".timeline-empty").innerHTML = `
    <span class="empty-icon">⏳</span>
    <p>Awaiting prompt execution to stream trace...</p>
  `;
}

function clearOutput() {
  llmBuffer = "";
  resetOutputPlaceholder("Response will stream here once the agent finishes reading from Jira...");
}

function ensureRemoteAudioElement() {
  if (remoteAudioEl) return remoteAudioEl;
  remoteAudioEl = document.createElement("audio");
  remoteAudioEl.autoplay = true;
  remoteAudioEl.playsInline = true;
  remoteAudioEl.style.display = "none";
  document.body.appendChild(remoteAudioEl);
  return remoteAudioEl;
}

function resetRunState() {
  isRunning = false;
  submitBtn.disabled = false;
  submitBtn.querySelector("span").textContent = "Run Agent Run";

  if (runMode === "realtime" && rtcDataChannel && rtcDataChannel.readyState === "open") {
    updateConnectionStatus("running", "Realtime: Active");
    stopRealtimeBtn.disabled = false;
  } else {
    updateConnectionStatus("connected", "SSE: Connected");
    stopRealtimeBtn.disabled = true;
  }
}

function updateMicStatusUi() {
  micStatus.className = "mic-status";

  if (micState === "allowed" && micMuted) {
    micStatus.classList.add("muted");
    micStatus.textContent = "Muted";
  } else if (micState === "allowed") {
    micStatus.classList.add("allowed");
    micStatus.textContent = "Allowed";
  } else if (micState === "blocked") {
    micStatus.classList.add("blocked");
    micStatus.textContent = "Blocked";
  } else {
    micStatus.classList.add("neutral");
    micStatus.textContent = "Not requested";
  }

  muteMicBtn.disabled = !(rtcLocalStream && rtcLocalStream.getAudioTracks().length > 0);
  disableMicBtn.disabled = !(rtcLocalStream && rtcLocalStream.getAudioTracks().length > 0);
  muteMicBtn.textContent = micMuted ? "Unmute" : "Mute";
}

async function ensureMicrophoneStream(showTimelineEvents = true) {
  if (rtcLocalStream && rtcLocalStream.getAudioTracks().length > 0) {
    micState = "allowed";
    updateMicStatusUi();
    return rtcLocalStream;
  }

  try {
    rtcLocalStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    micState = "allowed";
    micMuted = false;
    updateMicStatusUi();
    if (showTimelineEvents) {
      addTimelineItem("realtime", "🎤 Microphone enabled");
    }
    return rtcLocalStream;
  } catch {
    micState = "blocked";
    micMuted = false;
    updateMicStatusUi();
    if (showTimelineEvents) {
      addTimelineItem("error", "❌ Microphone access denied", "Browser blocked microphone access");
    }
    return null;
  }
}

function toggleMute() {
  if (!rtcLocalStream) return;
  const tracks = rtcLocalStream.getAudioTracks();
  if (!tracks.length) return;

  micMuted = !micMuted;
  tracks.forEach((track) => {
    track.enabled = !micMuted;
  });

  updateMicStatusUi();
  addTimelineItem("realtime", micMuted ? "🔇 Microphone muted" : "🔊 Microphone unmuted");
}

function disableMicrophone(showTimelineEvent = true) {
  if (rtcLocalStream) {
    rtcLocalStream.getTracks().forEach((track) => track.stop());
  }

  rtcLocalStream = null;
  micState = "not_requested";
  micMuted = false;
  updateMicStatusUi();

  if (showTimelineEvent) {
    addTimelineItem("realtime", "🎤❌ Microphone released");
  }
}

function setupSSEHandlers() {
  eventSource.addEventListener("setup", (event) => {
    const data = JSON.parse(event.data);
    clientId = data.clientId;
    clientUuid.textContent = clientId;
  });

  eventSource.addEventListener("agent_started", (event) => {
    const data = JSON.parse(event.data);
    updateConnectionStatus("running", runMode === "realtime" ? "Realtime: Running" : "A2A/SSE: Running");
    addTimelineItem("agent_started", "⚡ Agent started", data.message);
  });

  eventSource.addEventListener("tool_started", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("tool_started", `🛠️ Calling tool "${data.tool}"`, data.input);
  });

  eventSource.addEventListener("tool_finished", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("tool_finished", `✅ Tool "${data.tool}" completed`, {
      summary: data.summary,
      rawOutputLength: data.output ? data.output.length : 0,
    });
  });

  eventSource.addEventListener("llm_token", (event) => {
    const data = JSON.parse(event.data);
    appendToken(data.token);
  });

  eventSource.addEventListener("a2a_handoff_started", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("a2a_handoff", "🔀 A2A handoff started", {
      from: data.fromAgent,
      to: data.toAgent,
      route: data.payload?.route,
      reason: data.payload?.reason,
      traceId: data.traceId,
    });
  });

  eventSource.addEventListener("a2a_handoff_completed", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("a2a_handoff", "✅ A2A handoff completed", {
      from: data.fromAgent,
      to: data.toAgent,
      route: data.payload?.route,
      reason: data.payload?.reason,
      traceId: data.traceId,
    });
  });

  eventSource.addEventListener("realtime_session_started", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("realtime", "🎙️ Realtime session created", data);
  });

  eventSource.addEventListener("realtime_session_error", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("error", "❌ Realtime session error", data.message);
  });

  eventSource.addEventListener("agent_finished", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("agent_finished", "🏁 Agent finished");

    if (outputArea.querySelector(".output-empty")) {
      outputArea.innerHTML = formatMarkdown(data.summary || "Finished with no output.");
    }

    resetRunState();
  });

  eventSource.addEventListener("error", (event) => {
    const data = JSON.parse(event.data);
    addTimelineItem("error", "❌ Agent error", data.message);

    if (outputArea.querySelector(".output-empty")) {
      outputArea.innerHTML = `<div style="color: var(--status-red)">Error: ${data.message}</div>`;
    }

    resetRunState();
  });
}

function initializeSSE() {
  eventSource = new EventSource("/api/events");

  eventSource.onopen = () => {
    updateConnectionStatus("connected", "SSE: Connected");
  };

  eventSource.onerror = () => {
    updateConnectionStatus("disconnected", "SSE: Disconnected");
    clientUuid.textContent = "Reconnecting...";
  };

  setupSSEHandlers();
}

async function triggerSSEAgent(prompt) {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId, prompt }),
  });

  if (!response.ok) {
    const errorData = await response.json();
    throw new Error(errorData.error || "Failed to trigger agent");
  }

  addTimelineItem("setup", "📤 Request accepted by backend", await response.json());
}

function getRealtimeText(eventPayload) {
  if (eventPayload?.delta) return eventPayload.delta;
  if (typeof eventPayload?.text === "string") return eventPayload.text;
  if (Array.isArray(eventPayload?.content)) {
    return eventPayload.content.map((entry) => entry?.text || "").join("");
  }
  return "";
}

async function stopRealtimeSession() {
  if (rtcDataChannel && rtcDataChannel.readyState === "open") {
    rtcDataChannel.close();
  }
  if (rtcPeer) {
    rtcPeer.close();
  }
  if (rtcLocalStream) {
    rtcLocalStream.getTracks().forEach((track) => track.stop());
  }

  rtcDataChannel = null;
  rtcPeer = null;
  disableMicrophone(false);

  stopRealtimeBtn.disabled = true;
  updateConnectionStatus("connected", "SSE: Connected");
  addTimelineItem("realtime", "⏹️ Realtime session closed");
}

async function startRealtimeSession(prompt) {
  if (!clientId) {
    throw new Error("SSE connection not established yet");
  }

  addTimelineItem("realtime", "🚀 Realtime startup initiated");

  addTimelineItem("realtime", "🌐 Requesting backend realtime session...");
  const response = await fetch("/api/realtime/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId }),
  });

  const session = await response.json();
  if (!response.ok) {
    throw new Error(session?.error?.message || session?.error || "Realtime session bootstrap failed");
  }
  addTimelineItem("realtime", "✅ Backend session bootstrap completed", {
    sessionId: session?.id,
    model: session?.model,
  });

  const ephemeralKey = session?.value || session?.client_secret?.value;
  const model = session?.session?.model || session?.model;
  if (!ephemeralKey) {
    throw new Error("No ephemeral realtime key in session payload");
  }

  addTimelineItem("realtime", "🧩 Creating RTCPeerConnection");
  
  // Check if browser supports RTCPeerConnection
  if (!window.RTCPeerConnection) {
    throw new Error("RTCPeerConnection is not supported in this browser. Please use a modern browser like Chrome, Firefox, Safari, or Edge.");
  }
  
  rtcPeer = new RTCPeerConnection();
  rtcDataChannel = rtcPeer.createDataChannel("oai-events");

  rtcPeer.onconnectionstatechange = () => {
    addTimelineItem("realtime", "🔗 Peer connection state", { state: rtcPeer.connectionState });
  };

  rtcPeer.oniceconnectionstatechange = () => {
    addTimelineItem("realtime", "🧊 ICE state", { state: rtcPeer.iceConnectionState });
  };

  rtcDataChannel.onopen = () => {
    addTimelineItem("realtime", "📡 Realtime data channel opened");
    updateConnectionStatus("running", "Realtime: Active");
    stopRealtimeBtn.disabled = false;

    rtcDataChannel.send(JSON.stringify({
      type: "session.update",
      session: {
        instructions: prompt || "You are a voice assistant. Answer briefly and to the point in English.",
        turn_detection: {
          type: "server_vad",
          create_response: true,
          interrupt_response: true,
        },
      },
    }));

    if (prompt) {
      rtcDataChannel.send(JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: prompt }],
        },
      }));

      rtcDataChannel.send(JSON.stringify({
        type: "response.create",
        response: {
          modalities: ["text", "audio"],
        },
      }));
    }
  };

  rtcDataChannel.onmessage = (message) => {
    try {
      const event = JSON.parse(message.data);
      const text = getRealtimeText(event);
      if (text) appendToken(text);

      if (event.type === "session.created" || event.type === "session.updated") {
        addTimelineItem("realtime", `⚙️ ${event.type}`);
      }

      if (event.type === "input_audio_buffer.speech_started") {
        addTimelineItem("realtime", "🗣️ Speech started");
      }

      if (event.type === "input_audio_buffer.speech_stopped") {
        addTimelineItem("realtime", "🤫 Speech stopped");
      }

      if (event.type === "response.done") {
        addTimelineItem("agent_finished", "🏁 Realtime response completed");
        resetRunState();
      }

      if (event.type === "error") {
        addTimelineItem("error", "❌ Realtime event error", event.error || event);
      }
    } catch (error) {
      console.error("Failed to parse realtime event", error);
    }
  };

  rtcDataChannel.onerror = (event) => {
    addTimelineItem("error", "❌ Data channel error", String(event?.type || "unknown"));
  };

  rtcDataChannel.onclose = () => {
    addTimelineItem("realtime", "📪 Realtime data channel closed");
  };

  const audioEl = ensureRemoteAudioElement();
  rtcPeer.ontrack = (event) => {
    addTimelineItem("realtime", "🔊 Remote audio track received");
    audioEl.srcObject = event.streams[0];
    audioEl.play().catch(() => {
      addTimelineItem("error", "❌ Audio autoplay blocked", "Browser blocked autoplay. Interact with page and retry.");
    });
  };

  const micStream = await ensureMicrophoneStream(false);
  if (micStream) {
    micStream.getTracks().forEach((track) => rtcPeer.addTrack(track, micStream));
    addTimelineItem("realtime", "🎤 Realtime using microphone track");
  } else {
    addTimelineItem("realtime", "ℹ️ No microphone access, text-only realtime mode");
  }

  const offer = await rtcPeer.createOffer();
  addTimelineItem("realtime", "📝 Local SDP offer created");
  await rtcPeer.setLocalDescription(offer);
  addTimelineItem("realtime", "✅ Local description set");

  addTimelineItem("realtime", "🌐 Sending SDP to OpenAI Realtime calls endpoint...");
  const sdpResponse = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    body: offer.sdp,
    headers: {
      Authorization: `Bearer ${ephemeralKey}`,
      "Content-Type": "application/sdp",
    },
  });

  if (!sdpResponse.ok) {
    const text = await sdpResponse.text();
    throw new Error(`Realtime SDP handshake failed: ${text}`);
  }
  addTimelineItem("realtime", "✅ OpenAI SDP answer received");

  const answer = {
    type: "answer",
    sdp: await sdpResponse.text(),
  };
  await rtcPeer.setRemoteDescription(answer);
  addTimelineItem("realtime", "🔗 Realtime WebRTC connected", { model });

  setTimeout(() => {
    if (rtcDataChannel && rtcDataChannel.readyState !== "open") {
      addTimelineItem("error", "⏱️ Data channel open timeout", {
        readyState: rtcDataChannel.readyState,
        connectionState: rtcPeer?.connectionState,
        iceConnectionState: rtcPeer?.iceConnectionState,
      });
    }
  }, 8000);
}

async function handleSubmit(event) {
  event.preventDefault();
  if (isRunning) return;

  const prompt = promptInput.value.trim();

  if (!clientId) {
    alert("SSE connection not established yet. Please wait a moment.");
    return;
  }

  runMode = runModeSelect.value;
  if (runMode !== "realtime" && !prompt) return;
  isRunning = true;
  submitBtn.disabled = true;
  submitBtn.querySelector("span").textContent = "Executing...";
  clearRunPanels();
  addTimelineItem("setup", "📤 Request started", { prompt, mode: runMode });

  try {
    if (runMode === "realtime") {
      await startRealtimeSession(prompt);
      return;
    }

    await triggerSSEAgent(prompt);
  } catch (error) {
    addTimelineItem("error", "Submission failed", error.message || String(error));
    resetRunState();
  }
}

chatForm.addEventListener("submit", handleSubmit);

runModeSelect.addEventListener("change", () => {
  runMode = runModeSelect.value;
  if (runMode === "realtime") {
    promptInput.placeholder = "e.g. Analyze Jira bugs and voice the priorities";
  } else {
    promptInput.placeholder = "e.g. Find open frontend bugs in Jira and summarize them...";
  }
});

stopRealtimeBtn.addEventListener("click", stopRealtimeSession);
enableMicBtn.addEventListener("click", async () => {
  await ensureMicrophoneStream(true);
  
  // Automatically start realtime session when mic is enabled
  if (micState === "allowed" && !isRunning && !rtcDataChannel) {
    runMode = "realtime";
    runModeSelect.value = "realtime";
    const prompt = promptInput.value.trim() || "";
    isRunning = true;
    submitBtn.disabled = true;
    submitBtn.querySelector("span").textContent = "Executing...";
    clearRunPanels();
    addTimelineItem("setup", "📤 Auto-starting realtime session", { mode: "realtime" });
    
    try {
      await startRealtimeSession(prompt);
    } catch (error) {
      addTimelineItem("error", "Auto-start failed", error.message || String(error));
      resetRunState();
    }
  }
});
disableMicBtn.addEventListener("click", () => {
  disableMicrophone(true);
});
muteMicBtn.addEventListener("click", toggleMute);
clearTimelineBtn.addEventListener("click", clearTimeline);
clearOutputBtn.addEventListener("click", clearOutput);

window.addEventListener("beforeunload", () => {
  if (eventSource) {
    eventSource.close();
  }
});

window.addEventListener("DOMContentLoaded", () => {
  initializeSSE();
  updateMicStatusUi();
});
