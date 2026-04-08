const statusEl = document.getElementById("status");
const logEl = document.getElementById("log");
const apiKeyEl = document.getElementById("apiKey");
const modelEl = document.getElementById("model");
const connectBtn = document.getElementById("connectBtn");
const textPingBtn = document.getElementById("textPingBtn");
const toggleSilentBtn = document.getElementById("toggleSilentBtn");
const dumpPresenceBtn = document.getElementById("dumpPresenceBtn");
const disconnectBtn = document.getElementById("disconnectBtn");
const startMicBtn = document.getElementById("startMicBtn");
const stopMicBtn = document.getElementById("stopMicBtn");
const presenceChatEl = document.getElementById("presenceChat");
const clearPresenceChatBtn = document.getElementById("clearPresenceChatBtn");
const presenceTuningChatEl = document.getElementById("presenceTuningChat");
const presenceTuningInputEl = document.getElementById("presenceTuningInput");
const presenceTuningSendBtn = document.getElementById("presenceTuningSendBtn");
const presenceFileWarningEl = document.getElementById("presenceFileWarning");
const presenceInjectLogEl = document.getElementById("presenceInjectLog");
const presenceInjectInputEl = document.getElementById("presenceInjectInput");
const presenceInjectSendBtn = document.getElementById("presenceInjectSendBtn");
const presenceApiBaseWrap = document.getElementById("presenceApiBaseWrap");
const presenceApiBaseInput = document.getElementById("presenceApiBaseInput");
const presenceApiBaseSaveBtn = document.getElementById("presenceApiBaseSaveBtn");

const PRESENCE_API_BASE_KEY = "geminiLivePresenceApiBase";

function getPresenceApiBaseOrigin() {
  try {
    const raw = localStorage.getItem(PRESENCE_API_BASE_KEY);
    if (!raw || !String(raw).trim()) return "";
    const parsed = new URL(String(raw).trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    const o = parsed.origin;
    if (o === window.location.origin) return "";
    return o;
  } catch {
    return "";
  }
}

function presenceApiUrl(path) {
  const p = path.startsWith("/") ? path : `/${path}`;
  const base = getPresenceApiBaseOrigin();
  if (!base) return p;
  return `${base}${p}`;
}

function presenceApiEffectiveLabel() {
  const b = getPresenceApiBaseOrigin();
  return b || window.location.origin;
}

/** Opaque session id for persistence / analytics (B). Returns null until we wire Live session metadata. */
function getPresenceSessionId() {
  return null;
}

/** In-session LLM review interval (option C). No cross-reload persistence until (B). */
const PRESENCE_SESSION_REVIEW_MS = 180000;
const PRESENCE_SESSION_REVIEW_MIN_CLASSIFICATIONS = 12;
let presenceSessionReviewTimer = null;
let presenceSessionReviewInFlight = false;

function buildSessionReviewDigest() {
  const m = presenceMetrics;
  const lines = [
    `sessionStartedAt: ${m.sessionStartedAt || "n/a"}`,
    `classifications: ${m.modelClassifications} errors: ${m.modelErrors} timeouts: ${m.modelTimeouts} avgLatencyMs: ${m.modelAvgLatencyMs}`,
    `decisionsApplied: ${m.decisionsApplied} lowConfSkips: ${m.lowConfidenceSkips}`,
    `blockedCooldown: ${m.blockedByCooldown} blockedLowConf: ${m.blockedByLowConfidence}`,
    `intelEases mute: ${m.intelMuteNearMissEases} unmute: ${m.intelUnmuteNearMissEases}`,
    `recent DP rows (cand, u, m, thr_u, thr_m, applied, intent, silent):`
  ];
  for (const e of presenceDecisionHistory.slice(-14)) {
    lines.push(
      `  ${e.cand} u=${e.u} m=${e.m} thr_u=${e.uThr} thr_m=${e.mThr} applied=${e.applied ?? "-"} intent=${e.intent} silent=${e.silent}`
    );
  }
  return lines.join("\n");
}

function stopPresenceSessionReviewTimer() {
  if (presenceSessionReviewTimer != null) {
    clearInterval(presenceSessionReviewTimer);
    presenceSessionReviewTimer = null;
  }
}

function startPresenceSessionReviewTimer() {
  stopPresenceSessionReviewTimer();
  if (window.location.protocol === "file:") return;
  presenceSessionReviewTimer = setInterval(() => {
    void maybeRunPresenceSessionReview();
  }, PRESENCE_SESSION_REVIEW_MS);
}

async function maybeRunPresenceSessionReview() {
  if (!presenceShadowEnabled || !connected || !setupComplete) return;
  if (window.location.protocol === "file:") return;
  if (presenceSessionReviewInFlight) return;
  if (presenceMetrics.modelClassifications < PRESENCE_SESSION_REVIEW_MIN_CLASSIFICATIONS) return;

  const digest = buildSessionReviewDigest();
  if (digest.length < 80) return;

  presenceSessionReviewInFlight = true;
  try {
    const res = await fetch(presenceApiUrl("/api/presence/review"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        digest,
        snapshot: getPresenceSnapshot(),
        sessionId: getPresenceSessionId()
      })
    });
    const raw = await res.text();
    let data = {};
    if (raw.trim()) {
      try {
        data = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (!res.ok || data.ok !== true) {
      logPresenceParallel(
        `Session review skipped: ${data.error || data.reply || res.status || "unknown"}`,
        "meta"
      );
      return;
    }
    const applied = applyPresenceAdjustments(data.adjustments || {});
    const summary = data.reply || "(no reply)";
    if (applied) {
      logPresenceParallel(`Session review (LLM): ${summary}`, "tune");
    } else {
      logPresenceParallel(`Session review (LLM, no threshold change): ${summary}`, "meta");
    }
  } catch (e) {
    logPresenceParallel(`Session review error: ${String(e.message || e)}`, "meta");
  } finally {
    presenceSessionReviewInFlight = false;
  }
}

if (presenceFileWarningEl && window.location.protocol === "file:") {
  presenceFileWarningEl.hidden = false;
  presenceFileWarningEl.textContent =
    "Open this app via http://localhost:3000 (run `node server.js`). Presence classify/tuning APIs will not work from a file:// page.";
}
if (presenceApiBaseWrap && window.location.protocol === "file:") {
  presenceApiBaseWrap.hidden = true;
}

let ws;
const agentName = "Alex";
let micStream;
let audioCtx;
let captureNode;
let outputCtx;
let playHeadTime = 0;
const activeSources = new Set();
let connected = false;
let setupComplete = false;
let lastInputAt = 0;
let waitingFirstAudio = false;
let silentMode = false;
const presenceShadowEnabled = true;
const presenceModelShadowEnabled = true;
const presenceMinConfidence = 0.8;
const presenceMinTranscriptLength = 3;
const presenceContextWindowSize = 3;
const presenceInputDebounceMs = 50;
const presenceOutputDebounceMs = 500;
const presenceOutputTriggerMinIdleMs = 900;
const presenceHighConfidenceThreshold = 0.85;
const PRESENCE_LOW_CONF_BASE = 0.65;
let presenceLowConfidenceThreshold = PRESENCE_LOW_CONF_BASE;
const presenceControlCooldownMs = 2500;
const presenceInputDominanceWindowMs = 900;
const presenceListenOnlyWindowMs = 1200;
/** Mute was rarely firing at ~0.91–0.92 vs thr=0.95; align with real score band. */
const PRESENCE_MUTE_ENTER_BASE = 0.88;
const PRESENCE_UNMUTE_ENTER_BASE = 0.77;
const PRESENCE_SCORE_MARGIN_BASE = 0.04;
let presenceScoreMargin = PRESENCE_SCORE_MARGIN_BASE;
/** Rolling window for stepwise “presence intelligence” (near-miss → threshold ease). */
const PRESENCE_INTEL_HISTORY_MAX = 16;
const PRESENCE_INTEL_WINDOW = 8;
const PRESENCE_INTEL_NEAR_BAND = 0.055;
const PRESENCE_INTEL_NEAR_MISS_MIN = 3;
const PRESENCE_INTEL_MUTE_EASE = 0.005;
const PRESENCE_INTEL_UNMUTE_EASE = 0.005;
/** Live self-tuning copies; mutated during the session (clamped). */
let presenceMuteEnterThreshold = PRESENCE_MUTE_ENTER_BASE;
let presenceUnmuteEnterThreshold = PRESENCE_UNMUTE_ENTER_BASE;
const presenceSelfTuning = {
  emaUnmute: null,
  emaMute: null,
  lastAppliedKind: null,
  lastAppliedAt: 0
};
/** Recent DP snapshots (candidate, scores, thresholds at decision time) for adaptive tuning. */
const presenceDecisionHistory = [];
let presenceRequestInFlight = false;
let pendingInterruptForPresence = false;
let presenceInputDebounceTimer = null;
let presenceOutputDebounceTimer = null;
let queuedPresenceRequest = null;
let presenceAbortController = null;
let activePresenceRequestSource = null;
const recentInputTranscripts = [];
const recentOutputTranscripts = [];
let lastInputTranscriptAt = 0;
let lastOutputTranscriptAt = 0;
let presenceControlState = "ACTIVE";
let presenceCooldownUntil = 0;
let presenceCooldownNextState = "ACTIVE";
const strongNotForAgentHits = [];
const strongAddressHitsWhileSuppressed = [];
/** Prior user/model turns for POST /api/presence/adjust (excludes current message). */
const presenceTuningHistory = [];
const PRESENCE_TUNING_HISTORY_MAX = 20;
let presenceApiHealthy = false;
let presenceApiHealthMessage = "Presence API health not checked yet.";
let presenceHealthRetryTimer = null;

const presenceMetrics = {
  sessionStartedAt: null,
  totalInputTranscripts: 0,
  totalOutputTranscripts: 0,
  totalOutputAudioChunks: 0,
  totalInterruptedEvents: 0,
  decisionsApplied: 0,
  lowConfidenceSkips: 0,
  modelClassifications: 0,
  modelErrors: 0,
  modelTimeouts: 0,
  modelAvgLatencyMs: 0,
  blockedByCooldown: 0,
  blockedByLowConfidence: 0,
  intelMuteNearMissEases: 0,
  intelUnmuteNearMissEases: 0
};

function resetPresenceMetrics() {
  presenceMetrics.sessionStartedAt = new Date().toISOString();
  presenceMetrics.totalInputTranscripts = 0;
  presenceMetrics.totalOutputTranscripts = 0;
  presenceMetrics.totalOutputAudioChunks = 0;
  presenceMetrics.totalInterruptedEvents = 0;
  presenceMetrics.decisionsApplied = 0;
  presenceMetrics.lowConfidenceSkips = 0;
  presenceMetrics.modelClassifications = 0;
  presenceMetrics.modelErrors = 0;
  presenceMetrics.modelTimeouts = 0;
  presenceMetrics.modelAvgLatencyMs = 0;
  presenceMetrics.blockedByCooldown = 0;
  presenceMetrics.blockedByLowConfidence = 0;
  presenceMetrics.intelMuteNearMissEases = 0;
  presenceMetrics.intelUnmuteNearMissEases = 0;
  presenceControlState = silentMode ? "SUPPRESSED" : "ACTIVE";
  presenceCooldownUntil = 0;
  presenceCooldownNextState = presenceControlState;
  strongNotForAgentHits.length = 0;
  strongAddressHitsWhileSuppressed.length = 0;
  presenceMuteEnterThreshold = PRESENCE_MUTE_ENTER_BASE;
  presenceUnmuteEnterThreshold = PRESENCE_UNMUTE_ENTER_BASE;
  presenceLowConfidenceThreshold = PRESENCE_LOW_CONF_BASE;
  presenceScoreMargin = PRESENCE_SCORE_MARGIN_BASE;
  presenceSelfTuning.emaUnmute = null;
  presenceSelfTuning.emaMute = null;
  presenceSelfTuning.lastAppliedKind = null;
  presenceSelfTuning.lastAppliedAt = 0;
  presenceDecisionHistory.length = 0;
  clearPresenceIntelChat();
  clearPresenceTuningUi();
  clearPresenceInjectUi();
}

function setStatus(text) {
  statusEl.textContent = text;
}

function log(message) {
  const now = new Date().toISOString();
  logEl.textContent = `[${now}] ${message}\n` + logEl.textContent;
}

const PRESENCE_CHAT_MAX = 280;

function clearPresenceIntelChat() {
  if (presenceChatEl) presenceChatEl.innerHTML = "";
}

/**
 * Append a line to the parallel Presence intelligence chat (and mirror to the main session log).
 */
function presenceIntelAppend(text, kind = "line") {
  if (!presenceChatEl) return;
  const row = document.createElement("div");
  row.className = "presence-msg";
  if (kind && kind !== "line") row.classList.add(`presence-msg--${kind}`);
  const time = document.createElement("span");
  time.className = "presence-msg-time";
  time.textContent = new Date().toISOString().slice(11, 23);
  const body = document.createElement("div");
  body.className = "presence-msg-body";
  body.textContent = text;
  row.appendChild(time);
  row.appendChild(body);
  if (kind === "action") {
    if (text.includes("unmute applied")) row.dataset.tone = "unmute";
    else if (text.includes("mute applied")) row.dataset.tone = "mute";
  }
  presenceChatEl.appendChild(row);
  presenceChatEl.scrollTop = presenceChatEl.scrollHeight;
  while (presenceChatEl.children.length > PRESENCE_CHAT_MAX) {
    presenceChatEl.removeChild(presenceChatEl.firstChild);
  }
}

function logPresenceParallel(message, kind = "line") {
  log(message);
  presenceIntelAppend(message, kind);
}

function clearPresenceTuningUi() {
  presenceTuningHistory.length = 0;
  if (presenceTuningChatEl) presenceTuningChatEl.innerHTML = "";
}

function clearPresenceInjectUi() {
  if (presenceInjectLogEl) presenceInjectLogEl.innerHTML = "";
}

function appendPresenceInjectMessage(kind, text) {
  if (!presenceInjectLogEl) return;
  const wrap = document.createElement("div");
  wrap.className =
    kind === "error"
      ? "presence-tuning-msg presence-tuning-msg--error"
      : "presence-tuning-msg presence-tuning-msg--inject";
  const meta = document.createElement("div");
  meta.className = "presence-tuning-msg-meta";
  meta.textContent = `${new Date().toISOString().slice(11, 23)} · ${kind}`;
  const body = document.createElement("div");
  body.textContent = text;
  wrap.appendChild(meta);
  wrap.appendChild(body);
  presenceInjectLogEl.appendChild(wrap);
  presenceInjectLogEl.scrollTop = presenceInjectLogEl.scrollHeight;
}

function sendLiveInjectMessage() {
  if (!presenceInjectInputEl) return;
  const text = presenceInjectInputEl.value.trim();
  if (!text) return;
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) {
    appendPresenceInjectMessage(
      "error",
      "Connect and wait for setup complete before sending text to the Live model."
    );
    return;
  }
  const wrapped = `[Operator guidance — follow when relevant in this session] ${text}`;
  sendControlText(wrapped);
  appendPresenceInjectMessage("sent", wrapped);
  presenceInjectInputEl.value = "";
  log(`Live inject: ${wrapped.slice(0, 220)}${wrapped.length > 220 ? "…" : ""}`);
}

