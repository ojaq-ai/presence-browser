const statusEl = document.getElementById("status");
const logEl = document.getElementById("log");
const apiKeyEl = document.getElementById("apiKey");
const modelEl = document.getElementById("model");
const connectBtn = document.getElementById("connectBtn");
const textPingBtn = document.getElementById("textPingBtn");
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
const researchQueryInput = document.getElementById("researchQueryInput");
const researchRunBtn = document.getElementById("researchRunBtn");
const researchSendLiveBtn = document.getElementById("researchSendLiveBtn");
const researchResultEl = document.getElementById("researchResultEl");
const presenceApiBaseWrap = document.getElementById("presenceApiBaseWrap");
const presenceApiBaseInput = document.getElementById("presenceApiBaseInput");
const presenceApiBaseSaveBtn = document.getElementById("presenceApiBaseSaveBtn");
const presencePreferWaitToggle = document.getElementById("presencePreferWaitToggle");
const presenceFacilitationToggle = document.getElementById("presenceFacilitationToggle");
const dailyCheckinFocusInput = document.getElementById("dailyCheckinFocusInput");
const dailyCheckinRisksInput = document.getElementById("dailyCheckinRisksInput");
const dailyCheckinPreferenceInput = document.getElementById("dailyCheckinPreferenceInput");
const dailyCheckinSendBtn = document.getElementById("dailyCheckinSendBtn");

const PRESENCE_API_BASE_KEY = "geminiLivePresenceApiBase";
const PRESENCE_PREFER_WAIT_KEY = "geminiLivePresencePreferWait";
const PRESENCE_FACILITATION_KEY = "geminiLivePresenceFacilitationEnabled";
const INVESTOR_LIVE_ONLY_KEY = "labInvestorLiveOnly";
const investorLiveOnlyToggleEl = document.getElementById("investorLiveOnlyToggle");
const isInvestorLabPage = document.documentElement.classList.contains("lab-investor");

function readStoredInvestorLiveOnly() {
  if (!isInvestorLabPage) return false;
  try {
    return sessionStorage.getItem(INVESTOR_LIVE_ONLY_KEY) === "1";
  } catch (_) {
    return false;
  }
}

/** Last successful /api/research response for "Send result to Live". */
let lastResearchPayload = null;
const CLIENT_SESSION_ID = (() => {
  try {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  } catch (_) {
    /* ignore */
  }
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
})();

window.__GEMINI_LIVE_SESSION_ID__ = CLIENT_SESSION_ID;
(() => {
  const label = document.getElementById("sessionIdLabel");
  const link = document.getElementById("liveLogsViewerLink");
  if (label) label.textContent = CLIENT_SESSION_ID;
  if (link) {
    link.href = `live-logs.html?sessionId=${encodeURIComponent(CLIENT_SESSION_ID)}`;
  }
})();

/** Telemetry: last mic uplink time (performance.now) for first-audio delta; reset on Connect. */
let lastMicPerf = 0;
let telemetryFirstAudioDone = false;
let telemetryWsMsgCount = 0;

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

async function fetchPresenceApi(path, options = {}) {
  const primaryUrl = presenceApiUrl(path);
  const hasCustomBase = Boolean(getPresenceApiBaseOrigin());
  try {
    return await fetch(primaryUrl, options);
  } catch (primaryErr) {
    if (!hasCustomBase) throw primaryErr;
    const fallbackUrl = path.startsWith("/") ? path : `/${path}`;
    const fallbackRes = await fetch(fallbackUrl, options);
    if (fallbackRes.ok) {
      try {
        localStorage.removeItem(PRESENCE_API_BASE_KEY);
      } catch (_) {
        /* ignore */
      }
      if (presenceApiBaseInput) presenceApiBaseInput.value = "";
      setPresenceWarning(
        `Presence API origin auto-reset to ${window.location.origin} after custom origin failed (${primaryUrl}).`
      );
    }
    return fallbackRes;
  }
}

async function submitDailyCheckin() {
  if (!dailyCheckinSendBtn) return;
  const focus = String(dailyCheckinFocusInput?.value || "").trim();
  const risksRaw = String(dailyCheckinRisksInput?.value || "").trim();
  const facilitationPreference = String(dailyCheckinPreferenceInput?.value || "balanced").trim() || "balanced";
  const risks = risksRaw
    ? risksRaw
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
  dailyCheckinSendBtn.disabled = true;
  try {
    const res = await fetchPresenceApi("/api/checkins/daily", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: CLIENT_SESSION_ID,
        focus,
        risks,
        facilitationPreference
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      logPresenceParallel(`Daily check-in failed: ${data.error || res.status || "unknown"}`, "meta");
      return;
    }
    logPresenceParallel(
      `Daily check-in saved: focus="${focus || "(empty)"}", pref=${facilitationPreference}, risks=${risks.length}.`,
      "meta"
    );
  } catch (e) {
    logPresenceParallel(`Daily check-in error: ${String(e.message || e)}`, "meta");
  } finally {
    dailyCheckinSendBtn.disabled = false;
  }
}

/** NDJSON + GET /api/session-log/live SSE are on the page origin (server.js), not the optional Presence API host. */
function fetchPageOrigin(path, options = {}) {
  const p = path.startsWith("/") ? path : `/${path}`;
  return fetch(p, options);
}

/** Opaque session id for persistence / analytics (B). Returns null until we wire Live session metadata. */
function getPresenceSessionId() {
  return orchestratorMeetingId || CLIENT_SESSION_ID;
}

let orchestratorMeetingId = null;
let orchestratorStartInFlight = false;
let orchestratorUnsupported = false;
let orchestratorLastFrameSig = "";
let orchestratorLastFrameAt = 0;
const ORCHESTRATOR_FRAME_DEDUPE_MS = 2500;

async function startOrchestratorMeeting() {
  if (orchestratorUnsupported || orchestratorStartInFlight || orchestratorMeetingId) return;
  orchestratorStartInFlight = true;
  try {
    const res = await fetchPresenceApi("/api/meetings/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: CLIENT_SESSION_ID,
        title: "Browser Live Session"
      })
    });
    if (!res.ok) {
      if (res.status === 404) orchestratorUnsupported = true;
      return;
    }
    const data = await res.json().catch(() => ({}));
    const id = String(data?.meeting?.id || "");
    if (!id) return;
    orchestratorMeetingId = id;
    logPresenceParallel(`Orchestrator: meeting started (${id.slice(0, 12)}...).`, "meta");
  } catch (_) {
    // keep classify/step flow alive even if orchestrator is unavailable
  } finally {
    orchestratorStartInFlight = false;
  }
}

async function sendOrchestratorEvent(event = {}) {
  if (orchestratorUnsupported || !orchestratorMeetingId) return;
  try {
    const res = await fetchPresenceApi(`/api/meetings/${encodeURIComponent(orchestratorMeetingId)}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event)
    });
    if (res.status === 404) orchestratorUnsupported = true;
  } catch (_) {
    /* ignore */
  }
}

async function runOrchestratorFacilitation(classifier, thresholds = {}) {
  if (orchestratorUnsupported || !orchestratorMeetingId) return null;
  try {
    const res = await fetchPresenceApi(
      `/api/meetings/${encodeURIComponent(orchestratorMeetingId)}/facilitate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classifier, thresholds })
      }
    );
    if (!res.ok) {
      if (res.status === 404) orchestratorUnsupported = true;
      return null;
    }
    const data = await res.json().catch(() => null);
    if (!(data && data.ok)) return null;
    const sig = [
      String(data?.decision?.action || "NONE"),
      String(data?.frame?.mode || "LISTEN"),
      String(classifier?.intent || "NONE"),
      String(classifier?.triggerSource || "unknown")
    ].join("|");
    const now = Date.now();
    const repeated = sig === orchestratorLastFrameSig && now - orchestratorLastFrameAt <= ORCHESTRATOR_FRAME_DEDUPE_MS;
    orchestratorLastFrameSig = sig;
    orchestratorLastFrameAt = now;
    return { ...data, repeated };
  } catch (_) {
    return null;
  }
}

