require("dotenv").config();
const express = require("express");
const fs = require("fs");
const net = require("net");
const path = require("path");
const {
  classifyPresenceWithGemini,
  adjustPresenceWithGemini,
  reviewPresenceSessionWithGemini
} = require("./presence-server.js");

const app = express();
const preferredPort = Number(process.env.PORT) || 3000;

/** Lets the UI on :3000 talk to this API on :3001 when another process owns 3000. */
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  next();
});
const DEBUG_SESSION_NDJSON = path.join(__dirname, "debug-e7a4b8.log");

function appendDebugSessionLog(payload) {
  try {
    fs.appendFileSync(DEBUG_SESSION_NDJSON, `${JSON.stringify(payload)}\n`, "utf8");
  } catch (_) {
    /* ignore */
  }
}

function debugLog(location, message, data, hypothesisId, runId = "run2") {
  // #region agent log
  appendDebugSessionLog({
    sessionId: "e7a4b8",
    runId,
    hypothesisId,
    location,
    message,
    data,
    timestamp: Date.now()
  });
  // #endregion
}

app.use(express.json({ limit: "64kb" }));

/** Client-side debug NDJSON (same file as session log when ingest is unavailable). */
app.post("/api/debug-log", (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  appendDebugSessionLog({ ...body, receivedAt: Date.now() });
  res.status(204).end();
});

/** Quick check that this process is the expected app (not an old server without /api/presence/adjust). */
app.get("/api/presence/health", (_req, res) => {
  res.json({
    ok: true,
    service: "GeminiLiveAPI",
    routes: [
      "GET /api/presence/health",
      "POST /api/presence/classify",
      "POST /api/presence/adjust",
      "POST /api/presence/review"
    ],
    hasApiKey: Boolean(process.env.GEMINI_API_KEY)
  });
});

/**
 * Ideal path: PresenceClassifier runs on server with GEMINI_API_KEY (not exposed for presence).
 * Parallel to Live WebSocket — client POSTs after each transcript.
 */
app.post("/api/presence/classify", async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: "GEMINI_API_KEY is not set. Add it to .env and restart the server."
    });
  }

  const {
    latestInputTranscript,
    latestOutputTranscript,
    recentInputTranscripts,
    recentOutputTranscripts,
    silentMode,
    afterInterrupt
  } = req.body || {};
  const hasInput = typeof latestInputTranscript === "string" && latestInputTranscript.trim().length > 0;
  const hasOutput = typeof latestOutputTranscript === "string" && latestOutputTranscript.trim().length > 0;
  debugLog(
    "server.js:/api/presence/classify:request",
    "presence endpoint request",
    {
      hasInput,
      hasOutput,
      latestInputLen: String(latestInputTranscript || "").length,
      latestOutputLen: String(latestOutputTranscript || "").length,
      hasAlexInInput: String(latestInputTranscript || "").toLowerCase().includes("alex"),
      hasAlexInOutput: String(latestOutputTranscript || "").toLowerCase().includes("alex")
    },
    "H5"
  );
  if (!hasInput && !hasOutput) {
    return res.status(400).json({
      ok: false,
      error: "Provide latestInputTranscript and/or latestOutputTranscript as non-empty strings"
    });
  }

  try {
    const result = await classifyPresenceWithGemini({
      apiKey,
      latestInputTranscript: hasInput ? latestInputTranscript : "",
      latestOutputTranscript: hasOutput ? latestOutputTranscript : "",
      recentInputTranscripts: Array.isArray(recentInputTranscripts) ? recentInputTranscripts : [],
      recentOutputTranscripts: Array.isArray(recentOutputTranscripts) ? recentOutputTranscripts : [],
      silentMode: Boolean(silentMode),
      afterInterrupt: Boolean(afterInterrupt)
    });
    return res.json({ ...result, ok: true });
  } catch (err) {
    const message = err && err.name === "AbortError" ? "timeout" : String(err.message || err);
    return res.status(200).json({
      ok: false,
      error: message,
      intent: "NONE",
      confidence: 0,
      needsConfirmation: true,
      reason: message,
      roomIntent: "ROOM_AMBIGUOUS",
      agentIntent: "AGENT_UNCLEAR",
      roomConfidence: 0,
      agentConfidence: 0,
      parsedFrom: "error",
      latencyMs: 0
    });
  }
});

/**
 * Natural-language tuning for presence DP thresholds (Gemini). Runs in parallel with Live; client applies JSON adjustments.
 */