function appendPresenceTuningMessage(role, text) {
  if (!presenceTuningChatEl) return;
  const wrap = document.createElement("div");
  const cls =
    role === "user"
      ? "presence-tuning-msg presence-tuning-msg--user"
      : role === "error"
        ? "presence-tuning-msg presence-tuning-msg--error"
        : "presence-tuning-msg presence-tuning-msg--model";
  wrap.className = cls;
  const meta = document.createElement("div");
  meta.className = "presence-tuning-msg-meta";
  meta.textContent = `${new Date().toISOString().slice(11, 23)} · ${role}`;
  const body = document.createElement("div");
  body.textContent = text;
  wrap.appendChild(meta);
  wrap.appendChild(body);
  presenceTuningChatEl.appendChild(wrap);
  presenceTuningChatEl.scrollTop = presenceTuningChatEl.scrollHeight;
}

function getPresenceSnapshot() {
  return {
    agentName,
    silentMode,
    controlState: presenceControlState,
    muteThreshold: Number(presenceMuteEnterThreshold.toFixed(4)),
    unmuteThreshold: Number(presenceUnmuteEnterThreshold.toFixed(4)),
    lowConfidenceThreshold: Number(presenceLowConfidenceThreshold.toFixed(4)),
    scoreMargin: Number(presenceScoreMargin.toFixed(4)),
    intelMuteNearMissEases: presenceMetrics.intelMuteNearMissEases,
    intelUnmuteNearMissEases: presenceMetrics.intelUnmuteNearMissEases
  };
}

function parseAdjNumber(value) {
  if (value === null || value === undefined) return null;
  const v = typeof value === "number" ? value : Number(value);
  return Number.isFinite(v) ? v : null;
}

function applyPresenceAdjustments(adj) {
  if (!adj || typeof adj !== "object") return;
  const applied = [];
  const mt = parseAdjNumber(adj.muteThreshold);
  if (mt != null) {
    presenceMuteEnterThreshold = Math.max(0.78, Math.min(0.99, mt));
    applied.push(`muteThr=${presenceMuteEnterThreshold.toFixed(3)}`);
  }
  const ut = parseAdjNumber(adj.unmuteThreshold);
  if (ut != null) {
    presenceUnmuteEnterThreshold = Math.max(0.72, Math.min(0.98, ut));
    applied.push(`unmuteThr=${presenceUnmuteEnterThreshold.toFixed(3)}`);
  }
  const lc = parseAdjNumber(adj.lowConfidenceThreshold);
  if (lc != null) {
    presenceLowConfidenceThreshold = Math.max(0.45, Math.min(0.85, lc));
    applied.push(`lowConf=${presenceLowConfidenceThreshold.toFixed(3)}`);
  }
  const sm = parseAdjNumber(adj.scoreMargin);
  if (sm != null) {
    presenceScoreMargin = Math.max(0.02, Math.min(0.12, sm));
    applied.push(`margin=${presenceScoreMargin.toFixed(3)}`);
  }
  if (applied.length) {
    logPresenceParallel(`Presence tuning applied (live for next DP): ${applied.join(", ")}`, "tune");
  }
  return applied.length;
}