async function endOrchestratorMeeting() {
  if (orchestratorUnsupported || !orchestratorMeetingId) return;
  const meetingId = orchestratorMeetingId;
  orchestratorMeetingId = null;
  orchestratorLastFrameSig = "";
  orchestratorLastFrameAt = 0;
  try {
    await fetchPresenceApi(`/api/meetings/${encodeURIComponent(meetingId)}/end`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
  } catch (_) {
    /* ignore */
  }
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
    `recent DP rows (cand, u, m, thr_u, thr_m, applied, intent, yielding):`
  ];
  for (const e of presenceDecisionHistory.slice(-14)) {
    lines.push(
      `  ${e.cand} u=${e.u} m=${e.m} thr_u=${e.uThr} thr_m=${e.mThr} applied=${e.applied ?? "-"} intent=${e.intent} yielding=${e.yielding}`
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
  if (!presenceShadowEnabled) return;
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
  const reviewT0 = performance.now();
  let reviewOk = false;
  try {
    const res = await fetchPresenceApi("/api/presence/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        digest,
        snapshot: getPresenceSnapshot(),
        sessionId: CLIENT_SESSION_ID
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
    reviewOk = true;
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
    if (window.Telemetry) {
      window.Telemetry.sessionReviewDone(performance.now() - reviewT0, reviewOk);
    }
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
/** Single gain → destination so all agent audio mixes in one place (interrupt clears all sources). */
let outputBus = null;
let playHeadTime = 0;
const activeSources = new Set();
let lastControlIntent = "";
let lastControlAt = 0;
let lastParallelContextNudgeAt = 0;
let connected = false;
let setupComplete = false;
let lastInputAt = 0;
let waitingFirstAudio = false;
let lastFirstAudioArmAt = 0;
const FIRST_AUDIO_REARM_MIN_MS = 1800;
/** True after we sent a stay-silent Live text injection; cleared on respond guidance or session reset. */
let yieldingGuidanceActive = false;
/** Rolling classifier ticks for 1st↔3rd person transitions (ADDR / SIDE / MID). */
const PRESENCE_ROOM_MODE_WINDOW = 5;
let presenceRoomTickBuffer = [];
let lastDpLogCandidate = "";
let presenceDpLogCounter = 0;
/** Client-side playback clear: avoid ASR noise (short partials) + double-fires. */
let lastClientBargeClearAt = 0;
/** Client-side clear when server omits interrupt: stricter → fewer accidental cuts on short/noisy ASR. */
const CLIENT_BARGE_IN_MIN_CHARS = 26;
const CLIENT_BARGE_IN_COOLDOWN_MS = 2200;
/** Server interrupt: brief output-bus fade before AudioBufferSource.stop() to reduce harsh cuts. */
let playbackFadeFinishTimer = null;
const PLAYBACK_INTERRUPT_FADE_SEC = 0.048;
let presenceOutputTranscriptDebugCounter = 0;
let presencePreferWaitOverMuteEnabled = false;
const presenceModelShadowEnabled = true;
/**
 * Master switch: when false, no automatic respond guidance (UNMUTE) from DP or name-hit.
 */
const PRESENCE_AUTO_UNMUTE_ENABLED = true;

/** Direct name in transcript while yielding: send respond guidance if master is on. */
const PRESENCE_INSTANT_NAME_RESPOND_ENABLED = true;

const presenceMinConfidence = 0.8;

/**
 * Narrow allow-list so DP does not spam respond guidance on weak UNMUTE scores.
 */
function presenceAllowsAutoUnmuteEvidence(evidence) {
  if (evidence.similarNameFalsePositive) return false;
  const intent = String(evidence.finalIntent || "");
  const conf = Number(evidence.finalConfidence || 0);
  if (intent === "ADDRESS_AGENT" && conf + 1e-4 >= presenceMinConfidence) return true;
  if (intent === "UNMUTE_AGENT_OUTPUT" && conf >= 0.82) return true;
  return false;
}

/**
 * Stay-silent injection only when the classifier commits that the agent should yield
 * (MUTE_AGENT_OUTPUT / NOT_FOR_AGENT at sufficient confidence). DP candidate=MUTE alone is not enough.
 */
function presenceSemanticAllowsAutoMute(evidence) {
  const intent = String(evidence.finalIntent || "");
  const conf = Number(evidence.finalConfidence || 0);
  if (intent === "MUTE_AGENT_OUTPUT" && conf >= 0.55) return true;
  if (intent === "NOT_FOR_AGENT" && conf >= 0.65) return true;
  return false;
}
const presenceMinTranscriptLength = 3;
const presenceContextWindowSize = 3;
const presenceInputDebounceMs = 50;
const presenceSuppressedInputDebounceMs = 0;
const presenceOutputDebounceMs = 500;
const presenceOutputTriggerMinIdleMs = 1800;
const PRESENCE_OUTPUT_TRIGGER_MIN_INTERVAL_MS = 3200;
const PRESENCE_OUTPUT_TRIGGER_MIN_APPEND_CHARS = 18;
const presenceHighConfidenceThreshold = 0.85;
const PRESENCE_LOW_CONF_BASE = 0.68;
let presenceLowConfidenceThreshold = PRESENCE_LOW_CONF_BASE;
const presenceControlCooldownMs = 2500;
/** Min time between respond-guidance (UNMUTE) injections unless latest input names the agent. */
const RESPOND_GUIDANCE_MIN_INTERVAL_MS = 10000;
let lastRespondGuidanceAt = 0;
/** Defer respond-guidance websocket text until TTS idle — sending during playback correlates with extra interrupts / stutter. */
let pendingRespondGuidance = null;
let pendingMuteGuidance = null;
let lastPlaybackHardStopWallMs = 0;
const presenceInputDominanceWindowMs = 900;
const presenceListenOnlyWindowMs = 1200;
/** Runtime-tuned defaults from session logs: reduce over-eager mute, keep fast unmute responsiveness. */
const PRESENCE_MUTE_ENTER_BASE = 0.93;
const PRESENCE_UNMUTE_ENTER_BASE = 0.75;
const PRESENCE_SCORE_MARGIN_BASE = 0.055;
let presenceScoreMargin = PRESENCE_SCORE_MARGIN_BASE;
/** Rolling window for stepwise “presence intelligence” (near-miss → threshold ease). */
const PRESENCE_INTEL_HISTORY_MAX = 16;
const PRESENCE_INTEL_WINDOW = 8;
const PRESENCE_INTEL_NEAR_BAND = 0.055;
const PRESENCE_INTEL_NEAR_MISS_MIN = 3;
const PRESENCE_INTEL_MUTE_EASE = 0.005;
const PRESENCE_INTEL_UNMUTE_EASE = 0.005;
const PRESENCE_ARBITER_DEDUPE_MS = 2500;
const PRESENCE_ARBITER_FLIP_MS = 4500;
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
const presenceArbiterState = {
  lastSignature: "",
  lastAt: 0,
  lastAppliedAction: "NONE",
  lastAppliedAt: 0
};
let presenceRequestInFlight = false;
let pendingInterruptForPresence = false;
let presenceInputDebounceTimer = null;
let presenceOutputDebounceTimer = null;
let queuedPresenceRequest = null;
let presenceAbortController = null;
let activePresenceRequestSource = null;
let presenceShadowEnabled = !readStoredInvestorLiveOnly();
let presenceFacilitationEnabled = true;

function clearPresenceShadowPipelines() {
  if (presenceInputDebounceTimer) {
    clearTimeout(presenceInputDebounceTimer);
    presenceInputDebounceTimer = null;
  }
  if (presenceOutputDebounceTimer) {
    clearTimeout(presenceOutputDebounceTimer);
    presenceOutputDebounceTimer = null;
  }
  queuedPresenceRequest = null;
  if (presenceAbortController) {
    try {
      presenceAbortController.abort();
    } catch (_) {}
  }
  presenceRequestInFlight = false;
  activePresenceRequestSource = null;
  presenceAbortController = null;
  stopPresenceSessionReviewTimer();
}

let lastPresenceClassifySignature = "";
let lastPresenceClassifyAt = 0;
let currentAssistantOutputTranscript = "";
let lastOutputTriggerAt = 0;
let lastOutputTriggerText = "";
const recentInputTranscripts = [];
const recentOutputTranscripts = [];
let lastInputTranscriptAt = 0;
let lastOutputTranscriptAt = 0;
/** Streaming transcript: log coalescing only (classification still runs every update). */
const PRESENCE_TRANSCRIPT_LOG_MIN_CHARS_DELTA = 22;
const PRESENCE_TRANSCRIPT_LOG_MIN_INTERVAL_MS = 900;
let lastPresenceInputLogText = "";
let lastPresenceInputLogAt = 0;
let lastPresenceOutputLogText = "";
let lastPresenceOutputLogAt = 0;
let lastNoControlSignature = "";
let lastNoControlAt = 0;
let presenceControlState = "ACTIVE";
let presenceCooldownUntil = 0;
let presenceCooldownNextState = "ACTIVE";
const strongNotForAgentHits = [];
const strongAddressHitsWhileSuppressed = [];
/** Prior user/model turns for POST /api/presence/adjust (excludes current message). */
const presenceTuningHistory = [];
const PRESENCE_TUNING_HISTORY_MAX = 20;
/** Live VAD: longer silence + LOW start sensitivity → fewer false “user spoke” events → less server interrupt while agent talks. */
const LIVE_VAD_SILENCE_MS = 520;
const LIVE_VAD_PREFIX_MS = 80;
/** Mic capture buffer size (samples). Smaller → more frequent uplink chunks (~lower input latency). */
const MIC_SCRIPT_PROCESSOR_SAMPLES = 256;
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
  yieldingGuidanceActive = false;
  presenceControlState = "ACTIVE";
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
  lastPresenceInputLogText = "";
  lastPresenceInputLogAt = 0;
  lastPresenceOutputLogText = "";
  lastPresenceOutputLogAt = 0;
  lastOutputTriggerAt = 0;
  lastOutputTriggerText = "";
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
  fetchPageOrigin("/api/session-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: CLIENT_SESSION_ID,
      ts: now,
      message: String(message || ""),
      kind: "app-log"
    })
  }).catch(() => {});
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
    if (text.includes("respond guidance sent") || text.includes("unmute applied")) row.dataset.tone = "unmute";
    else if (text.includes("stay silent guidance sent") || text.includes("mute applied")) row.dataset.tone = "mute";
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
  const wrapped = `[Presence whisper] Operator note (do not speak aloud): ${text}`;
  sendControlText(wrapped);
  appendPresenceInjectMessage("sent", wrapped);
  presenceInjectInputEl.value = "";
  log(`Live inject: ${wrapped.slice(0, 220)}${wrapped.length > 220 ? "…" : ""}`);
}

function formatResearchResultForDisplay(data) {
  const lines = [];
  if (data.text) lines.push(data.text);
  const meta = [];
  if (data.model) meta.push(data.model);
  if (data.toolFormat) meta.push(`tool:${data.toolFormat}`);
  if (typeof data.latencyMs === "number") meta.push(`${data.latencyMs}ms`);
  if (meta.length) lines.push(`\n— ${meta.join(" · ")}`);
  if (Array.isArray(data.attempts) && data.attempts.length > 1) {
    lines.push(`\n(attempts: ${data.attempts.join(" → ")})`);
  }
  const g = data.grounding;
  if (g && Array.isArray(g.webSearchQueries) && g.webSearchQueries.length) {
    lines.push(`\nQueries: ${g.webSearchQueries.join(" | ")}`);
  }
  if (g && Array.isArray(g.sources) && g.sources.length) {
    lines.push("\nSources:");
    for (const s of g.sources) {
      const t = s.title || s.uri || "";
      lines.push(`- ${t}${s.uri ? `\n  ${s.uri}` : ""}`);
    }
  }
  return lines.join("\n");
}

async function runResearchFromUi() {
  if (!researchQueryInput || !researchRunBtn) return;
  const query = researchQueryInput.value.trim();
  if (!query) return;

  lastResearchPayload = null;
  if (researchSendLiveBtn) researchSendLiveBtn.disabled = true;
  researchRunBtn.disabled = true;
  if (researchResultEl) {
    researchResultEl.hidden = false;
    researchResultEl.classList.remove("presence-research-pre--error");
    researchResultEl.textContent = "Searching…";
  }

  const researchT0 = performance.now();
  try {
    const res = await fetchPresenceApi("/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, sessionId: CLIENT_SESSION_ID })
    });
    const json = await res.json().catch(() => ({}));
    const researchMs = Math.round(performance.now() - researchT0);
    if (!res.ok || !json.ok) {
      if (window.Telemetry) {
        window.Telemetry.researchDone(researchMs, false);
      }
      const errText = json.error || res.statusText || "Request failed";
      if (researchResultEl) {
        researchResultEl.classList.add("presence-research-pre--error");
        researchResultEl.textContent = errText;
      }
      log(`Research failed: ${errText}`);
      return;
    }
    if (window.Telemetry) {
      window.Telemetry.researchDone(researchMs, true);
    }
    lastResearchPayload = json;
    if (researchResultEl) {
      researchResultEl.classList.remove("presence-research-pre--error");
      researchResultEl.textContent = formatResearchResultForDisplay(json);
    }
    if (researchSendLiveBtn) researchSendLiveBtn.disabled = false;
    log(`Research ok (${json.latencyMs ?? "?"}ms, model ${json.model || "?"})`);
  } catch (e) {
    if (window.Telemetry) {
      window.Telemetry.researchDone(Math.round(performance.now() - researchT0), false);
    }
    const msg = String(e.message || e);
    if (researchResultEl) {
      researchResultEl.classList.add("presence-research-pre--error");
      researchResultEl.textContent = msg;
    }
    log(`Research error: ${msg}`);
  } finally {
    researchRunBtn.disabled = false;
  }
}