app.post("/api/presence/adjust", async (req, res) => {
  // #region agent log
  debugLog(
    "server.js:/api/presence/adjust:entry",
    "adjust endpoint request",
    {
      host: req.headers.host,
      origin: req.headers.origin || null,
      referrer: req.headers.referer || null,
      hasMessage: typeof req.body?.message === "string" && req.body.message.trim().length > 0,
      hasSnapshot: Boolean(req.body?.snapshot),
      historyLen: Array.isArray(req.body?.history) ? req.body.history.length : 0
    },
    "H9",
    "run-tuning"
  );
  // #endregion
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: "GEMINI_API_KEY is not set. Add it to .env and restart the server."
    });
  }

  const { message, history, snapshot } = req.body || {};
  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ ok: false, error: "Provide non-empty message string" });
  }

  try {
    const result = await adjustPresenceWithGemini({
      apiKey,
      userMessage: message.trim(),
      history: Array.isArray(history) ? history : [],
      snapshot: snapshot && typeof snapshot === "object" ? snapshot : {}
    });
    // #region agent log
    debugLog(
      "server.js:/api/presence/adjust:success",
      "adjust endpoint success",
      {
        modelUsed: result.modelUsed,
        parsedFrom: result.parsedFrom,
        hasAdjustments: Boolean(result.adjustments && Object.keys(result.adjustments).length),
        latencyMs: result.latencyMs
      },
      "H10",
      "run-tuning"
    );
    // #endregion
    // `ok` must be last so a stray `ok` on `result` cannot override success.
    return res.json({ ...result, ok: true });
  } catch (err) {
    const msg = err && err.name === "AbortError" ? "timeout" : String(err.message || err);
    // #region agent log
    debugLog(
      "server.js:/api/presence/adjust:error",
      "adjust endpoint error",
      { message: msg },
      "H10",
      "run-tuning"
    );
    // #endregion
    return res.status(200).json({
      ok: false,
      error: msg,
      reply: `Tuning failed: ${msg}`,
      adjustments: {},
      latencyMs: 0
    });
  }
});

/**
 * In-session LLM review of presence digest (evolving policy C). Optional sessionId for future persistence (B).
 */
app.post("/api/presence/review", async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      error: "GEMINI_API_KEY is not set. Add it to .env and restart the server."
    });
  }

  const { digest, snapshot, sessionId } = req.body || {};
  if (typeof digest !== "string" || !digest.trim()) {
    return res.status(400).json({ ok: false, error: "Provide non-empty digest string" });
  }

  try {
    const result = await reviewPresenceSessionWithGemini({
      apiKey,
      digest: digest.trim(),
      snapshot: snapshot && typeof snapshot === "object" ? snapshot : {},
      sessionId: sessionId != null ? String(sessionId) : undefined
    });
    return res.json({ ...result, ok: true });
  } catch (err) {
    const msg = err && err.name === "AbortError" ? "timeout" : String(err.message || err);
    return res.status(200).json({
      ok: false,
      error: msg,
      reply: `Session review failed: ${msg}`,
      adjustments: {},
      latencyMs: 0
    });
  }
});

app.use(express.static(path.join(__dirname, "public")));

/**
 * Pick a free port starting at `start` (default 3000). If that port is taken by another app,
 * tries start+1 … so `node server.js` still serves this codebase with presence routes.
 */
function findFreePort(start, maxAttempts = 35) {
  return new Promise((resolve, reject) => {
    function attempt(p, left) {
      const t = net.createServer();
      t.once("error", (err) => {
        if (err.code === "EADDRINUSE" && left > 0) {
          attempt(p + 1, left - 1);
        } else {
          reject(err);
        }
      });
      t.once("listening", () => {
        t.close(() => resolve(p));
      });
      t.listen(p);
    }
    attempt(start, maxAttempts);
  });
}

(async () => {
  try {
    const port = await findFreePort(preferredPort);
    if (port !== preferredPort) {
      console.warn(
        `[server] Preferred port ${preferredPort} is in use — bound to ${port} instead. Other apps may also occupy ${preferredPort + 1}, ${preferredPort + 2}, …`
      );
      console.warn(
        `[server] To use a fixed port, set PORT=3040 (or any free port) in .env and restart.`
      );
    }
    app.listen(port, () => {
      const origin = `http://localhost:${port}`;
      console.log("");
      console.log("  >>> Open THIS app and set Presence API origin to:");
      console.log(`      ${origin}`);
      console.log("      (If 3000/3001 show other apps, this URL is still this server.)");
      console.log("");
      console.log(`Local app running at ${origin}`);
      console.log(`Presence API: POST /api/presence/classify (uses GEMINI_API_KEY from .env)`);
      console.log(`Presence tuning: POST /api/presence/adjust (natural-language threshold updates)`);
      console.log(`Session review: POST /api/presence/review (periodic in-session LLM digest → bounded thresholds)`);
      console.log(`Health: GET /api/presence/health (verify this server has presence routes)`);
    });
  } catch (e) {
    console.error("[server] Could not bind a port:", e.message || e);
    process.exit(1);
  }
})();