async function sendPresenceTuningMessage() {
  if (!presenceTuningInputEl || !presenceTuningSendBtn) return;
  if (window.location.protocol === "file:") {
    appendPresenceTuningMessage(
      "error",
      "Open this app from the server URL (http://localhost:<port>) — /api/presence/adjust is unavailable on file://."
    );
    return;
  }
  if (!presenceApiHealthy) {
    await refreshPresenceApiHealth();
  }
  const text = presenceTuningInputEl.value.trim();
  if (!text) return;
  // #region agent log
  debugLog(
    "public/app.js:sendPresenceTuningMessage:start",
    "tuning request start",
    {
      protocol: window.location.protocol,
      host: window.location.host,
      path: window.location.pathname,
      textLen: text.length,
      connected,
      setupComplete
    },
    "H6",
    "run-tuning"
  );
  // #endregion
  presenceTuningInputEl.value = "";
  appendPresenceTuningMessage("user", text);
  presenceTuningHistory.push({ role: "user", text });
  while (presenceTuningHistory.length > PRESENCE_TUNING_HISTORY_MAX) {
    presenceTuningHistory.shift();
  }
  presenceTuningSendBtn.disabled = true;
  try {
    const res = await fetch(presenceApiUrl("/api/presence/adjust"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: text,
        history: presenceTuningHistory.slice(0, -1),
        snapshot: getPresenceSnapshot()
      })
    });
    const raw = await res.text();
    let data = {};
    if (raw.trim()) {
      try {
        data = JSON.parse(raw);
      } catch {
        appendPresenceTuningMessage(
          "error",
          `Response was not JSON (HTTP ${res.status}). Start with \`node server.js\` and use http://localhost — first bytes: ${raw.slice(0, 160)}`
        );
        presenceTuningHistory.pop();
        return;
      }
    }
    if (!res.ok || data.ok !== true) {
      let err;
      if (!res.ok && res.status === 404) {
        err =
          "404 — this server has no /api/presence/adjust. Another app may be using the port, or an old server is running. Stop other processes on this port, run `node server.js` from the GeminiLiveAPI folder, then reload. Check GET /api/presence/health returns JSON with service GeminiLiveAPI.";
      } else if (!res.ok) {
        err = `HTTP ${res.status}: ${data.error || raw.slice(0, 120) || res.statusText || "request failed"}`;
      } else {
        err =
          data.error ||
          data.reply ||
          (raw.trim() === ""
            ? "Empty response from server (is /api/presence/adjust registered? Restart node server.js.)"
            : `Expected ok:true, got: ${JSON.stringify(data).slice(0, 240)}`);
      }
      // #region agent log
      debugLog(
        "public/app.js:sendPresenceTuningMessage:failure",
        "tuning request failure",
        {
          status: res.status,
          ok: data.ok,
          bodyPreview: raw.slice(0, 240),
          parsedKeys: Object.keys(data || {}),
          err
        },
        "H7",
        "run-tuning"
      );
      // #endregion
      appendPresenceTuningMessage("error", String(err));
      presenceTuningHistory.pop();
      return;
    }
    // #region agent log
    debugLog(
      "public/app.js:sendPresenceTuningMessage:success",
      "tuning request success",
      {
        status: res.status,
        parsedKeys: Object.keys(data || {}),
        modelUsed: data.modelUsed,
        adjustments: data.adjustments || {}
      },
      "H8",
      "run-tuning"
    );
    // #endregion
    appendPresenceTuningMessage("model", data.reply || "(no reply)");
    const appliedCount = applyPresenceAdjustments(data.adjustments || {});
    if (!appliedCount) {
      appendPresenceTuningMessage(
        "model",
        `Live thresholds unchanged (no numeric fields in model JSON). Current: mute ${presenceMuteEnterThreshold.toFixed(3)}, unmute ${presenceUnmuteEnterThreshold.toFixed(3)}, lowConf ${presenceLowConfidenceThreshold.toFixed(3)}, margin ${presenceScoreMargin.toFixed(3)}. Try rephrasing, e.g. "lower mute threshold by 0.02".`
      );
    }
    presenceTuningHistory.push({ role: "model", text: data.reply || "" });
    while (presenceTuningHistory.length > PRESENCE_TUNING_HISTORY_MAX) {
      presenceTuningHistory.shift();
    }
    presenceApiHealthy = true;
    presenceApiHealthMessage = `Presence API healthy (${presenceApiEffectiveLabel()}).`;
    setPresenceWarning("");
    setButtons();
  } catch (e) {
    appendPresenceTuningMessage("error", String(e.message || e));
    presenceTuningHistory.pop();
  } finally {
    setButtons();
  }
}

function debugLog(location, message, data, hypothesisId, runId = "run2") {
  // #region agent log
  const payload = {
    sessionId: "e7a4b8",
    runId,
    hypothesisId,
    location,
    message,
    data,
    timestamp: Date.now()
  };
  fetch("http://127.0.0.1:7503/ingest/57783708-a096-4e03-9951-3bcd4e69e4b7", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "e7a4b8" },
    body: JSON.stringify(payload)
  }).catch(() => {});
  if (window.location.protocol !== "file:") {
    fetch(presenceApiUrl("/api/debug-log"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).catch(() => {});
  }
  // #endregion
}

function setButtons() {
  connectBtn.disabled = connected;
  disconnectBtn.disabled = !connected;
  textPingBtn.disabled = !connected || !setupComplete;
  toggleSilentBtn.disabled = !connected || !setupComplete;
  dumpPresenceBtn.disabled = !connected || !setupComplete || !presenceShadowEnabled;
  toggleSilentBtn.textContent = `Silent Mode: ${silentMode ? "ON" : "OFF"}`;
  startMicBtn.disabled = !connected || !setupComplete || Boolean(captureNode);
  stopMicBtn.disabled = !captureNode;
  if (presenceTuningSendBtn) {
    presenceTuningSendBtn.disabled = window.location.protocol === "file:";
  }
}

function setPresenceWarning(text) {
  if (!presenceFileWarningEl) return;
  if (text && String(text).trim()) {
    presenceFileWarningEl.hidden = false;
    presenceFileWarningEl.textContent = text;
  } else if (window.location.protocol !== "file:") {
    presenceFileWarningEl.hidden = true;
    presenceFileWarningEl.textContent = "";
  }
}

function schedulePresenceHealthRetries() {
  if (presenceHealthRetryTimer != null || window.location.protocol === "file:" || presenceApiHealthy) {
    return;
  }
  let attempts = 0;
  presenceHealthRetryTimer = setInterval(async () => {
    attempts += 1;
    await refreshPresenceApiHealth();
    if (presenceApiHealthy || attempts >= 48) {
      clearInterval(presenceHealthRetryTimer);
      presenceHealthRetryTimer = null;
    }
  }, 2500);
}

async function refreshPresenceApiHealth() {
  if (window.location.protocol === "file:") {
    presenceApiHealthy = false;
    presenceApiHealthMessage =
      "Open this app from the server URL (http://localhost:<port>) — /api/presence/* is unavailable on file://.";
    setPresenceWarning(presenceApiHealthMessage);
    setButtons();
    return;
  }
  try {
    const res = await fetch(presenceApiUrl("/api/presence/health"), {
      method: "GET",
      headers: { Accept: "application/json" }
    });
    const raw = await res.text();
    let data = {};
    try {
      data = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      data = {};
    }
    presenceApiHealthy = Boolean(res.ok && data && data.ok === true && data.service === "GeminiLiveAPI");
    if (!presenceApiHealthy) {
      presenceApiHealthMessage = res.ok
        ? `Wrong server on ${window.location.host}: /api/presence/health did not identify GeminiLiveAPI.`
        : `Health check failed (HTTP ${res.status}) toward ${presenceApiEffectiveLabel()}.`;
      setPresenceWarning(
        `${presenceApiHealthMessage} If you see 404, another app may be using this tab’s port — check the terminal for \`Local app running at http://localhost:…\`, paste that origin into **Presence API origin** above, and click Apply. Or open that exact URL in this tab.`
      );
    } else {
      presenceApiHealthMessage = `Presence API healthy (${presenceApiEffectiveLabel()}).`;
      setPresenceWarning("");
    }
  } catch (e) {
    presenceApiHealthy = false;
    presenceApiHealthMessage = `Health check error toward ${presenceApiEffectiveLabel()}: ${String(e.message || e)}`;
    setPresenceWarning(
      `${presenceApiHealthMessage}. Set **Presence API origin** to the \`http://localhost:…\` line from the terminal (not necessarily 3000/3001) and Apply, or open that URL in this tab.`
    );
  }
  if (presenceApiHealthy && presenceHealthRetryTimer != null) {
    clearInterval(presenceHealthRetryTimer);
    presenceHealthRetryTimer = null;
  }
  setButtons();
  if (window.location.protocol !== "file:" && !presenceApiHealthy && presenceHealthRetryTimer == null) {
    schedulePresenceHealthRetries();
  }
}