function sendResearchSummaryToLive() {
  if (!lastResearchPayload || typeof lastResearchPayload.text !== "string" || !lastResearchPayload.text.trim()) {
    return;
  }
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) {
    appendPresenceInjectMessage(
      "error",
      "Connect and wait for setup complete before sending research to the Live model."
    );
    return;
  }
  const body = lastResearchPayload.text.trim();
  const wrapped =
    `[Presence whisper] Web research summary (do not read aloud; use only as silent context):\n${body}`;
  sendControlText(wrapped);
  appendPresenceInjectMessage("sent", wrapped);
  log(`Live research inject: ${wrapped.slice(0, 220)}${wrapped.length > 220 ? "…" : ""}`);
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
    yieldingGuidanceActive,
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
  const tuningT0 = performance.now();
  try {
    const res = await fetchPresenceApi("/api/presence/adjust", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: text,
        history: presenceTuningHistory.slice(0, -1),
        snapshot: getPresenceSnapshot(),
        sessionId: CLIENT_SESSION_ID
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
      if (window.Telemetry) {
        window.Telemetry.tuningDone(performance.now() - tuningT0, false);
      }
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
    if (window.Telemetry) {
      window.Telemetry.tuningDone(performance.now() - tuningT0, true);
    }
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
    if (window.Telemetry) {
      window.Telemetry.tuningDone(performance.now() - tuningT0, false);
    }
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
    fetchPageOrigin("/api/debug-log", {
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
  dumpPresenceBtn.disabled = !connected || !setupComplete || !presenceShadowEnabled;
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
    const res = await fetchPresenceApi("/api/presence/health", {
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

async function hydrateApiKeyFromServer() {
  if (!apiKeyEl || String(apiKeyEl.value || "").trim()) return;
  try {
    const res = await fetchPresenceApi("/api/runtime-config", {
      method: "GET",
      headers: { Accept: "application/json" }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.ok && data.hasGeminiApiKey && typeof data.geminiApiKey === "string") {
      apiKeyEl.value = data.geminiApiKey;
      log("API key auto-loaded from server .env.");
    }
  } catch (_) {
    // Silent fallback: user can still paste API key manually.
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
    outputBus = outputCtx.createGain();
    outputBus.gain.value = 1;
    outputBus.connect(outputCtx.destination);
    playHeadTime = outputCtx.currentTime;
  }
}

function hardStopPlaybackSources() {
  if (!outputCtx) return;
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
  if (!Number.isFinite(playHeadTime)) {
    playHeadTime = 0;
  }
  lastPlaybackHardStopWallMs = Date.now();
}

/**
 * Stops queued agent audio. Uses a short master fade on `outputBus` before stopping sources
 * so Live API interrupts are less clicky; a second interrupt during fade hard-stops immediately.
 */
function clearPlaybackQueue() {
  ensureOutputContext();
  if (!outputCtx || !outputBus) return;

  if (playbackFadeFinishTimer != null) {
    clearTimeout(playbackFadeFinishTimer);
    playbackFadeFinishTimer = null;
    hardStopPlaybackSources();
    const tReset = outputCtx.currentTime;
    outputBus.gain.cancelScheduledValues(tReset);
    outputBus.gain.setValueAtTime(1, tReset);
  }

  if (activeSources.size === 0) {
    return;
  }

  const now = outputCtx.currentTime;
  outputBus.gain.cancelScheduledValues(now);
  const gv = outputBus.gain.value;
  outputBus.gain.setValueAtTime(gv <= 0 ? 1 : Math.min(1, Math.max(0.0001, gv)), now);
  outputBus.gain.linearRampToValueAtTime(0, now + PLAYBACK_INTERRUPT_FADE_SEC);

  playbackFadeFinishTimer = setTimeout(() => {
    playbackFadeFinishTimer = null;
    hardStopPlaybackSources();
    const t2 = outputCtx.currentTime;
    outputBus.gain.cancelScheduledValues(t2);
    outputBus.gain.setValueAtTime(1, t2);
  }, PLAYBACK_INTERRUPT_FADE_SEC * 1000 + 12);
}

function outputBusyMs() {
  if (!outputCtx || !Number.isFinite(playHeadTime)) return 0;
  return Math.max(0, Math.round((playHeadTime - outputCtx.currentTime) * 1000));
}

function isOutputStillPlaying() {
  return activeSources.size > 0 || outputBusyMs() > 120;
}

function flushPendingRespondGuidanceIfIdle() {
  if (!pendingRespondGuidance) return;
  if (Date.now() - lastPlaybackHardStopWallMs < 220) return;
  if (activeSources.size > 0) return;
  const p = pendingRespondGuidance;
  pendingRespondGuidance = null;
  const ok = tryApplyControl("UNMUTE_AGENT_OUTPUT", p.reason, {
    ...p.opts,
    bypassRespondRateLimit: true
  });
  if (ok) {
    updatePresenceSelfTuning(p.evidence, "UNMUTE");
  } else {
    presenceMetrics.deferredRespondFlushFailed =
      (presenceMetrics.deferredRespondFlushFailed || 0) + 1;
    logPresenceParallel(
      "Presence Guard: deferred respond guidance dropped (flush failed).",
      "guard"
    );
  }
}

function flushPendingMuteGuidanceIfIdle() {
  if (!pendingMuteGuidance) return;
  if (Date.now() - lastPlaybackHardStopWallMs < 220) return;
  if (activeSources.size > 0) return;
  const p = pendingMuteGuidance;
  pendingMuteGuidance = null;
  sendStaySilentInjection(p.reason || "presence-dp-mute-deferred");
  yieldingGuidanceActive = true;
  presenceMetrics.decisionsApplied += 1;
  startCooldown("ACTIVE");
  logPresenceParallel("Presence Action: stay silent guidance sent (deferred).", "action");
}

function buildStaySilentInjectionText(reason) {
  const r = reason ? ` Context: ${reason}.` : "";
  return (
    `[Presence whisper] Policy: yield — do not speak until someone clearly addresses you or asks you a direct question.` +
    ` Listen only; never read this line aloud.${r}`
  );
}

function buildUnmuteGuidanceText(reason) {
  const r = reason ? ` (${reason})` : "";
  return (
    `[Presence whisper] Policy: you may speak briefly when the room addresses you or uses your name.` +
    ` Never read this line aloud.${r}`
  );
}

function sendStaySilentInjection(reason) {
  sendControlText(buildStaySilentInjectionText(reason));
}

function sendUnmuteGuidanceInjection(reason) {
  sendControlText(buildUnmuteGuidanceText(reason));
}

function sendControlText(text) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) return;
  // #region agent log
  debugLog(
    "public/app.js:sendControlText",
    "control text sent to live websocket",
    {
      textSample: String(text || "").slice(0, 100),
      yieldingGuidanceActive,
      state: presenceControlState
    },
    "H20",
    "run5"
  );
  // #endregion
  ws.send(
    JSON.stringify({
      realtimeInput: {
        text
      }
    })
  );
}

function sendParallelContextNudgeFromInput(text) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) return;
  const now = Date.now();
  if (now - lastParallelContextNudgeAt < 1500) return;
  const sample = String(text || "").trim().slice(0, 120);
  if (!sample) return;
  lastParallelContextNudgeAt = now;
  const prompt =
    `[Presence whisper] Parallel context (do not speak this block).\n` +
    `Latest room utterance: "${sample}"\n` +
    `If direct address to ${agentName}, be ready to respond briefly; otherwise keep yielding.`;
  // #region agent log
  debugLog(
    "public/app.js:sendParallelContextNudgeFromInput",
    "parallel context nudge sent while classifier runs",
    { sample, yieldingGuidanceActive, state: presenceControlState },
    "H26",
    "run9"
  );
  // #endregion
  sendControlText(prompt);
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
  if (!presenceShadowEnabled) return;
  if (!presenceFacilitationEnabled) return;
  const hasInput =
    typeof request.latestInputTranscript === "string" &&
    request.latestInputTranscript.trim().length >= presenceMinTranscriptLength;
  const hasOutput =
    typeof request.latestOutputTranscript === "string" &&
    request.latestOutputTranscript.trim().length >= presenceMinTranscriptLength;
  if (!hasInput && !hasOutput) return;
  const signature = [
    request.triggerSource || "unknown",
    String(request.latestInputTranscript || "").trim().slice(0, 80),
    String(request.latestOutputTranscript || "").trim().slice(0, 80),
    yieldingGuidanceActive ? "yielding" : "active"
  ].join("|");
  const now = Date.now();
  // #region agent log
  debugLog(
    "public/app.js:runPresenceClassification:signature",
    "presence request signature",
    {
      signature,
      sameAsPrevious: signature === lastPresenceClassifySignature,
      sincePreviousMs: lastPresenceClassifyAt ? now - lastPresenceClassifyAt : null
    },
    "H14",
    "run3"
  );
  // #endregion
  lastPresenceClassifySignature = signature;
  lastPresenceClassifyAt = now;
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
      yieldingGuidanceActive
    },
    "H1"
  );

  presenceRequestInFlight = true;
  activePresenceRequestSource = request.triggerSource || "unknown";
  presenceAbortController = new AbortController();
  const started = performance.now();
  try {
    const recentInputForClassifier = Boolean(request.afterInterrupt)
      ? [String(request.latestInputTranscript || "")]
      : recentInputTranscripts.slice(-2);
    const recentOutputForClassifier = Boolean(request.afterInterrupt)
      ? [String(request.latestOutputTranscript || "")]
      : recentOutputTranscripts.slice(-2);
    const res = await fetchPresenceApi("/api/presence/classify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: presenceAbortController.signal,
      body: JSON.stringify({
        latestInputTranscript: request.latestInputTranscript || "",
        latestOutputTranscript: request.latestOutputTranscript || "",
        recentInputTranscripts: recentInputForClassifier,
        recentOutputTranscripts: recentOutputForClassifier,
        silentMode: yieldingGuidanceActive,
        afterInterrupt: Boolean(request.afterInterrupt),
        sessionId: CLIENT_SESSION_ID
      })
    });
    const data = await res.json().catch(() => ({}));
    const elapsedMs = Math.round(performance.now() - started);

    if (!data.ok) {
      if (window.Telemetry) {
        window.Telemetry.presenceClassifyDone(elapsedMs, false);
      }
      if (String(data.error || "").includes("timeout")) {
        presenceMetrics.modelTimeouts += 1;
      } else {
        presenceMetrics.modelErrors += 1;
      }
      logPresenceParallel(`Presence (server): ${data.error || res.status || "unknown"}`, "meta");
      return;
    }

    if (window.Telemetry) {
      window.Telemetry.presenceClassifyDone(elapsedMs, true);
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
    /** Latest line only — avoids stale "Alex" in the sliding window driving unmute spam. */
    const inputMentionsAgentLatest = nameRe.test(latestIn);
    const inputMentionsAgent = inputMentionsAgentLatest || nameRe.test(recentInForName);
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
      inputMentionsAgentLatest,
      latestInputTranscript: latestIn,
      latestOutputTranscript: String(request.latestOutputTranscript || ""),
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
        yieldingGuidanceActive
      },
      "H2"
    );
    logPresenceIntent(result);
    const orchestratorOut = await runOrchestratorFacilitation(result, {
      unmuteThreshold: presenceUnmuteEnterThreshold,
      muteThreshold: presenceMuteEnterThreshold,
      lowConfidenceThreshold: presenceLowConfidenceThreshold,
      scoreMargin: presenceScoreMargin
    });
    if (orchestratorOut?.frame?.mode) {
      if (!orchestratorOut.repeated) {
        logPresenceParallel(
          `Orchestrator frame: mode=${orchestratorOut.frame.mode} action=${String(orchestratorOut.decision?.action || "NONE")}.`,
          "meta"
        );
      }
    }
    applyPresenceDecision(result);
  } catch (err) {
    if (window.Telemetry) {
      window.Telemetry.presenceClassifyDone(Math.round(performance.now() - started), false);
    }
    if (err?.name === "AbortError") {
      logPresenceParallel(
        `Presence (server): request aborted (preempted ${activePresenceRequestSource || "unknown"}).`,
        "meta"
      );
    } else {
      presenceMetrics.modelErrors += 1;
      logPresenceParallel(
        `Presence (server): fetch failed toward ${presenceApiEffectiveLabel()} — ${String(err)}`,
        "meta"
      );
      refreshPresenceApiHealth();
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
  const fastLane =
    yieldingGuidanceActive || presenceControlState === "COOLDOWN";
  const debounceMs = fastLane ? presenceSuppressedInputDebounceMs : presenceInputDebounceMs;
  presenceInputDebounceTimer = setTimeout(() => {
    presenceInputDebounceTimer = null;
    // #region agent log
    debugLog(
      "public/app.js:scheduleInputClassification:lane",
      "input classification lane selected",
      {
        fastLane,
        debounceMs,
        state: presenceControlState,
        yieldingGuidanceActive,
        inputLen: String(latestInputTranscript || "").length
      },
      "H27",
      "run10"
    );
    // #endregion
    const request = {
      latestInputTranscript,
      latestOutputTranscript: fastLane ? "" : recentOutputTranscripts[recentOutputTranscripts.length - 1] || "",
      afterInterrupt: Boolean(afterInterrupt),
      triggerSource: "input"
    };
    logPresenceParallel(fastLane ? "Presence Trigger: input-fast-lane" : "Presence Trigger: input-fast", "meta");
    if (presenceRequestInFlight) {
      if (activePresenceRequestSource === "output" && presenceAbortController) {
        logPresenceParallel("Presence Queue: input-fast preempting in-flight output-slow request.", "meta");
        presenceAbortController.abort();
      }
      queuePresenceRequest(request);
      return;
    }
    runPresenceClassification(request);
  }, debounceMs);
}

function scheduleOutputClassification(latestOutputTranscript) {
  if (presenceOutputDebounceTimer) clearTimeout(presenceOutputDebounceTimer);
  presenceOutputDebounceTimer = setTimeout(() => {
    presenceOutputDebounceTimer = null;
    const now = Date.now();
    const outputText = String(latestOutputTranscript || "").trim();
    if (!outputText) return;
    const inputIdleMs = lastInputTranscriptAt ? now - lastInputTranscriptAt : Number.MAX_SAFE_INTEGER;
    const appendedChars = outputText.startsWith(lastOutputTriggerText)
      ? outputText.length - lastOutputTriggerText.length
      : outputText === lastOutputTriggerText
        ? 0
        : outputText.length;
    const sinceLastOutputTriggerMs = lastOutputTriggerAt ? now - lastOutputTriggerAt : Number.MAX_SAFE_INTEGER;
    debugLog(
      "public/app.js:scheduleOutputClassification:gate",
      "output-slow gate check",
      {
        inputIdleMs,
        minIdleMs: presenceOutputTriggerMinIdleMs,
        latestOutputLen: outputText.length,
        sinceLastOutputTriggerMs,
        appendedChars,
        yieldingGuidanceActive
      },
      "H3"
    );
    if (inputIdleMs < presenceOutputTriggerMinIdleMs) {
      return;
    }
    // Output-slow is a fallback signal; once yielding starts, stay input-dominant.
    if (yieldingGuidanceActive) {
      return;
    }
    if (
      sinceLastOutputTriggerMs < PRESENCE_OUTPUT_TRIGGER_MIN_INTERVAL_MS &&
      appendedChars < PRESENCE_OUTPUT_TRIGGER_MIN_APPEND_CHARS
    ) {
      return;
    }
    // #region agent log
    debugLog(
      "public/app.js:scheduleOutputClassification:outputText",
      "output trigger transcript sample",
      {
        latestOutputSample: outputText.slice(0, 80),
        latestOutputLen: outputText.length
      },
      "H16",
      "run3"
    );
    // #endregion
    const request = {
      latestInputTranscript: recentInputTranscripts[recentInputTranscripts.length - 1] || "",
      latestOutputTranscript: outputText,
      afterInterrupt: false,
      triggerSource: "output"
    };
    lastOutputTriggerAt = now;
    lastOutputTriggerText = outputText;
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
function pushPresenceRoomTick(result, opts = {}) {
  const ri = String(result.roomIntent || "");
  const name = result.inputMentionsAgentLatest === true;
  const modelAddr = ri === "ROOM_ADDRESSES_AGENT";
  const ignoreModelAddr = opts.ignoreModelRoomAddr === true;
  const countsAsAddr = (modelAddr && !ignoreModelAddr) || name;
  let tick = "MID";
  if (countsAsAddr) tick = "ADDR";
  else if (ri === "ROOM_SIDE_CONVERSATION") tick = "SIDE";
  presenceRoomTickBuffer.push(tick);
  if (presenceRoomTickBuffer.length > PRESENCE_ROOM_MODE_WINDOW) {
    presenceRoomTickBuffer.shift();
  }
}

/**
 * @returns {"ADDRESSING"|"SIDE"|"AMBIGUOUS"}
 */
function getPresenceStableRoomMode() {
  const buf = presenceRoomTickBuffer;
  if (buf.length < 2) return "AMBIGUOUS";
  let addr = 0;
  let side = 0;
  for (const t of buf) {
    if (t === "ADDR") addr += 1;
    else if (t === "SIDE") side += 1;
  }
  if (addr >= 2 && addr >= side) return "ADDRESSING";
  if (side >= 2 && side > addr) return "SIDE";
  return "AMBIGUOUS";
}

/**
 * Model often confuses the assistant name with homonyms (e.g. "Alexa" vs "Alex").
 * When latest line clearly refers to the product "Alexa" but not the word "Alex", do not treat as addressing our agent.
 */
function presenceLatestLooksLikeSimilarNameNotAgent(latestIn) {
  const t = String(latestIn || "");
  const an = String(agentName || "").trim();
  if (an.length < 2) return false;
  const anLow = an.toLowerCase();
  if (anLow === "alex") {
    if (/\balexa\b/i.test(t) && !/\balex\b/i.test(t)) return true;
  }
  return false;
}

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

  const latestInOnly = String(result.latestInputTranscript || "");
  const modelSaysRoomAddresses = roomIntent === "ROOM_ADDRESSES_AGENT";
  const similarNameFalsePositive = presenceLatestLooksLikeSimilarNameNotAgent(latestInOnly);
  const roomAddresses = modelSaysRoomAddresses && !similarNameFalsePositive;
  if (modelSaysRoomAddresses && similarNameFalsePositive) {
    reasons.push("DP1b:room_addr_ignored(similar_name_noise)");
  }
  const roomSide = roomIntent === "ROOM_SIDE_CONVERSATION";
  const roomBackchannel = roomIntent === "ROOM_BACKCHANNEL";
  const agentEngaging = agentIntent === "AGENT_ENGAGING_USER";
  const agentYielding = agentIntent === "AGENT_YIELDING" || agentIntent === "AGENT_SILENT_OR_EMPTY";
  const nameInInput = result.inputMentionsAgentLatest === true;

  pushPresenceRoomTick(result, { ignoreModelRoomAddr: similarNameFalsePositive });
  const stableRoomMode = getPresenceStableRoomMode();

  let unmuteScore = 0;
  let muteScore = 0;

  const strongModelMute =
    finalIntent === "MUTE_AGENT_OUTPUT" && finalConfidence >= 0.6;
  const preferWaitOverMute =
    (finalIntent === "NOT_FOR_AGENT" || finalIntent === "MUTE_AGENT_OUTPUT") &&
    agentIntent === "AGENT_YIELDING" &&
    !roomAddresses &&
    !nameInInput;
  const roomOwnsFloor =
    !roomAddresses &&
    !nameInInput &&
    (roomSide ||
      finalIntent === "NOT_FOR_AGENT" ||
      finalIntent === "MUTE_AGENT_OUTPUT" ||
      (stableRoomMode === "SIDE" && finalIntent !== "ADDRESS_AGENT"));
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
  if (finalIntent === "ADDRESS_AGENT" && !similarNameFalsePositive) {
    unmuteScore += 0.15;
  } else if (finalIntent === "ADDRESS_AGENT" && similarNameFalsePositive) {
    reasons.push("DP_ADDR:intent_dampened(similar_name_noise)");
  }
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
  if (stableRoomMode === "ADDRESSING" && roomSideWeight > 0) {
    const damp = roomSideWeight * 0.72;
    muteScore -= damp;
    reasons.push(`DP9:addr_mode_dampens_side(-${damp.toFixed(2)})`);
  }
  if (stableRoomMode === "SIDE" && roomAddresses && roomConfidence + 1e-6 < 0.74 && !nameInInput) {
    unmuteScore -= 0.1;
    reasons.push("DP9:side_mode_dampens_weak_addr");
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
  if (
    !similarNameFalsePositive &&
    (roomAddresses || nameInInput || finalIntent === "ADDRESS_AGENT")
  ) {
    strongAddressHitsWhileSuppressed.push(now);
  }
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
  let forceMuteByRoomOwnership = false;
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

  if (roomOwnsFloor && candidate !== "MUTE" && !inListenOnlyWindow) {
    candidate = "MUTE";
    forceMuteByRoomOwnership = true;
    reasons.push("DP10:room_owns_floor_force_mute");
  }

  const addressAgentHighConf =
    finalIntent === "ADDRESS_AGENT" &&
    finalConfidence + 1e-4 >= presenceMinConfidence &&
    !similarNameFalsePositive;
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
  presenceDpLogCounter += 1;
  const shouldDpSampleLog =
    candidate !== lastDpLogCandidate || presenceDpLogCounter % 14 === 0;
  if (shouldDpSampleLog) {
    lastDpLogCandidate = candidate;
    debugLog(
      "public/app.js:evaluatePresenceDecision",
      "dp_scores",
      {
        stableRoomMode,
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
  }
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
    stableRoomMode,
    nameInInput,
    silenceCommandHint,
    bypassLowConfidence,
    inputIdleMs,
    inListenOnlyWindow,
    preferWaitOverMute,
    roomOwnsFloor,
    forceMuteByRoomOwnership,
    unmuteThr: Number(presenceUnmuteEnterThreshold.toFixed(3)),
    muteThr: Number(presenceMuteEnterThreshold.toFixed(3)),
    similarNameFalsePositive,
    reasons
  };
}

function pushPresenceDecisionHistory(evidence, appliedKind) {
  presenceDecisionHistory.push({
    t: Date.now(),
    yielding: yieldingGuidanceActive,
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
      e.yielding &&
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
        `Presence Tune: intel unmute_ease (${unmuteNearMiss}/${slice.length} near-miss NONE, yielding) thr ${before.toFixed(3)}→${presenceUnmuteEnterThreshold.toFixed(3)}`,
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
    yieldingGuidanceActive &&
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

function arbiterEvaluate(proposedAction, result, evidence) {
  const now = Date.now();
  const finalIntent = String(evidence?.finalIntent || result?.intent || "NONE");
  const triggerSource = String(result?.triggerSource || "unknown");
  const directAddressSignal =
    result?.inputMentionsAgentLatest === true ||
    (finalIntent === "ADDRESS_AGENT" && Number(evidence?.finalConfidence || 0) + 1e-4 >= presenceMinConfidence);
  const signature = `${proposedAction}|${finalIntent}|${triggerSource}|${directAddressSignal ? "1" : "0"}`;

  if (signature === presenceArbiterState.lastSignature && now - presenceArbiterState.lastAt <= PRESENCE_ARBITER_DEDUPE_MS) {
    return { allow: false, blockedReason: "duplicate_signature", signature };
  }
  if (proposedAction === "UNMUTE_AGENT_OUTPUT" && !directAddressSignal) {
    return { allow: false, blockedReason: "direct_address_required", signature };
  }
  const opposite =
    (presenceArbiterState.lastAppliedAction === "MUTE_AGENT_OUTPUT" && proposedAction === "UNMUTE_AGENT_OUTPUT") ||
    (presenceArbiterState.lastAppliedAction === "UNMUTE_AGENT_OUTPUT" && proposedAction === "MUTE_AGENT_OUTPUT");
  if (opposite && now - presenceArbiterState.lastAppliedAt <= PRESENCE_ARBITER_FLIP_MS) {
    return { allow: false, blockedReason: "anti_flip_window", signature };
  }
  return { allow: true, blockedReason: null, signature };
}

function arbiterMarkApplied(action, signature) {
  const now = Date.now();
  presenceArbiterState.lastSignature = String(signature || "");
  presenceArbiterState.lastAt = now;
  presenceArbiterState.lastAppliedAction = String(action || "NONE");
  presenceArbiterState.lastAppliedAt = now;
}

function logNoControlAction(result, evidence) {
  const now = Date.now();
  const sig = `${String(result?.intent || "NONE")}|${String(evidence?.candidate || "NONE")}|${presenceControlState}`;
  if (sig === lastNoControlSignature && now - lastNoControlAt < 3000) return;
  lastNoControlSignature = sig;
  lastNoControlAt = now;
  logPresenceParallel(`Presence Action: no control change for intent=${result.intent}.`, "guard");
}

function refreshControlState() {
  if (presenceControlState === "COOLDOWN" && Date.now() >= presenceCooldownUntil) {
    presenceControlState = presenceCooldownNextState;
  }
}

function tryApplyControl(intent, reason, opts = {}) {
  if (intent === "UNMUTE_AGENT_OUTPUT") {
    if (!PRESENCE_AUTO_UNMUTE_ENABLED) return false;
    if (opts.allowUnmute !== true) return false;
  }
  refreshControlState();
  const now = Date.now();
  if (intent === "MUTE_AGENT_OUTPUT" && yieldingGuidanceActive) {
    debugLog(
      "public/app.js:tryApplyControl:idempotentStaySilent",
      "stay silent guidance already active",
      { reason, state: presenceControlState },
      "H31",
      "run1"
    );
    return true;
  }
  if (intent === lastControlIntent && now - lastControlAt < 1200) {
    // #region agent log
    debugLog(
      "public/app.js:tryApplyControl:dedupe",
      "duplicate control suppressed",
      { intent, reason, sincePreviousMs: now - lastControlAt, state: presenceControlState, yieldingGuidanceActive },
      "H23",
      "run6"
    );
    // #endregion
    return false;
  }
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
    // #region agent log
    debugLog(
      "public/app.js:tryApplyControl:staySilentInject",
      "stay silent injection",
      {
        reason,
        state: presenceControlState,
        yieldingGuidanceActive,
        activeSources: activeSources.size,
        playHeadDeltaMs:
          outputCtx && Number.isFinite(playHeadTime)
            ? Math.max(0, Math.round((playHeadTime - outputCtx.currentTime) * 1000))
            : null,
        outputIdleMs: lastOutputTranscriptAt ? Date.now() - lastOutputTranscriptAt : null
      },
      "H19",
      "run4"
    );
    // #endregion
    if (activeSources.size > 0) {
      pendingMuteGuidance = { reason };
      logPresenceParallel(
        "Presence Guard: stay-silent guidance deferred (agent still speaking).",
        "guard"
      );
      lastControlIntent = intent;
      lastControlAt = now;
      return true;
    }
    sendStaySilentInjection(reason);
    yieldingGuidanceActive = true;
    presenceMetrics.decisionsApplied += 1;
    startCooldown("ACTIVE");
    logPresenceParallel("Presence Action: stay silent guidance sent.", "action");
    lastControlIntent = intent;
    lastControlAt = now;
    return true;
  }
  if (intent === "UNMUTE_AGENT_OUTPUT") {
    const bypassRate = opts.bypassRespondRateLimit === true;
    if (
      !bypassRate &&
      lastRespondGuidanceAt > 0 &&
      now - lastRespondGuidanceAt < RESPOND_GUIDANCE_MIN_INTERVAL_MS
    ) {
      presenceMetrics.respondGuidanceRateLimited =
        (presenceMetrics.respondGuidanceRateLimited || 0) + 1;
      logPresenceParallel(
        `Presence Guard: respond guidance rate-limited (${Math.round(
          (now - lastRespondGuidanceAt) / 1000
        )}s since last, min ${Math.round(RESPOND_GUIDANCE_MIN_INTERVAL_MS / 1000)}s).`,
        "guard"
      );
      return false;
    }
    pendingMuteGuidance = null;
    sendUnmuteGuidanceInjection(reason);
    lastRespondGuidanceAt = now;
    yieldingGuidanceActive = false;
    presenceMetrics.decisionsApplied += 1;
    startCooldown("ACTIVE");
    logPresenceParallel("Presence Action: respond guidance sent.", "action");
    lastControlIntent = intent;
    lastControlAt = now;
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
    `Presence DP: mode=${evidence.stableRoomMode || "?"} candidate=${evidence.candidate} unmute=${evidence.unmuteScore} mute=${evidence.muteScore} thr(u/m)=${evidence.unmuteThr}/${evidence.muteThr} ema(u/m)=${emaU}/${emaM} reasons=${evidence.reasons.join(",")}`,
    "dp"
  );
}

function applyPresenceDecision(result) {
  refreshControlState();
  const evidence = evaluatePresenceDecision(result);
  const directAddressSignal =
    result.inputMentionsAgentLatest === true ||
    (String(evidence.finalIntent || "") === "ADDRESS_AGENT" &&
      Number(evidence.finalConfidence || 0) + 1e-4 >= presenceMinConfidence);
  if (evidence.finalConfidence < presenceLowConfidenceThreshold && !evidence.bypassLowConfidence) {
    presenceMetrics.lowConfidenceSkips += 1;
    presenceMetrics.blockedByLowConfidence += 1;
    logPresenceParallel(
      `Presence Guard: low confidence ${Math.round(evidence.finalConfidence * 100)}%.`,
      "guard"
    );
    logPresenceDpLine(evidence);
    updatePresenceSelfTuning(evidence, null);
    logNoControlAction(result, evidence);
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
  const hardRoomOwnershipMute =
    evidence.roomOwnsFloor === true &&
    !directAddressSignal &&
    !evidence.inListenOnlyWindow &&
    Number(evidence.finalConfidence || 0) >= 0.7;
  if (hardRoomOwnershipMute) {
    const arb = arbiterEvaluate("MUTE_AGENT_OUTPUT", result, evidence);
    if (!arb.allow) {
      logPresenceParallel(`Presence Guard: hard mute blocked (${arb.blockedReason}).`, "guard");
      updatePresenceSelfTuning(evidence, null);
      logNoControlAction(result, evidence);
      return;
    }
    if (activeSources.size > 0) {
      pendingMuteGuidance = {
        reason: "presence-hard-room-ownership",
        opts: {}
      };
      presenceMetrics.muteGuidanceDeferred = (presenceMetrics.muteGuidanceDeferred || 0) + 1;
      logPresenceParallel(
        "Presence Guard: hard mute deferred (room owns floor; agent still speaking).",
        "guard"
      );
      updatePresenceSelfTuning(evidence, null);
      return;
    }
    if (tryApplyControl("MUTE_AGENT_OUTPUT", "presence-hard-room-ownership")) {
      arbiterMarkApplied("MUTE_AGENT_OUTPUT", arb.signature);
      appliedKind = "MUTE";
      updatePresenceSelfTuning(evidence, appliedKind);
      return;
    }
  }
  if (evidence.candidate === "UNMUTE") {
    const arb = arbiterEvaluate("UNMUTE_AGENT_OUTPUT", result, evidence);
    if (!arb.allow) {
      logPresenceParallel(`Presence Guard: unmute blocked (${arb.blockedReason}).`, "guard");
      updatePresenceSelfTuning(evidence, null);
      return;
    }
    if (!directAddressSignal) {
      logPresenceParallel(
        "Presence Guard: unmute blocked (direct address required).",
        "guard"
      );
      updatePresenceSelfTuning(evidence, null);
      return;
    }
    const addressAgentHighConf =
      String(evidence.finalIntent || "") === "ADDRESS_AGENT" &&
      Number(evidence.finalConfidence || 0) + 1e-4 >= presenceMinConfidence &&
      !evidence.similarNameFalsePositive;
    // #region agent log
    debugLog(
      "public/app.js:applyPresenceDecision:unmuteCandidate",
      "unmute candidate evaluation",
      {
        triggerSource: result.triggerSource || "unknown",
        intent: result.intent,
        confidence: evidence.finalConfidence,
        candidate: evidence.candidate,
        addressAgentHighConf,
        minConfidence: presenceMinConfidence,
        state: presenceControlState,
        yieldingGuidanceActive,
        activeSources: activeSources.size
      },
      "H21",
      "run5"
    );
    // #endregion
    const shouldOfferRespondGuidance =
      yieldingGuidanceActive || presenceControlState === "COOLDOWN";
    const bypassRespondRateLimit =
      addressAgentHighConf ||
      result.inputMentionsAgentLatest === true ||
      (yieldingGuidanceActive &&
        evidence.roomAddresses &&
        String(evidence.finalIntent || "") === "ADDRESS_AGENT" &&
        Number(evidence.finalConfidence || 0) + 1e-4 >= presenceMinConfidence);
    const ttsBusyForDefer = activeSources.size > 0;
    if (shouldOfferRespondGuidance) {
      if (ttsBusyForDefer) {
        pendingRespondGuidance = {
          reason: "presence-dp-unmute",
          opts: {
            bypassCooldown: addressAgentHighConf,
            allowUnmute: presenceAllowsAutoUnmuteEvidence(evidence),
            bypassRespondRateLimit
          },
          evidence
        };
        presenceMetrics.respondGuidanceDeferred =
          (presenceMetrics.respondGuidanceDeferred || 0) + 1;
        logPresenceParallel(
          "Presence Guard: respond guidance deferred (TTS playing; flush when idle).",
          "guard"
        );
        updatePresenceSelfTuning(evidence, null);
        return;
      }
      if (
        tryApplyControl("UNMUTE_AGENT_OUTPUT", "presence-dp-unmute", {
          bypassCooldown: addressAgentHighConf,
          allowUnmute: presenceAllowsAutoUnmuteEvidence(evidence),
          bypassRespondRateLimit
        })
      ) {
        arbiterMarkApplied("UNMUTE_AGENT_OUTPUT", arb.signature);
        appliedKind = "UNMUTE";
        updatePresenceSelfTuning(evidence, appliedKind);
        return;
      }
    } else {
      logPresenceParallel("Presence Guard: candidate=UNMUTE but respond guidance not needed.", "guard");
      // #region agent log
      debugLog(
        "public/app.js:applyPresenceDecision:unmuteAlreadyActive",
        "unmute candidate blocked because already active",
        {
          triggerSource: result.triggerSource || "unknown",
          intent: result.intent,
          confidence: evidence.finalConfidence,
          candidate: evidence.candidate,
          state: presenceControlState,
          yieldingGuidanceActive
        },
        "H15",
        "run3"
      );
      // #endregion
    }
  }

  if (evidence.candidate === "MUTE") {
    const arb = arbiterEvaluate("MUTE_AGENT_OUTPUT", result, evidence);
    if (!arb.allow) {
      logPresenceParallel(`Presence Guard: mute blocked (${arb.blockedReason}).`, "guard");
      updatePresenceSelfTuning(evidence, null);
      return;
    }
    if (
      presencePreferWaitOverMuteEnabled &&
      evidence.preferWaitOverMute &&
      !evidence.forceMuteByRoomOwnership
    ) {
      // #region agent log
      debugLog(
        "public/app.js:applyPresenceDecision:preferWaitOverMute",
        "wait preferred over stay-silent injection",
        {
          triggerSource: result.triggerSource || "unknown",
          intent: result.intent,
          confidence: evidence.finalConfidence,
          candidate: evidence.candidate,
          roomIntent: evidence.roomIntent,
          agentIntent: evidence.agentIntent,
          state: presenceControlState,
          yieldingGuidanceActive
        },
        "H25",
        "run8"
      );
      // #endregion
      logPresenceParallel("Presence Action: wait/yield chosen (no stay-silent injection).", "guard");
      updatePresenceSelfTuning(evidence, null);
      return;
    }
    // #region agent log
    debugLog(
      "public/app.js:applyPresenceDecision:muteCandidate",
      "mute candidate evaluation",
      {
        triggerSource: result.triggerSource || "unknown",
        intent: result.intent,
        confidence: evidence.finalConfidence,
        inListenOnlyWindow: evidence.inListenOnlyWindow,
        state: presenceControlState,
        yieldingGuidanceActive,
        activeSources: activeSources.size,
        playHeadDeltaMs:
          outputCtx && Number.isFinite(playHeadTime)
            ? Math.max(0, Math.round((playHeadTime - outputCtx.currentTime) * 1000))
            : null,
        outputIdleMs: lastOutputTranscriptAt ? Date.now() - lastOutputTranscriptAt : null
      },
      "H17",
      "run4"
    );
    // #endregion
    if (!evidence.inListenOnlyWindow) {
      if (presenceControlState === "ACTIVE" || presenceControlState === "COOLDOWN") {
        const semanticAllowsMute =
          evidence.forceMuteByRoomOwnership || presenceSemanticAllowsAutoMute(evidence);
        if (!semanticAllowsMute) {
          logPresenceParallel(
            "Presence Guard: mute skipped (classifier did not commit sessiz kal).",
            "guard"
          );
        } else if (tryApplyControl("MUTE_AGENT_OUTPUT", "presence-dp-mute")) {
          arbiterMarkApplied("MUTE_AGENT_OUTPUT", arb.signature);
          appliedKind = "MUTE";
          updatePresenceSelfTuning(evidence, appliedKind);
          return;
        }
      } else {
        // #region agent log
        debugLog(
          "public/app.js:applyPresenceDecision:muteBlocked",
          "mute candidate blocked by state",
          {
            state: presenceControlState,
            yieldingGuidanceActive,
            activeSources: activeSources.size
          },
          "H18",
          "run4"
        );
        // #endregion
        logPresenceParallel("Presence Guard: candidate=MUTE blocked by control state.", "guard");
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
      yieldingGuidanceActive
    },
    "H4"
  );

  logNoControlAction(result, evidence);
}

function presenceTranscriptUpdateWorthLogging(prev, next, lastAt) {
  const now = Date.now();
  const n = String(next || "");
  const p = String(prev || "");
  if (!n) return false;
  if (lastAt === 0) return true;
  if (n === p) return false;
  if (!n.startsWith(p)) return true;
  if (n.length - p.length >= PRESENCE_TRANSCRIPT_LOG_MIN_CHARS_DELTA) return true;
  if (now - lastAt >= PRESENCE_TRANSCRIPT_LOG_MIN_INTERVAL_MS) return true;
  return false;
}

function trackPresenceInputTranscript(text, afterInterrupt) {
  if (!presenceShadowEnabled || !text) return;
  lastInputTranscriptAt = Date.now();
  pushTranscriptContext(recentInputTranscripts, text);
  presenceMetrics.totalInputTranscripts += 1;
  const now = Date.now();
  if (presenceTranscriptUpdateWorthLogging(lastPresenceInputLogText, text, lastPresenceInputLogAt)) {
    lastPresenceInputLogText = String(text);
    lastPresenceInputLogAt = now;
    logPresenceParallel(
      `Presence Input Transcript: "${text.slice(0, 120)}${text.length > 120 ? "..." : ""}"`,
      "transcript"
    );
  }
  if (afterInterrupt) {
    logPresenceParallel("Presence context: after barge-in / interrupt.", "meta");
  }

  const directNameHit = new RegExp(
    `\\b${String(agentName || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
    "i"
  ).test(String(text || ""));
  if (directNameHit && (yieldingGuidanceActive || presenceControlState === "COOLDOWN")) {
    // #region agent log
    debugLog(
      "public/app.js:trackPresenceInputTranscript:instantNameUnmute",
      "instant unmute on direct name hit",
      {
        inputSample: String(text || "").slice(0, 120),
        state: presenceControlState,
        yieldingGuidanceActive
      },
      "H29",
      "run12"
    );
    // #endregion
    if (PRESENCE_AUTO_UNMUTE_ENABLED && PRESENCE_INSTANT_NAME_RESPOND_ENABLED) {
      tryApplyControl("UNMUTE_AGENT_OUTPUT", "presence-instant-name-hit", {
        bypassCooldown: true,
        allowUnmute: true,
        bypassRespondRateLimit: true
      });
    }
  }

  if (yieldingGuidanceActive || presenceControlState === "COOLDOWN") {
    sendParallelContextNudgeFromInput(text);
  }

  if (!presenceFacilitationEnabled) return;
  void sendOrchestratorEvent({
    type: "input_transcript",
    latestInputTranscript: String(text || ""),
    afterInterrupt: Boolean(afterInterrupt)
  });
  scheduleInputClassification(text, afterInterrupt);
}

function trackPresenceOutputTranscript(text) {
  if (!presenceShadowEnabled || !text) return;
  lastOutputTranscriptAt = Date.now();
  pushTranscriptContext(recentOutputTranscripts, text);
  presenceMetrics.totalOutputTranscripts += 1;
  const now = Date.now();
  if (presenceTranscriptUpdateWorthLogging(lastPresenceOutputLogText, text, lastPresenceOutputLogAt)) {
    lastPresenceOutputLogText = String(text);
    lastPresenceOutputLogAt = now;
    logPresenceParallel(
      `Presence Output Transcript: "${text.slice(0, 120)}${text.length > 120 ? "..." : ""}"`,
      "transcript"
    );
  }
  if (!presenceFacilitationEnabled) return;
  void sendOrchestratorEvent({
    type: "output_transcript",
    latestOutputTranscript: String(text || "")
  });
  scheduleOutputClassification(text);
}

function dumpPresenceMetrics() {
  if (!presenceShadowEnabled) return;
  const lines = [
    "Presence Metrics Snapshot",
    `- sessionStartedAt: ${presenceMetrics.sessionStartedAt || "n/a"}`,
    `- yieldingGuidanceActive: ${yieldingGuidanceActive ? "yes" : "no"}`,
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
  if (window.Telemetry && typeof window.Telemetry.getSummaryLines === "function") {
    lines.push(...window.Telemetry.getSummaryLines());
  }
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
  const inputLine = `- input (latest): ${String(result.latestInputTranscript || "").slice(0, 160) || "(empty)"}`;
  const outputLine = `- output (latest): ${String(result.latestOutputTranscript || "").slice(0, 160) || "(empty)"}`;
  logPresenceParallel(
    [
      `Presence Shadow Decision${src}`,
      ...(modelLine ? [modelLine] : []),
      ...(roomLine ? [roomLine] : []),
      ...(agentLine ? [agentLine] : []),
      inputLine,
      outputLine,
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
  if (!outputBus) return;

  let binary;
  try {
    binary = atob(base64Data);
  } catch (_) {
    return;
  }
  if (!binary || binary.length < 2) return;

  let byteLen = binary.length;
  if (byteLen % 2 !== 0) {
    byteLen -= 1;
  }
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  const sampleCount = byteLen / 2;
  if (sampleCount < 1) return;

  const floatData = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < sampleCount; i += 1) {
    const s = view.getInt16(i * 2, true);
    floatData[i] = s / 0x8000;
  }

  const audioBuffer = outputCtx.createBuffer(1, sampleCount, 24000);
  if (audioBuffer.duration <= 1e-4) return;
  audioBuffer.copyToChannel(floatData, 0);

  if (window.Telemetry && !telemetryFirstAudioDone) {
    telemetryFirstAudioDone = true;
    window.Telemetry.record("first_audio_buffer_scheduled", {
      msSinceLastMicChunk: lastMicPerf > 0 ? Math.round(performance.now() - lastMicPerf) : null
    });
  }

  const source = outputCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(outputBus);
  source.onended = () => {
    activeSources.delete(source);
    flushPendingRespondGuidanceIfIdle();
    flushPendingMuteGuidanceIfIdle();
  };

  const now = outputCtx.currentTime;
  const dur = audioBuffer.duration;
  if (!Number.isFinite(dur) || dur <= 1e-4) return;
  if (!Number.isFinite(playHeadTime) || playHeadTime < now) {
    playHeadTime = now;
  }
  source.start(playHeadTime);
  activeSources.add(source);
  playHeadTime += dur;
  if (!Number.isFinite(playHeadTime)) {
    playHeadTime = now;
  }
}

function sendRealtimeAudioChunk(floatChunk, sampleRate) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !setupComplete) return;

  const downsampled = downsampleTo16k(floatChunk, sampleRate);
  const pcmBytes = floatTo16BitPCM(downsampled);

  lastInputAt = performance.now();
  lastMicPerf = performance.now();
  if (!waitingFirstAudio && performance.now() - lastFirstAudioArmAt >= FIRST_AUDIO_REARM_MIN_MS) {
    waitingFirstAudio = true;
    lastFirstAudioArmAt = performance.now();
  }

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
  captureNode = audioCtx.createScriptProcessor(MIC_SCRIPT_PROCESSOR_SAMPLES, 1, 1);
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
  if (playbackFadeFinishTimer != null) {
    clearTimeout(playbackFadeFinishTimer);
    playbackFadeFinishTimer = null;
  }
  pendingRespondGuidance = null;
  pendingMuteGuidance = null;
  lastNoControlSignature = "";
  lastNoControlAt = 0;
  lastFirstAudioArmAt = 0;
  presenceArbiterState.lastSignature = "";
  presenceArbiterState.lastAt = 0;
  presenceArbiterState.lastAppliedAction = "NONE";
  presenceArbiterState.lastAppliedAt = 0;
  if (outputCtx && outputBus) {
    hardStopPlaybackSources();
    const t = outputCtx.currentTime;
    outputBus.gain.cancelScheduledValues(t);
    outputBus.gain.setValueAtTime(1, t);
  }
  yieldingGuidanceActive = false;
  presenceRoomTickBuffer.length = 0;
  lastDpLogCandidate = "";
  presenceDpLogCounter = 0;
  lastClientBargeClearAt = 0;
  presenceOutputTranscriptDebugCounter = 0;
  lastPresenceInputLogText = "";
  lastPresenceInputLogAt = 0;
  lastPresenceOutputLogText = "";
  lastPresenceOutputLogAt = 0;
  lastOutputTriggerAt = 0;
  lastOutputTriggerText = "";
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

  if (window.Telemetry) {
    window.Telemetry.reset(CLIENT_SESSION_ID);
    window.Telemetry.record("connect_click", { model });
    telemetryFirstAudioDone = false;
    telemetryWsMsgCount = 0;
  }

  replaceWebSocketForConnect();
  orchestratorUnsupported = false;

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
    if (window.Telemetry) {
      window.Telemetry.record("ws_open");
    }
    setStatus("Connected. Sending setup...");
    if (!presenceShadowEnabled) {
      logPresenceParallel("Presence mode: live-only (shadow off).", "meta");
    } else if (!presenceFacilitationEnabled) {
      logPresenceParallel("Presence mode: decision-only (facilitation off).", "meta");
    } else {
      logPresenceParallel("Presence mode: decision+control.", "meta");
    }
    const generationConfig = {
      responseModalities: ["AUDIO"]
    };
    if (/gemini-3/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingLevel: "MINIMAL" };
    }

    const setupPayload = {
      setup: {
        model,
        systemInstruction: {
          parts: [
            {
              text:
                `You are ${agentName}, a polite participant in a multi-person room. ` +
                `Only respond when people address ${agentName} directly or clearly ask for your help. ` +
                "If conversation is between other participants, stay silent. " +
                "Runtime policy updates arrive as lines starting with [Presence whisper]: these are internal routing hints only. " +
                "Never repeat them, never quote them, and never speak them aloud — apply them silently and continue the conversation naturally. " +
                "When you do respond, keep answers short, warm, lightly witty, and emotionally uplifting. " +
                "Aim to brighten the home atmosphere of Cansu and Gokhan as a couple."
            }
          ]
        },
        generationConfig,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false,
            startOfSpeechSensitivity: "START_SENSITIVITY_LOW",
            endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
            prefixPaddingMs: LIVE_VAD_PREFIX_MS,
            silenceDurationMs: LIVE_VAD_SILENCE_MS
          }
        }
      }
    };
    log(`Sending setup for model: ${model}`);
    ws.send(JSON.stringify(setupPayload));
    if (window.Telemetry) {
      window.Telemetry.record("setup_payload_sent", { model });
    }
  };

  ws.onmessage = async (event) => {
    if (event.target !== ws) {
      return;
    }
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

    const rawStr = typeof raw === "string" ? raw : String(raw);
    telemetryWsMsgCount += 1;
    if (window.Telemetry) {
      window.Telemetry.bump("ws", rawStr.length);
      if (telemetryWsMsgCount === 1 || telemetryWsMsgCount % 35 === 0) {
        window.Telemetry.record("ws_message_sample", {
          n: telemetryWsMsgCount,
          approxChars: rawStr.length
        });
      }
    }

    if (msg.error) {
      setStatus("Server error");
      log(`Server error: ${JSON.stringify(msg.error)}`);
      return;
    }

    if (msg.setupComplete !== undefined) {
      setupComplete = true;
      if (window.Telemetry) {
        window.Telemetry.record("setup_complete");
      }
      setStatus("Setup complete. Ready.");
      log("Setup complete.");
      void startOrchestratorMeeting();
      if (presenceShadowEnabled) {
        if (!presenceFacilitationEnabled) {
          logPresenceParallel("Presence ready: decision-only (no auto control).", "meta");
        } else {
          logPresenceParallel("Presence ready: decision+control active.", "meta");
        }
        logPresenceParallel("Use 'Dump Presence Metrics' anytime.", "meta");
        logPresenceParallel(
          `Session review (LLM): every ${Math.round(PRESENCE_SESSION_REVIEW_MS / 60000)} min while connected, after ≥${PRESENCE_SESSION_REVIEW_MIN_CLASSIFICATIONS} classifier calls (in-session only until session persistence lands).`,
          "meta"
        );
        startPresenceSessionReviewTimer();
      } else {
        logPresenceParallel("Presence shadow off — Gemini Live only (investor: Live only).", "meta");
      }
      setButtons();
      return;
    }

    const serverInterrupted =
      msg.serverContent?.interrupted === true ||
      msg.serverContent?.interrupted === "true";

    if (serverInterrupted) {
      presenceMetrics.totalInterruptedEvents += 1;
      clearPlaybackQueue();
      currentAssistantOutputTranscript = "";
      log("Interrupted: cleared output queue.");
      pendingInterruptForPresence = true;
    }

    const inputTranscript = msg.serverContent?.inputTranscription?.text;
    if (inputTranscript) {
      const trimmedIn = String(inputTranscript).trim();
      const wordish =
        trimmedIn.split(/\s+/).filter(Boolean).length >= 2 || /[^\w\s]/.test(trimmedIn);
      let clientBargeInClear = false;
      const nowMs = Date.now();
      if (
        trimmedIn.length >= CLIENT_BARGE_IN_MIN_CHARS &&
        wordish &&
        activeSources.size > 0 &&
        !serverInterrupted &&
        nowMs - lastClientBargeClearAt >= CLIENT_BARGE_IN_COOLDOWN_MS
      ) {
        clientBargeInClear = true;
        lastClientBargeClearAt = nowMs;
        presenceMetrics.totalInterruptedEvents += 1;
        clearPlaybackQueue();
        currentAssistantOutputTranscript = "";
        log(
          "Barge-in (client): cleared agent audio — speech while playback (late/missing server interrupt)."
        );
      }
      const afterInterrupt = pendingInterruptForPresence || clientBargeInClear;
      pendingInterruptForPresence = false;
      if (afterInterrupt) {
        currentAssistantOutputTranscript = "";
      }
      trackPresenceInputTranscript(inputTranscript, afterInterrupt);
    }
    const outputTranscript = msg.serverContent?.outputTranscription?.text;
    if (outputTranscript) {
      const chunk = String(outputTranscript || "");
      if (!currentAssistantOutputTranscript) {
        currentAssistantOutputTranscript = chunk;
      } else if (chunk.startsWith(currentAssistantOutputTranscript)) {
        currentAssistantOutputTranscript = chunk;
      } else if (!currentAssistantOutputTranscript.endsWith(chunk)) {
        const needsSpace =
          !/\s$/.test(currentAssistantOutputTranscript) && !/^[,.;:!?)]/.test(chunk);
        currentAssistantOutputTranscript += `${needsSpace ? " " : ""}${chunk}`;
      }
      presenceOutputTranscriptDebugCounter += 1;
      if (chunk.length >= 72 || presenceOutputTranscriptDebugCounter % 22 === 0) {
        // #region agent log
        debugLog(
          "public/app.js:onmessage:outputTranscriptAggregate",
          "output transcript accumulated",
          {
            chunkLen: chunk.length,
            fullLen: currentAssistantOutputTranscript.length,
            fullSample: currentAssistantOutputTranscript.slice(0, 160)
          },
          "H28",
          "run11"
        );
        // #endregion
      }
      trackPresenceOutputTranscript(currentAssistantOutputTranscript);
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
    if (window.Telemetry) {
      window.Telemetry.record("ws_close", { code: e.code, reason: String(e.reason || "") });
      window.Telemetry.flush();
    }
    connected = false;
    setupComplete = false;
    cleanupPresenceOnDisconnect();
    stopMic();
    const why = describeWebSocketClose(e.code, e.reason);
    setStatus(`Disconnected (${e.code})`);
    log(
      `Disconnected. code=${e.code} reason=${e.reason || "n/a"} — ${why}`
    );
    void endOrchestratorMeeting();
    setButtons();
  };
}

function disconnect() {
  if (window.Telemetry) {
    window.Telemetry.record("disconnect_click");
    window.Telemetry.flush();
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.close();
  }
  void endOrchestratorMeeting();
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
if (researchRunBtn && researchQueryInput) {
  researchRunBtn.addEventListener("click", () => runResearchFromUi());
  researchQueryInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      runResearchFromUi();
    }
  });
}
if (researchSendLiveBtn) {
  researchSendLiveBtn.addEventListener("click", () => sendResearchSummaryToLive());
}
startMicBtn.addEventListener("click", startMic);
stopMicBtn.addEventListener("click", stopMic);

setButtons();
if (presencePreferWaitToggle) {
  try {
    const raw = localStorage.getItem(PRESENCE_PREFER_WAIT_KEY);
    if (raw === "1") presencePreferWaitOverMuteEnabled = true;
  } catch (_) {
    /* ignore */
  }
  presencePreferWaitToggle.checked = presencePreferWaitOverMuteEnabled;
  presencePreferWaitToggle.addEventListener("change", () => {
    presencePreferWaitOverMuteEnabled = Boolean(presencePreferWaitToggle.checked);
    try {
      localStorage.setItem(PRESENCE_PREFER_WAIT_KEY, presencePreferWaitOverMuteEnabled ? "1" : "0");
    } catch (_) {
      /* ignore */
    }
    logPresenceParallel(
      `Presence policy: prefer wait/yield over hard mute = ${presencePreferWaitOverMuteEnabled ? "ON" : "OFF"}.`,
      "meta"
    );
  });
}
if (presenceFacilitationToggle) {
  try {
    const raw = localStorage.getItem(PRESENCE_FACILITATION_KEY);
    if (raw === "0") presenceFacilitationEnabled = false;
  } catch (_) {
    /* ignore */
  }
  presenceFacilitationToggle.checked = presenceFacilitationEnabled;
  presenceFacilitationToggle.addEventListener("change", () => {
    presenceFacilitationEnabled = Boolean(presenceFacilitationToggle.checked);
    try {
      localStorage.setItem(PRESENCE_FACILITATION_KEY, presenceFacilitationEnabled ? "1" : "0");
    } catch (_) {
      /* ignore */
    }
    if (!presenceFacilitationEnabled) {
      clearPresenceShadowPipelines();
      logPresenceParallel("Presence facilitation loop: OFF (manual testing mode).", "meta");
    } else {
      logPresenceParallel("Presence facilitation loop: ON.", "meta");
    }
  });
}
function syncInvestorLiveOnlyDomClass() {
  if (!isInvestorLabPage) return;
  const on =
    Boolean(investorLiveOnlyToggleEl?.checked) || (!investorLiveOnlyToggleEl && readStoredInvestorLiveOnly());
  document.documentElement.classList.toggle("lab-live-only", on);
}

if (investorLiveOnlyToggleEl && isInvestorLabPage) {
  investorLiveOnlyToggleEl.checked = readStoredInvestorLiveOnly();
  presenceShadowEnabled = !investorLiveOnlyToggleEl.checked;
  syncInvestorLiveOnlyDomClass();
  investorLiveOnlyToggleEl.addEventListener("change", () => {
    const liveOnly = Boolean(investorLiveOnlyToggleEl.checked);
    try {
      sessionStorage.setItem(INVESTOR_LIVE_ONLY_KEY, liveOnly ? "1" : "0");
    } catch (_) {
      /* ignore */
    }
    presenceShadowEnabled = !liveOnly;
    syncInvestorLiveOnlyDomClass();
    clearPresenceShadowPipelines();
    if (presenceShadowEnabled) {
      logPresenceParallel("Investor: presence shadow ON (classifier + policy).", "meta");
      if (connected && setupComplete && window.location.protocol !== "file:") {
        startPresenceSessionReviewTimer();
      }
    } else {
      logPresenceParallel("Investor: presence shadow OFF — Gemini Live only.", "meta");
    }
    setButtons();
  });
} else if (isInvestorLabPage) {
  syncInvestorLiveOnlyDomClass();
}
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
if (dailyCheckinSendBtn) {
  dailyCheckinSendBtn.addEventListener("click", () => {
    void submitDailyCheckin();
  });
}
refreshPresenceApiHealth();
hydrateApiKeyFromServer();
if (window.Telemetry && typeof window.Telemetry.configure === "function") {
  window.Telemetry.configure({
    post: (path, init) => fetchPageOrigin(path, init).catch(() => {})
  });
}
window.addEventListener("beforeunload", () => {
  try {
    if (window.Telemetry) window.Telemetry.flush();
  } catch (_) {
    /* ignore */
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && window.location.protocol !== "file:") {
    refreshPresenceApiHealth();
  }
});