function toBase64(uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < uint8Array.length; i += chunkSize) {
    const chunk = uint8Array.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function downsampleTo16k(float32Array, inputSampleRate) {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) return float32Array;

  const ratio = inputSampleRate / targetRate;
  const outputLength = Math.round(float32Array.length / ratio);
  const output = new Float32Array(outputLength);

  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < output.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < float32Array.length; i += 1) {
      accum += float32Array[i];
      count += 1;
    }
    output[offsetResult] = accum / count;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }
  return output;
}

function floatTo16BitPCM(float32Array) {
  const buffer = new ArrayBuffer(float32Array.length * 2);
  const view = new DataView(buffer);
  let offset = 0;
  for (let i = 0; i < float32Array.length; i += 1) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function ensureOutputContext() {
  if (!outputCtx) {
    outputCtx = new AudioContext({ sampleRate: 24000 });
    playHeadTime = outputCtx.currentTime;
  }
}

function clearPlaybackQueue() {
  if (outputCtx) {
    for (const source of activeSources) {
      try {
        source.stop();
      } catch (_) {
        // Source might already be ended.
      }
      try {
        source.disconnect();
      } catch (_) {
        // Safe cleanup.
      }
    }
    activeSources.clear();
    playHeadTime = outputCtx.currentTime;
  }
}

function setSilentMode(next, reason) {
  if (silentMode === next) return;
  silentMode = next;
  presenceControlState = silentMode ? "SUPPRESSED" : "ACTIVE";
  presenceCooldownUntil = 0;
  presenceCooldownNextState = presenceControlState;
  if (silentMode) {
    clearPlaybackQueue();
  }
  log(`Silent mode ${silentMode ? "enabled" : "disabled"}${reason ? ` (${reason})` : ""}.`);
  setButtons();
}

function sendControlText(text) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) return;
  ws.send(
    JSON.stringify({
      realtimeInput: {
        text
      }
    })
  );
}

function pushTranscriptContext(store, text) {
  if (!text) return;
  store.push(text);
  while (store.length > presenceContextWindowSize) {
    store.shift();
  }
}

function queuePresenceRequest(request) {
  const prev = queuedPresenceRequest;
  if (!queuedPresenceRequest) {
    queuedPresenceRequest = request;
    logPresenceParallel(
      `Presence Queue: queued ${request.triggerSource} while in-flight=${activePresenceRequestSource || "unknown"}.`,
      "meta"
    );
    return;
  }
  if (request.triggerSource === "input") {
    queuedPresenceRequest = request;
    if (prev?.triggerSource !== "input") {
      logPresenceParallel("Presence Queue: input replaced queued output request.", "meta");
    }
  } else if (queuedPresenceRequest.triggerSource !== "input") {
    queuedPresenceRequest = request;
  }
}

async function runPresenceClassification(request) {
  if (!request) return;
  const hasInput =
    typeof request.latestInputTranscript === "string" &&
    request.latestInputTranscript.trim().length >= presenceMinTranscriptLength;
  const hasOutput =
    typeof request.latestOutputTranscript === "string" &&
    request.latestOutputTranscript.trim().length >= presenceMinTranscriptLength;
  if (!hasInput && !hasOutput) return;
  debugLog(
    "public/app.js:runPresenceClassification:entry",
    "presence request dispatch",
    {
      triggerSource: request.triggerSource,
      latestInputLen: String(request.latestInputTranscript || "").length,
      latestOutputLen: String(request.latestOutputTranscript || "").length,
      hasAlexInInput: String(request.latestInputTranscript || "").toLowerCase().includes("alex"),
      hasAlexInOutput: String(request.latestOutputTranscript || "").toLowerCase().includes("alex"),
      inputIdleMs: lastInputTranscriptAt ? Date.now() - lastInputTranscriptAt : null,
      outputIdleMs: lastOutputTranscriptAt ? Date.now() - lastOutputTranscriptAt : null,
      afterInterrupt: Boolean(request.afterInterrupt),
      state: presenceControlState,
      silentMode
    },
    "H1"
  );

  presenceRequestInFlight = true;
  activePresenceRequestSource = request.triggerSource || "unknown";
  presenceAbortController = new AbortController();
  const started = performance.now();
  try {
    const res = await fetch(presenceApiUrl("/api/presence/classify"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: presenceAbortController.signal,
      body: JSON.stringify({
        latestInputTranscript: request.latestInputTranscript || "",
        latestOutputTranscript: request.latestOutputTranscript || "",
        recentInputTranscripts: [...recentInputTranscripts],
        recentOutputTranscripts: [...recentOutputTranscripts],
        silentMode,
        afterInterrupt: Boolean(request.afterInterrupt)
      })
    });
    const data = await res.json().catch(() => ({}));
    const elapsedMs = Math.round(performance.now() - started);

    if (!data.ok) {
      if (String(data.error || "").includes("timeout")) {
        presenceMetrics.modelTimeouts += 1;
      } else {
        presenceMetrics.modelErrors += 1;
      }
      logPresenceParallel(`Presence (server): ${data.error || res.status || "unknown"}`, "meta");
      return;
    }

    presenceMetrics.modelClassifications += 1;
    const n = presenceMetrics.modelClassifications;
    presenceMetrics.modelAvgLatencyMs = Math.round(
      (presenceMetrics.modelAvgLatencyMs * (n - 1) + (data.latencyMs || elapsedMs)) / n
    );

    if (data.parsedFrom && data.parsedFrom !== "json") {
      presenceMetrics.modelErrors += 1;
      logPresenceParallel(`Presence (server): parse fallback. parsedFrom=${data.parsedFrom}`, "meta");
    }

    const nameRe = new RegExp(`\\b${agentName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    const latestIn = String(request.latestInputTranscript || "");
    const recentInForName = [latestIn, ...recentInputTranscripts].filter(Boolean).join("\n");
    const inputMentionsAgent = nameRe.test(latestIn) || nameRe.test(recentInForName);
    const latestInputCombined = recentInForName;

    const result = {
      intent: data.intent,
      confidence: data.confidence,
      needsConfirmation: data.needsConfirmation,
      reason: data.reason,
      roomIntent: data.roomIntent,
      agentIntent: data.agentIntent,
      roomConfidence: data.roomConfidence,
      agentConfidence: data.agentConfidence,
      inputMentionsAgent,
      latestInputTranscript: latestIn,
      latestInputCombined,
      latencyMs: data.latencyMs ?? elapsedMs,
      source: "server",
      modelUsed: data.modelUsed,
      triggerSource: request.triggerSource,
      afterInterrupt: Boolean(request.afterInterrupt)
    };
    debugLog(
      "public/app.js:runPresenceClassification:result",
      "presence response received",
      {
        triggerSource: request.triggerSource,
        intent: result.intent,
        roomIntent: result.roomIntent,
        agentIntent: result.agentIntent,
        confidence: result.confidence,
        reason: String(result.reason || "").slice(0, 140),
        state: presenceControlState,
        silentMode
      },
      "H2"
    );
    logPresenceIntent(result);
    applyPresenceDecision(result);
  } catch (err) {
    if (err?.name === "AbortError") {
      logPresenceParallel(
        `Presence (server): request aborted (preempted ${activePresenceRequestSource || "unknown"}).`,
        "meta"
      );
    } else {
      presenceMetrics.modelErrors += 1;
      logPresenceParallel(`Presence (server): fetch failed ${String(err)}`, "meta");
    }
  } finally {
    presenceRequestInFlight = false;
    activePresenceRequestSource = null;
    presenceAbortController = null;
    if (queuedPresenceRequest) {
      const next = queuedPresenceRequest;
      queuedPresenceRequest = null;
      runPresenceClassification(next);
    }
  }
}

function scheduleInputClassification(latestInputTranscript, afterInterrupt) {
  if (presenceInputDebounceTimer) clearTimeout(presenceInputDebounceTimer);
  presenceInputDebounceTimer = setTimeout(() => {
    presenceInputDebounceTimer = null;
    const request = {
      latestInputTranscript,
      latestOutputTranscript: recentOutputTranscripts[recentOutputTranscripts.length - 1] || "",
      afterInterrupt: Boolean(afterInterrupt),
      triggerSource: "input"
    };
    logPresenceParallel("Presence Trigger: input-fast", "meta");
    if (presenceRequestInFlight) {
      if (activePresenceRequestSource === "output" && presenceAbortController) {
        logPresenceParallel("Presence Queue: input-fast preempting in-flight output-slow request.", "meta");
        presenceAbortController.abort();
      }
      queuePresenceRequest(request);
      return;
    }
    runPresenceClassification(request);
  }, presenceInputDebounceMs);
}

function scheduleOutputClassification(latestOutputTranscript) {
  if (presenceOutputDebounceTimer) clearTimeout(presenceOutputDebounceTimer);
  presenceOutputDebounceTimer = setTimeout(() => {
    presenceOutputDebounceTimer = null;
    const now = Date.now();
    const inputIdleMs = lastInputTranscriptAt ? now - lastInputTranscriptAt : Number.MAX_SAFE_INTEGER;
    debugLog(
      "public/app.js:scheduleOutputClassification:gate",
      "output-slow gate check",
      {
        inputIdleMs,
        minIdleMs: presenceOutputTriggerMinIdleMs,
        latestOutputLen: String(latestOutputTranscript || "").length
      },
      "H3"
    );
    if (inputIdleMs < presenceOutputTriggerMinIdleMs) {
      return;
    }
    const request = {
      latestInputTranscript: recentInputTranscripts[recentInputTranscripts.length - 1] || "",
      latestOutputTranscript,
      afterInterrupt: false,
      triggerSource: "output"
    };
    logPresenceParallel("Presence Trigger: output-slow", "meta");
    if (presenceRequestInFlight) {
      queuePresenceRequest(request);
      return;
    }
    runPresenceClassification(request);
  }, presenceOutputDebounceMs);
}

function pruneHits(hits, windowMs) {
  const cutoff = Date.now() - windowMs;
  while (hits.length && hits[0] < cutoff) hits.shift();
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Imperatives to the assistant to be quiet (no name required). Complements the LLM when it mislabels side-chat.
 */
function inputHasSilenceCommandHint(text) {
  const t = String(text || "").toLowerCase();
  if (t.length < 4) return false;
  if (
    /\b(be\s+quiet|stay\s+silent|stop\s+talking|don'?t\s+speak|shut\s+up|quiet\s+please)\b/i.test(t)
  ) {
    return true;
  }
  if (
    /(sessiz\s*kal|sessiz\s+ol|sus(ar|sun|malı|mısın|musun|man|abilirsin)\b|sus\s*[!.?]|^sen\s+sus|konuşma|konuşmayın|konuşmayarak|susmam|susman|susmaya)/i.test(
      t
    )
  ) {
    return true;
  }
  if (/\b(sen)\b/i.test(t) && /(sessiz|sus)/i.test(t)) return true;
  return false;
}

function evaluatePresenceDecision(result) {
  const now = Date.now();
  const finalConfidence = clamp01(result.confidence);
  const roomConfidence = clamp01(result.roomConfidence);
  const agentConfidence = clamp01(result.agentConfidence);
  const roomIntent = String(result.roomIntent || "");
  const agentIntent = String(result.agentIntent || "");
  const finalIntent = String(result.intent || "NONE");
  const triggerSource = String(result.triggerSource || "unknown");
  const combinedInput = String(
    result.latestInputCombined || result.latestInputTranscript || ""
  );
  const silenceCommandHint = inputHasSilenceCommandHint(combinedInput);
  const inputIdleMs = lastInputTranscriptAt ? now - lastInputTranscriptAt : Number.MAX_SAFE_INTEGER;
  const afterInterrupt = Boolean(result.afterInterrupt);
  const inListenOnlyWindow = afterInterrupt && inputIdleMs <= presenceListenOnlyWindowMs;

  const reasons = [];
  if (triggerSource === "output" && inputIdleMs <= presenceInputDominanceWindowMs) {
    reasons.push("DP0:output_deprioritized_by_recent_input");
  }

  const roomAddresses = roomIntent === "ROOM_ADDRESSES_AGENT";
  const roomSide = roomIntent === "ROOM_SIDE_CONVERSATION";
  const roomBackchannel = roomIntent === "ROOM_BACKCHANNEL";
  const agentEngaging = agentIntent === "AGENT_ENGAGING_USER";
  const agentYielding = agentIntent === "AGENT_YIELDING" || agentIntent === "AGENT_SILENT_OR_EMPTY";
  const nameInInput = result.inputMentionsAgent === true;

  let unmuteScore = 0;
  let muteScore = 0;

  const strongModelMute =
    finalIntent === "MUTE_AGENT_OUTPUT" && finalConfidence >= 0.6;
  if (roomAddresses && !strongModelMute) {
    unmuteScore += 0.45;
    reasons.push("DP1:room_addresses_agent");
  } else if (roomAddresses && strongModelMute) {
    reasons.push("DP1:room_addresses_skipped_strong_mute");
  }
  if (nameInInput && !strongModelMute) {
    unmuteScore += 0.25;
    reasons.push("DP1:input_mentions_agent_name");
  } else if (nameInInput && strongModelMute) {
    reasons.push("DP1:name_skipped_strong_mute");
  }
  if (finalIntent === "ADDRESS_AGENT") unmuteScore += 0.15;
  if (finalIntent === "UNMUTE_AGENT_OUTPUT") {
    if (roomSide && !roomAddresses && !nameInInput) {
      unmuteScore += 0.05;
      reasons.push("DP5a:unmute_intent_minimal_room_side");
    } else {
      unmuteScore += 0.32;
    }
  }
  if (afterInterrupt) {
    unmuteScore += 0.05;
    reasons.push("DP3:after_interrupt_bias");
  }
  unmuteScore += 0.05 * roomConfidence + 0.03 * agentConfidence + 0.07 * finalConfidence;

  let roomSideWeight = 0;
  if (roomSide && !nameInInput && !roomAddresses) {
    roomSideWeight = silenceCommandHint ? 0.18 : 0.45;
    muteScore += roomSideWeight;
    reasons.push(silenceCommandHint ? "DP2:room_side_reduced(silence_cmd)" : "DP2:room_side_conversation");
  }
  if (roomBackchannel) muteScore += 0.15;
  if (finalIntent === "NOT_FOR_AGENT") muteScore += 0.2;
  if (finalIntent === "MUTE_AGENT_OUTPUT") muteScore += 0.28;
  if (agentEngaging) muteScore += 0.05;
  if (inListenOnlyWindow) {
    muteScore -= 0.25;
    reasons.push("DP3:listen_only_window_suppresses_mute");
  }
  muteScore += 0.05 * roomConfidence + 0.03 * agentConfidence + 0.07 * finalConfidence;

  pruneHits(strongNotForAgentHits, 10000);
  pruneHits(strongAddressHitsWhileSuppressed, 8000);
  if (roomSide || finalIntent === "NOT_FOR_AGENT") strongNotForAgentHits.push(now);
  if (roomAddresses || nameInInput || finalIntent === "ADDRESS_AGENT") strongAddressHitsWhileSuppressed.push(now);
  if (strongNotForAgentHits.length >= 2) muteScore += 0.1;
  if (strongAddressHitsWhileSuppressed.length >= 1) unmuteScore += 0.05;
  if (strongAddressHitsWhileSuppressed.length >= 2) unmuteScore += 0.05;

  if (silenceCommandHint) {
    muteScore += 0.26;
    unmuteScore *= 0.85;
    reasons.push("DP6:silence_command_hint");
  }

  if (finalIntent === "MUTE_AGENT_OUTPUT" && finalConfidence >= 0.6) {
    muteScore += 0.08 + 0.28 * finalConfidence;
    reasons.push("DP5:model_mute_intent");
  }
  if (finalIntent === "UNMUTE_AGENT_OUTPUT" && finalConfidence >= 0.6) {
    let unmuteBump = 0.08 + 0.38 * finalConfidence;
    if (roomSide && !roomAddresses && !nameInInput) {
      unmuteBump *= 0.28;
      reasons.push("DP5:model_unmute_dampened_room_side");
    } else if (roomSide && !silenceCommandHint) {
      unmuteBump *= 0.85;
    }
    if (agentYielding && !roomAddresses && !nameInInput) {
      unmuteBump *= 0.35;
      reasons.push("DP5:model_unmute_dampened_yielding");
    }
    unmuteScore += unmuteBump;
    reasons.push("DP5:model_unmute_intent");
  }

  if (agentYielding && !roomAddresses && !nameInInput) {
    muteScore += 0.18;
    unmuteScore *= 0.72;
    reasons.push("DP7:agent_yielding_room_not_addressing");
  }

  const bypassLowConfidence =
    silenceCommandHint ||
    (finalIntent === "MUTE_AGENT_OUTPUT" && finalConfidence >= 0.55) ||
    (finalIntent === "UNMUTE_AGENT_OUTPUT" && finalConfidence >= 0.55);

  let candidate = "NONE";
  if (
    unmuteScore >= presenceUnmuteEnterThreshold &&
    unmuteScore >= muteScore + presenceScoreMargin
  ) {
    candidate = "UNMUTE";
    reasons.push("DP4:unmute_score_pass");
  } else if (
    muteScore >= presenceMuteEnterThreshold &&
    muteScore >= unmuteScore + presenceScoreMargin
  ) {
    candidate = "MUTE";
    reasons.push("DP4:mute_score_pass");
  } else {
    reasons.push("DP4:no_threshold_winner");
  }

  const addressAgentHighConf =
    finalIntent === "ADDRESS_AGENT" &&
    finalConfidence + 1e-4 >= presenceMinConfidence;
  if (
    candidate === "NONE" &&
    addressAgentHighConf &&
    unmuteScore >= muteScore + presenceScoreMargin
  ) {
    candidate = "UNMUTE";
    reasons.push("DP8:address_agent_commit");
  }

  // #region agent log
  if (finalIntent === "ADDRESS_AGENT" && candidate === "NONE") {
    debugLog(
      "public/app.js:evaluatePresenceDecision:addrStillNone",
      "ADDRESS_AGENT still NONE after DP8",
      {
        finalConfidence,
        minConf: presenceMinConfidence,
        unmuteScore: Number(unmuteScore.toFixed(4)),
        muteScore: Number(muteScore.toFixed(4)),
        margin: presenceScoreMargin,
        marginPass: unmuteScore >= muteScore + presenceScoreMargin
      },
      "H13",
      "post-fix"
    );
  }
  debugLog(
    "public/app.js:evaluatePresenceDecision",
    "dp_scores",
    {
      roomIntent,
      finalIntent,
      agentIntent,
      roomSide,
      roomAddresses,
      strongModelMute,
      candidate,
      unmuteScore: Number(unmuteScore.toFixed(3)),
      muteScore: Number(muteScore.toFixed(3)),
      reasons: reasons.slice(0, 12)
    },
    "H1",
    "post-fix"
  );
  // #endregion

  return {
    candidate,
    finalIntent,
    finalConfidence,
    unmuteScore: Number(unmuteScore.toFixed(3)),
    muteScore: Number(muteScore.toFixed(3)),
    roomIntent,
    agentIntent,
    roomAddresses,
    roomSide,
    nameInInput,
    silenceCommandHint,
    bypassLowConfidence,
    inputIdleMs,
    inListenOnlyWindow,
    unmuteThr: Number(presenceUnmuteEnterThreshold.toFixed(3)),
    muteThr: Number(presenceMuteEnterThreshold.toFixed(3)),
    reasons
  };
}

function pushPresenceDecisionHistory(evidence, appliedKind) {
  presenceDecisionHistory.push({
    t: Date.now(),
    silent: silentMode,
    cand: evidence.candidate,
    u: evidence.unmuteScore,
    m: evidence.muteScore,
    uThr: evidence.unmuteThr,
    mThr: evidence.muteThr,
    applied: appliedKind,
    intent: evidence.finalIntent
  });
  while (presenceDecisionHistory.length > PRESENCE_INTEL_HISTORY_MAX) {
    presenceDecisionHistory.shift();
  }
}

/**
 * After each DP step, look at recent snapshots: repeated "NONE" while mute (or unmute) almost
 * crossed its threshold → ease that threshold slightly so the next step can commit.
 */
function applyPresenceIntelligenceFromHistory() {
  if (presenceDecisionHistory.length < 3) return;

  const slice = presenceDecisionHistory.slice(-PRESENCE_INTEL_WINDOW);
  const muteNearMiss = slice.filter(
    (e) =>
      e.cand === "NONE" &&
      e.m >= e.mThr - PRESENCE_INTEL_NEAR_BAND &&
      e.m > e.u + presenceScoreMargin
  ).length;
  if (muteNearMiss >= PRESENCE_INTEL_NEAR_MISS_MIN) {
    const before = presenceMuteEnterThreshold;
    presenceMuteEnterThreshold = Math.max(
      0.78,
      presenceMuteEnterThreshold - PRESENCE_INTEL_MUTE_EASE
    );
    if (presenceMuteEnterThreshold < before) {
      presenceMetrics.intelMuteNearMissEases += 1;
      logPresenceParallel(
        `Presence Tune: intel mute_ease (${muteNearMiss}/${slice.length} near-miss NONE) thr ${before.toFixed(3)}→${presenceMuteEnterThreshold.toFixed(3)}`,
        "tune"
      );
    }
  }

  const unmuteNearMiss = slice.filter(
    (e) =>
      e.silent &&
      e.cand === "NONE" &&
      e.u >= e.uThr - PRESENCE_INTEL_NEAR_BAND &&
      e.u > e.m + presenceScoreMargin
  ).length;
  if (unmuteNearMiss >= PRESENCE_INTEL_NEAR_MISS_MIN) {
    const before = presenceUnmuteEnterThreshold;
    presenceUnmuteEnterThreshold = Math.max(
      0.72,
      presenceUnmuteEnterThreshold - PRESENCE_INTEL_UNMUTE_EASE
    );
    if (presenceUnmuteEnterThreshold < before) {
      presenceMetrics.intelUnmuteNearMissEases += 1;
      logPresenceParallel(
        `Presence Tune: intel unmute_ease (${unmuteNearMiss}/${slice.length} near-miss NONE, silent) thr ${before.toFixed(3)}→${presenceUnmuteEnterThreshold.toFixed(3)}`,
        "tune"
      );
    }
  }
}

function updatePresenceSelfTuning(evidence, appliedKind) {
  const alpha = 0.12;
  if (presenceSelfTuning.emaUnmute == null) {
    presenceSelfTuning.emaUnmute = evidence.unmuteScore;
    presenceSelfTuning.emaMute = evidence.muteScore;
  } else {
    presenceSelfTuning.emaUnmute =
      alpha * evidence.unmuteScore + (1 - alpha) * presenceSelfTuning.emaUnmute;
    presenceSelfTuning.emaMute = alpha * evidence.muteScore + (1 - alpha) * presenceSelfTuning.emaMute;
  }

  if (
    evidence.candidate === "NONE" &&
    silentMode &&
    (evidence.nameInInput || evidence.roomAddresses) &&
    evidence.unmuteScore >= presenceUnmuteEnterThreshold - 0.06
  ) {
    presenceUnmuteEnterThreshold = Math.max(0.72, presenceUnmuteEnterThreshold - 0.006);
    evidence.reasons.push("tune:near_unmute_ease");
  }

  if (appliedKind === "UNMUTE" || appliedKind === "MUTE") {
    const now = Date.now();
    const prev = presenceSelfTuning.lastAppliedKind;
    if (prev && prev !== appliedKind && now - presenceSelfTuning.lastAppliedAt < 9000) {
      presenceUnmuteEnterThreshold = Math.min(0.98, presenceUnmuteEnterThreshold + 0.012);
      presenceMuteEnterThreshold = Math.min(0.99, presenceMuteEnterThreshold + 0.012);
      logPresenceParallel("Presence Tune: oscillation dampening — thresholds nudged up.", "tune");
    }
    presenceSelfTuning.lastAppliedKind = appliedKind;
    presenceSelfTuning.lastAppliedAt = now;
  }

  pushPresenceDecisionHistory(evidence, appliedKind);
  applyPresenceIntelligenceFromHistory();

  presenceUnmuteEnterThreshold = Math.max(0.72, Math.min(0.98, presenceUnmuteEnterThreshold));
  presenceMuteEnterThreshold = Math.max(0.78, Math.min(0.99, presenceMuteEnterThreshold));
}

function startCooldown(nextState) {
  presenceControlState = "COOLDOWN";
  presenceCooldownNextState = nextState;
  presenceCooldownUntil = Date.now() + presenceControlCooldownMs;
}

function refreshControlState() {
  if (presenceControlState === "COOLDOWN" && Date.now() >= presenceCooldownUntil) {
    presenceControlState = presenceCooldownNextState;
  }
}

function tryApplyControl(intent, reason, opts = {}) {
  refreshControlState();
  if (presenceControlState === "COOLDOWN") {
    const bypassUnmute = opts.bypassCooldown === true && intent === "UNMUTE_AGENT_OUTPUT";
    if (bypassUnmute) {
      presenceControlState = presenceCooldownNextState;
      presenceCooldownUntil = 0;
      // #region agent log
      debugLog(
        "public/app.js:tryApplyControl",
        "cooldown bypass for ADDRESS_AGENT unmute",
        { nextState: presenceControlState },
        "H12",
        "post-fix"
      );
      // #endregion
    } else {
      presenceMetrics.blockedByCooldown += 1;
      logPresenceParallel(`Presence Guard: blocked by cooldown (${intent}).`, "guard");
      return false;
    }
  }
  if (intent === "MUTE_AGENT_OUTPUT") {
    setSilentMode(true, reason);
    sendControlText("Acknowledge silently. Do not generate audio until explicitly unmuted.");
    presenceMetrics.decisionsApplied += 1;
    startCooldown("SUPPRESSED");
    logPresenceParallel("Presence Action: mute applied.", "action");
    return true;
  }
  if (intent === "UNMUTE_AGENT_OUTPUT") {
    setSilentMode(false, reason);
    sendControlText("Audio output is enabled again.");
    presenceMetrics.decisionsApplied += 1;
    startCooldown("ACTIVE");
    logPresenceParallel("Presence Action: unmute applied.", "action");
    return true;
  }
  return false;
}

function logPresenceDpLine(evidence) {
  const emaU =
    presenceSelfTuning.emaUnmute != null ? Number(presenceSelfTuning.emaUnmute.toFixed(3)) : "n/a";
  const emaM =
    presenceSelfTuning.emaMute != null ? Number(presenceSelfTuning.emaMute.toFixed(3)) : "n/a";
  logPresenceParallel(
    `Presence DP: candidate=${evidence.candidate} unmute=${evidence.unmuteScore} mute=${evidence.muteScore} thr(u/m)=${evidence.unmuteThr}/${evidence.muteThr} ema(u/m)=${emaU}/${emaM} reasons=${evidence.reasons.join(",")}`,
    "dp"
  );
}

function applyPresenceDecision(result) {
  refreshControlState();
  const evidence = evaluatePresenceDecision(result);
  if (evidence.finalConfidence < presenceLowConfidenceThreshold && !evidence.bypassLowConfidence) {
    presenceMetrics.lowConfidenceSkips += 1;
    presenceMetrics.blockedByLowConfidence += 1;
    logPresenceParallel(
      `Presence Guard: low confidence ${Math.round(evidence.finalConfidence * 100)}%.`,
      "guard"
    );
    logPresenceDpLine(evidence);
    updatePresenceSelfTuning(evidence, null);
    logPresenceParallel(`Presence Action: no control change for intent=${result.intent}.`, "guard");
    return;
  }
  if (evidence.bypassLowConfidence && evidence.finalConfidence < presenceLowConfidenceThreshold) {
    logPresenceParallel(
      `Presence Guard: low confidence bypass (${Math.round(evidence.finalConfidence * 100)}%) — DP5/DP6 signal.`,
      "guard"
    );
  }

  logPresenceDpLine(evidence);

  let appliedKind = null;
  if (evidence.candidate === "UNMUTE") {
    const addressAgentHighConf =
      String(evidence.finalIntent || "") === "ADDRESS_AGENT" &&
      Number(evidence.finalConfidence || 0) + 1e-4 >= presenceMinConfidence;
    if (silentMode || presenceControlState === "SUPPRESSED" || presenceControlState === "COOLDOWN") {
      if (
        tryApplyControl("UNMUTE_AGENT_OUTPUT", "presence-dp-unmute", {
          bypassCooldown: addressAgentHighConf
        })
      ) {
        appliedKind = "UNMUTE";
        updatePresenceSelfTuning(evidence, appliedKind);
        return;
      }
    } else {
      logPresenceParallel("Presence Guard: candidate=UNMUTE but already active.", "guard");
    }
  }

  if (evidence.candidate === "MUTE") {
    if (!evidence.inListenOnlyWindow) {
      if (presenceControlState === "ACTIVE" || (!silentMode && presenceControlState === "COOLDOWN")) {
        if (tryApplyControl("MUTE_AGENT_OUTPUT", "presence-dp-mute")) {
          appliedKind = "MUTE";
          updatePresenceSelfTuning(evidence, appliedKind);
          return;
        }
      } else {
        logPresenceParallel("Presence Guard: candidate=MUTE but already suppressed.", "guard");
      }
    } else {
      logPresenceParallel("Presence Guard: mute blocked by listen-only window.", "guard");
    }
  }

  updatePresenceSelfTuning(evidence, null);

  debugLog(
    "public/app.js:applyPresenceDecision:noControl",
    "no control transition",
    {
      triggerSource: result.triggerSource || "unknown",
      intent: result.intent,
      confidence: evidence.finalConfidence,
      candidate: evidence.candidate,
      unmuteScore: evidence.unmuteScore,
      muteScore: evidence.muteScore,
      state: presenceControlState,
      silentMode
    },
    "H4"
  );

  logPresenceParallel(`Presence Action: no control change for intent=${result.intent}.`, "guard");
}

function trackPresenceInputTranscript(text, afterInterrupt) {
  if (!presenceShadowEnabled || !text) return;
  lastInputTranscriptAt = Date.now();
  pushTranscriptContext(recentInputTranscripts, text);
  presenceMetrics.totalInputTranscripts += 1;
  logPresenceParallel(
    `Presence Input Transcript: "${text.slice(0, 120)}${text.length > 120 ? "..." : ""}"`,
    "transcript"
  );
  if (afterInterrupt) {
    logPresenceParallel("Presence context: after barge-in / interrupt.", "meta");
  }

  scheduleInputClassification(text, afterInterrupt);
}

function trackPresenceOutputTranscript(text) {
  if (!presenceShadowEnabled || !text) return;
  lastOutputTranscriptAt = Date.now();
  pushTranscriptContext(recentOutputTranscripts, text);
  presenceMetrics.totalOutputTranscripts += 1;
  logPresenceParallel(
    `Presence Output Transcript: "${text.slice(0, 120)}${text.length > 120 ? "..." : ""}"`,
    "transcript"
  );
  scheduleOutputClassification(text);
}

function dumpPresenceMetrics() {
  if (!presenceShadowEnabled) return;
  const lines = [
    "Presence Metrics Snapshot",
    `- sessionStartedAt: ${presenceMetrics.sessionStartedAt || "n/a"}`,
    `- silentMode: ${silentMode ? "ON" : "OFF"}`,
    `- inputTranscripts: ${presenceMetrics.totalInputTranscripts}`,
    `- outputTranscripts: ${presenceMetrics.totalOutputTranscripts}`,
    `- outputAudioChunks: ${presenceMetrics.totalOutputAudioChunks}`,
    `- interruptedEvents: ${presenceMetrics.totalInterruptedEvents}`,
    `- decisionsApplied: ${presenceMetrics.decisionsApplied}`,
    `- lowConfidenceSkips: ${presenceMetrics.lowConfidenceSkips}`,
    `- modelClassifications: ${presenceMetrics.modelClassifications}`,
    `- modelErrors: ${presenceMetrics.modelErrors}`,
    `- modelTimeouts: ${presenceMetrics.modelTimeouts}`,
    `- modelAvgLatencyMs: ${presenceMetrics.modelAvgLatencyMs}`,
    `- controlState: ${presenceControlState}`,
    `- blockedByCooldown: ${presenceMetrics.blockedByCooldown}`,
    `- blockedByLowConfidence: ${presenceMetrics.blockedByLowConfidence}`,
    `- thresholds (live): unmute=${presenceUnmuteEnterThreshold.toFixed(3)} mute=${presenceMuteEnterThreshold.toFixed(3)}`,
    `- intel eases: mute=${presenceMetrics.intelMuteNearMissEases} unmute=${presenceMetrics.intelUnmuteNearMissEases}`,
    `- decisionHistory: ${presenceDecisionHistory.length} (max ${PRESENCE_INTEL_HISTORY_MAX})`
  ];
  logPresenceParallel(lines.join("\n"), "snapshot");
}

function logPresenceIntent(result) {
  const confidencePct = Math.round(result.confidence * 100);
  const strength = result.confidence >= presenceMinConfidence ? "strong" : "weak";
  const src = result.source ? ` [${result.source}]` : "";
  const modelLine = result.modelUsed ? `- model: ${result.modelUsed}` : null;
  const roomLine =
    result.roomIntent != null
      ? `- room: ${result.roomIntent} (${Math.round(Number(result.roomConfidence || 0) * 100)}%)`
      : null;
  const agentLine =
    result.agentIntent != null
      ? `- agent (Live output): ${result.agentIntent} (${Math.round(Number(result.agentConfidence || 0) * 100)}%)`
      : null;
  logPresenceParallel(
    [
      `Presence Shadow Decision${src}`,
      ...(modelLine ? [modelLine] : []),
      ...(roomLine ? [roomLine] : []),
      ...(agentLine ? [agentLine] : []),
      `- intent (final): ${result.intent}`,
      `- confidence: ${confidencePct}% (${strength})`,
      `- needsConfirmation: ${result.needsConfirmation ? "yes" : "no"}`,
      `- reason: ${result.reason}`,
      `- latencyMs: ${result.latencyMs}`
    ].join("\n"),
    "shadow"
  );
}

function playPcm24kBase64(base64Data) {
  ensureOutputContext();

  const binary = atob(base64Data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  const sampleCount = bytes.byteLength / 2;
  const floatData = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i += 1) {
    const s = view.getInt16(i * 2, true);
    floatData[i] = s / 0x8000;
  }

  const audioBuffer = outputCtx.createBuffer(1, sampleCount, 24000);
  audioBuffer.copyToChannel(floatData, 0);

  const source = outputCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(outputCtx.destination);
  source.onended = () => {
    activeSources.delete(source);
  };

  const now = outputCtx.currentTime;
  if (playHeadTime < now) playHeadTime = now;
  source.start(playHeadTime);
  activeSources.add(source);
  playHeadTime += audioBuffer.duration;
}

function sendRealtimeAudioChunk(floatChunk, sampleRate) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) return;

  const downsampled = downsampleTo16k(floatChunk, sampleRate);
  const pcmBytes = floatTo16BitPCM(downsampled);

  lastInputAt = performance.now();
  waitingFirstAudio = true;

  ws.send(
    JSON.stringify({
      realtimeInput: {
        audio: {
          mimeType: "audio/pcm;rate=16000",
          data: toBase64(pcmBytes)
        }
      }
    })
  );
}

async function startMic() {
  if (captureNode) return;
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });

  audioCtx = new AudioContext();
  const source = audioCtx.createMediaStreamSource(micStream);
  captureNode = audioCtx.createScriptProcessor(512, 1, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  captureNode.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    sendRealtimeAudioChunk(new Float32Array(input), audioCtx.sampleRate);
  };
  source.connect(captureNode);
  captureNode.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  setStatus("Mic streaming");
  log("Microphone started.");
  setButtons();
}

function stopMic() {
  if (captureNode) {
    captureNode.disconnect();
    captureNode.onaudioprocess = null;
    captureNode = null;
  }
  if (audioCtx) {
    audioCtx.close();
    audioCtx = null;
  }
  if (micStream) {
    micStream.getTracks().forEach((track) => track.stop());
    micStream = null;
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }
  setStatus("Mic stopped");
  log("Microphone stopped.");
  setButtons();
}

function describeWebSocketClose(code, reason) {
  const r = (reason && String(reason).trim()) || "";
  const hints = {
    1000: "normal close",
    1001: "endpoint going away (reload/navigate/server shutdown)",
    1006: "abnormal (no close frame — often network drop, sleep, or proxy timeout)",
    1008: "policy violation — API may reject the session (quota, model policy, or idle limit); try reconnect",
    1011: "server error"
  };
  const hint = hints[code] || "see RFC 6455 close codes";
  const extra =
    /abort/i.test(r) && code === 1008
      ? " (browser often reports 'aborted' here when the remote closes with policy; not necessarily your AbortController.)"
      : "";
  return `${hint}${extra}`;
}

function cleanupPresenceOnDisconnect() {
  if (presenceInputDebounceTimer) {
    clearTimeout(presenceInputDebounceTimer);
    presenceInputDebounceTimer = null;
  }
  if (presenceOutputDebounceTimer) {
    clearTimeout(presenceOutputDebounceTimer);
    presenceOutputDebounceTimer = null;
  }
  queuedPresenceRequest = null;
  presenceRequestInFlight = false;
  activePresenceRequestSource = null;
  if (presenceAbortController) {
    try {
      presenceAbortController.abort();
    } catch (_) {}
    presenceAbortController = null;
  }
  stopPresenceSessionReviewTimer();
}

function replaceWebSocketForConnect() {
  if (!ws) return;
  const old = ws;
  old.onclose = null;
  old.onerror = null;
  old.onmessage = null;
  old.onopen = null;
  try {
    if (old.readyState === WebSocket.OPEN || old.readyState === WebSocket.CONNECTING) {
      old.close(1000, "client replaced connection");
    }
  } catch (_) {}
}

function connect() {
  const apiKey = apiKeyEl.value.trim();
  const model = modelEl.value.trim();
  if (!apiKey) {
    setStatus("Missing API key");
    return;
  }
  if (!model) {
    setStatus("Missing model");
    return;
  }

  replaceWebSocketForConnect();

  const url =
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" +
    encodeURIComponent(apiKey);

  ws = new WebSocket(url);
  connected = true;
  setupComplete = false;
  pendingInterruptForPresence = false;
  resetPresenceMetrics();
  setButtons();
  setStatus("Connecting...");

  ws.onopen = () => {
    setStatus("Connected. Sending setup...");
    logPresenceParallel("Presence Shadow: enabled (observe-only).", "meta");
    const setupPayload = {
      setup: {
        model,
        systemInstruction: {
          parts: [
            {
              text:
                `You are ${agentName}, a polite participant in a multi-person room. ` +
                `Only respond when people address ${agentName} directly or clearly ask for your help. ` +
                "If conversation is between other participants, stay silent."
            }
          ]
        },
        generationConfig: {
          responseModalities: ["AUDIO"]
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false
          }
        }
      }
    };
    log(`Sending setup for model: ${model}`);
    ws.send(JSON.stringify(setupPayload));
  };

  ws.onmessage = async (event) => {
    let raw = event.data;
    try {
      if (raw instanceof Blob) {
        raw = await raw.text();
      } else if (raw instanceof ArrayBuffer) {
        raw = new TextDecoder().decode(raw);
      } else if (typeof raw !== "string") {
        raw = String(raw);
      }
    } catch (e) {
      log(`Failed to decode server message: ${String(e)}`);
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      log(`Failed to parse server message: ${String(e)} raw=${raw.slice(0, 200)}`);
      return;
    }

    if (msg.error) {
      setStatus("Server error");
      log(`Server error: ${JSON.stringify(msg.error)}`);
      return;
    }

    if (msg.setupComplete !== undefined) {
      setupComplete = true;
      setStatus("Setup complete. Ready.");
      log("Setup complete.");
      logPresenceParallel("Presence Shadow: ready. Use 'Dump Presence Metrics' anytime.", "meta");
      logPresenceParallel(
        `Session review (LLM): every ${Math.round(PRESENCE_SESSION_REVIEW_MS / 60000)} min while connected, after ≥${PRESENCE_SESSION_REVIEW_MIN_CLASSIFICATIONS} classifier calls (in-session only until session persistence lands).`,
        "meta"
      );
      startPresenceSessionReviewTimer();
      setButtons();
      return;
    }

    if (msg.serverContent?.interrupted) {
      presenceMetrics.totalInterruptedEvents += 1;
      clearPlaybackQueue();
      log("Interrupted: cleared output queue.");
      pendingInterruptForPresence = true;
    }

    const inputTranscript = msg.serverContent?.inputTranscription?.text;
    if (inputTranscript) {
      const afterInterrupt = pendingInterruptForPresence;
      pendingInterruptForPresence = false;
      trackPresenceInputTranscript(inputTranscript, afterInterrupt);
    }
    const outputTranscript = msg.serverContent?.outputTranscription?.text;
    if (outputTranscript) {
      trackPresenceOutputTranscript(outputTranscript);
    }

    if (msg.goAway) {
      const tl = msg.goAway.timeLeft;
      const tlStr = tl != null ? `${tl}s` : "unknown";
      log(
        `GoAway: session will end (timeLeft≈${tlStr}). Reconnect before timeout to avoid a hard disconnect.`
      );
      setStatus(`Live session ending (~${tlStr} left) — reconnect soon`);
    }

    if (msg.toolCall) {
      log("Tool call received (not used in milestone 0).");
    }

    const parts = msg.serverContent?.modelTurn?.parts || [];
    for (const part of parts) {
      if (part.inlineData?.data) {
        presenceMetrics.totalOutputAudioChunks += 1;
        if (silentMode) {
          continue;
        }
        if (waitingFirstAudio) {
          const rtMs = Math.round(performance.now() - lastInputAt);
          log(`First audio chunk latency: ${rtMs} ms`);
          waitingFirstAudio = false;
        }
        playPcm24kBase64(part.inlineData.data);
      }
      if (part.text) {
        log(`Model text: ${part.text}`);
      }
    }
  };

  ws.onerror = (event) => {
    setStatus("WebSocket error");
    log(`WebSocket error: ${JSON.stringify(event)}`);
  };

  ws.onclose = (e) => {
    connected = false;
    setupComplete = false;
    cleanupPresenceOnDisconnect();
    stopMic();
    const why = describeWebSocketClose(e.code, e.reason);
    setStatus(`Disconnected (${e.code})`);
    log(
      `Disconnected. code=${e.code} reason=${e.reason || "n/a"} — ${why}`
    );
    setButtons();
  };
}

function disconnect() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.close();
  }
}

function sendTextPing() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) return;
  waitingFirstAudio = false;
  ws.send(
    JSON.stringify({
      realtimeInput: {
        text: "Say short hello in one sentence."
      }
    })
  );
  log("Sent text ping.");
}

function toggleSilentMode() {
  const next = !silentMode;
  setSilentMode(next, "manual toggle");
  if (next) {
    sendControlText("Do not generate audio output until I explicitly say 'konusabilirsin'.");
  } else {
    sendControlText("Audio output is enabled again.");
  }
}

connectBtn.addEventListener("click", connect);
disconnectBtn.addEventListener("click", disconnect);
textPingBtn.addEventListener("click", sendTextPing);
dumpPresenceBtn.addEventListener("click", dumpPresenceMetrics);
if (clearPresenceChatBtn) {
  clearPresenceChatBtn.addEventListener("click", () => clearPresenceIntelChat());
}
if (presenceTuningSendBtn && presenceTuningInputEl) {
  presenceTuningSendBtn.addEventListener("click", () => sendPresenceTuningMessage());
  presenceTuningInputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendPresenceTuningMessage();
    }
  });
}
if (presenceInjectSendBtn && presenceInjectInputEl) {
  presenceInjectSendBtn.addEventListener("click", () => sendLiveInjectMessage());
  presenceInjectInputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendLiveInjectMessage();
    }
  });
}
toggleSilentBtn.addEventListener("click", toggleSilentMode);
startMicBtn.addEventListener("click", startMic);
stopMicBtn.addEventListener("click", stopMic);

setButtons();
if (presenceApiBaseInput) {
  try {
    const v = localStorage.getItem(PRESENCE_API_BASE_KEY);
    if (v) presenceApiBaseInput.value = v;
  } catch (_) {
    /* ignore */
  }
}
if (presenceApiBaseSaveBtn && presenceApiBaseInput) {
  presenceApiBaseSaveBtn.addEventListener("click", () => {
    const raw = presenceApiBaseInput.value.trim();
    if (!raw) {
      try {
        localStorage.removeItem(PRESENCE_API_BASE_KEY);
      } catch (_) {
        /* ignore */
      }
      refreshPresenceApiHealth();
      return;
    }
    try {
      const normalized = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
      const o = new URL(normalized).origin;
      if (o === window.location.origin) {
        try {
          localStorage.removeItem(PRESENCE_API_BASE_KEY);
        } catch (_) {
          /* ignore */
        }
        presenceApiBaseInput.value = "";
      } else {
        localStorage.setItem(PRESENCE_API_BASE_KEY, o);
        presenceApiBaseInput.value = o;
      }
    } catch {
      setPresenceWarning(
        "Invalid Presence API origin — paste the exact http://localhost:PORT from the terminal (no path). If many ports are busy, set PORT=3040 in .env and restart."
      );
      return;
    }
    refreshPresenceApiHealth();
  });
}
refreshPresenceApiHealth();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && window.location.protocol !== "file:") {
    refreshPresenceApiHealth();
  }
});
