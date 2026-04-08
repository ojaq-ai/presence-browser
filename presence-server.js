/**
 * Server-side PresenceClassifier (ideal path): same prompt, env API key, parallel to Live.
 */

const PRESENCE_MODEL = process.env.PRESENCE_MODEL || "gemini-2.5-flash";
/** Used when primary returns 503/429 (capacity) after retries. Avoid deprecated ids (e.g. gemini-2.0-flash for new keys). */
const PRESENCE_MODEL_FALLBACK =
  process.env.PRESENCE_MODEL_FALLBACK || "gemini-2.5-flash-lite";
const PRESENCE_TIMEOUT_MS = Number(process.env.PRESENCE_TIMEOUT_MS) || 4000;
const PRESENCE_ADJUST_MODEL = process.env.PRESENCE_ADJUST_MODEL || "gemini-2.5-flash";
const PRESENCE_ADJUST_MODEL_FALLBACK =
  process.env.PRESENCE_ADJUST_MODEL_FALLBACK || "gemini-2.5-flash-lite";
const PRESENCE_ADJUST_TIMEOUT_MS = Number(process.env.PRESENCE_ADJUST_TIMEOUT_MS) || 12000;
const PRESENCE_RETRY_MAX = Math.min(5, Math.max(1, Number(process.env.PRESENCE_RETRY_MAX) || 3));
const AGENT_NAME = process.env.AGENT_NAME || "Alex";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Gemini 2.x may return multiple text parts (e.g. reasoning + JSON). JSON is often in the last part.
 */
function extractPresenceParseResult(apiResponse) {
  const candidate = apiResponse?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const textParts = [];
  for (const part of parts) {
    if (typeof part.text === "string" && part.text.trim()) {
      textParts.push(part.text.trim());
    }
  }
  if (textParts.length === 0) {
    return { rawText: "", parsed: null };
  }
  for (let i = textParts.length - 1; i >= 0; i -= 1) {
    const parsed = parsePresenceJson(textParts[i]);
    if (parsed && typeof parsed === "object") {
      return { rawText: textParts[i], parsed };
    }
  }
  const joined = textParts.join("\n");
  return { rawText: joined, parsed: parsePresenceJson(joined) };
}

function parsePresenceJson(rawText) {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const maybeJson = cleaned.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(maybeJson);
      } catch {
        return null;
      }
    }
    return null;
  }
}

const ROOM_INTENTS = new Set([
  "ROOM_ADDRESSES_AGENT",
  "ROOM_SIDE_CONVERSATION",
  "ROOM_AMBIGUOUS",
  "ROOM_BACKCHANNEL"
]);

const AGENT_INTENTS = new Set([
  "AGENT_ENGAGING_USER",
  "AGENT_YIELDING",
  "AGENT_SILENT_OR_EMPTY",
  "AGENT_UNCLEAR"
]);

function normalizePresenceResult(parsed, rawText) {
  if (parsed && typeof parsed === "object") {
    const allowedIntents = new Set([
      "MUTE_AGENT_OUTPUT",
      "UNMUTE_AGENT_OUTPUT",
      "ADDRESS_AGENT",
      "NOT_FOR_AGENT",
      "BACKCHANNEL",
      "NONE"
    ]);
    const intent = allowedIntents.has(parsed.intent) ? parsed.intent : "NONE";
    const confidenceNum = Number(parsed.confidence);
    const confidence = Number.isFinite(confidenceNum) ? Math.max(0, Math.min(1, confidenceNum)) : 0;
    const needsConfirmation = Boolean(parsed.needsConfirmation);
    const reason = typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : "n/a";
    const roomIntent = ROOM_INTENTS.has(parsed.roomIntent) ? parsed.roomIntent : "ROOM_AMBIGUOUS";
    const agentIntent = AGENT_INTENTS.has(parsed.agentIntent) ? parsed.agentIntent : "AGENT_UNCLEAR";
    const rc = Number(parsed.roomConfidence);
    const ac = Number(parsed.agentConfidence);
    const roomConfidence = Number.isFinite(rc) ? Math.max(0, Math.min(1, rc)) : 0;
    const agentConfidence = Number.isFinite(ac) ? Math.max(0, Math.min(1, ac)) : 0;
    return {
      intent,
      confidence,
      needsConfirmation,
      reason,
      roomIntent,
      agentIntent,
      roomConfidence,
      agentConfidence,
      parsedFrom: "json"
    };
  }

  const lower = String(rawText || "").toLowerCase();
  if (lower.includes("mute_agent_output")) {
    return {
      intent: "MUTE_AGENT_OUTPUT",
      confidence: 0.51,
      needsConfirmation: true,
      reason: "fallback-text",
      roomIntent: "ROOM_AMBIGUOUS",
      agentIntent: "AGENT_UNCLEAR",
      roomConfidence: 0,
      agentConfidence: 0,
      parsedFrom: "fallback"
    };
  }
  if (lower.includes("unmute_agent_output")) {
    return {
      intent: "UNMUTE_AGENT_OUTPUT",
      confidence: 0.51,
      needsConfirmation: true,
      reason: "fallback-text",
      roomIntent: "ROOM_AMBIGUOUS",
      agentIntent: "AGENT_UNCLEAR",
      roomConfidence: 0,
      agentConfidence: 0,
      parsedFrom: "fallback"
    };
  }
  if (lower.includes("address_agent")) {
    return {
      intent: "ADDRESS_AGENT",
      confidence: 0.51,
      needsConfirmation: true,
      reason: "fallback-text",
      roomIntent: "ROOM_AMBIGUOUS",
      agentIntent: "AGENT_UNCLEAR",
      roomConfidence: 0,
      agentConfidence: 0,
      parsedFrom: "fallback"
    };
  }
  if (lower.includes("not_for_agent")) {
    return {
      intent: "NOT_FOR_AGENT",
      confidence: 0.51,
      needsConfirmation: true,
      reason: "fallback-text",
      roomIntent: "ROOM_AMBIGUOUS",
      agentIntent: "AGENT_UNCLEAR",
      roomConfidence: 0,
      agentConfidence: 0,
      parsedFrom: "fallback"
    };
  }
  if (lower.includes("backchannel")) {
    return {
      intent: "BACKCHANNEL",
      confidence: 0.51,
      needsConfirmation: true,
      reason: "fallback-text",
      roomIntent: "ROOM_AMBIGUOUS",
      agentIntent: "AGENT_UNCLEAR",
      roomConfidence: 0,
      agentConfidence: 0,
      parsedFrom: "fallback"
    };
  }
  return {
    intent: "NONE",
    confidence: 0,
    needsConfirmation: true,
    reason: "parse-failed",
    roomIntent: "ROOM_AMBIGUOUS",
    agentIntent: "AGENT_UNCLEAR",
    roomConfidence: 0,
    agentConfidence: 0,
    parsedFrom: "fallback"
  };
}

async function postGenerateContent(apiKey, modelName, payload, timeoutMs) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Retries on 503/429 (and transient 500) with backoff, then optional fallback model.
 */
async function postGenerateContentWithRetries(apiKey, modelName, payload, timeoutMs) {
  let lastErr = "";
  for (let attempt = 0; attempt < PRESENCE_RETRY_MAX; attempt += 1) {
    const { ok, status, text } = await postGenerateContent(apiKey, modelName, payload, timeoutMs);
    if (ok) {
      try {
        return JSON.parse(text);
      } catch {
        lastErr = `invalid JSON body: ${text.slice(0, 200)}`;
        break;
      }
    }
    lastErr = `HTTP ${status} ${text.slice(0, 280)}`;
    const retryable = status === 503 || status === 429 || status === 500;
    if (!retryable || attempt === PRESENCE_RETRY_MAX - 1) {
      break;
    }
    const backoffMs = 400 * Math.pow(2, attempt);
    await sleep(backoffMs);
  }
  throw new Error(lastErr);
}

async function classifyPresenceWithGemini({
  apiKey,
  latestInputTranscript,
  latestOutputTranscript,
  recentInputTranscripts,
  recentOutputTranscripts,
  silentMode,
  afterInterrupt
}) {
  const payload = {
    systemInstruction: {
      parts: [
        {
          text:
            `You are PresenceClassifier for a real-time room assistant named ${AGENT_NAME}. ` +
            "You MUST classify two separate signals, then output ONE final control intent that reconciles them.\n\n" +
            "1) roomIntent (from participant speech — latestInputTranscript + recentInputTranscripts): " +
            "ROOM_ADDRESSES_AGENT = participants clearly speak to or summon " +
            AGENT_NAME +
            " (case-insensitive), ask the assistant a question, or seek its help — including phrases like '" +
            AGENT_NAME +
            ", what do you think?'; " +
            "ROOM_SIDE_CONVERSATION = speech is only among humans about a topic, with NO direct address or question to " +
            AGENT_NAME +
            " in the latest or recent lines. " +
            "CRITICAL: If latestInputTranscript or recentInputTranscripts contains a direct address to " +
            AGENT_NAME +
            ", roomIntent MUST be ROOM_ADDRESSES_AGENT, never ROOM_SIDE_CONVERSATION, even if the sentence also mentions other people or meta-commentary. " +
            "If the participant tells the assistant to be quiet (e.g. Turkish: 'sessiz kal', 'sus', 'konuşma'; English: 'be quiet', 'stop talking'), " +
            "that is always directed at the assistant — use roomIntent ROOM_ADDRESSES_AGENT or at least ROOM_AMBIGUOUS, not ROOM_SIDE_CONVERSATION, and final intent MUTE_AGENT_OUTPUT when appropriate. " +
            "ROOM_BACKCHANNEL = short acknowledgements (mm-hmm, ok) not directed at the assistant; " +
            "ROOM_AMBIGUOUS = unclear.\n\n" +
            "2) agentIntent (from Live API agent output — latestOutputTranscript + recentOutputTranscripts): " +
            "what the assistant chose to say and whether it is trying to hold the floor. " +
            "AGENT_ENGAGING_USER = asks a question, explains at length, invites a reply, or continues as primary speaker; " +
            "AGENT_YIELDING = brief ack (e.g. 'I am here', sorry for interrupt), minimal, or backing off; " +
            "AGENT_SILENT_OR_EMPTY = no substantive agent text in the given output lines; " +
            "AGENT_UNCLEAR = cannot tell.\n\n" +
            "3) Final field intent + confidence: merge roomIntent and agentIntent. " +
            "If roomIntent is ROOM_ADDRESSES_AGENT, prefer ADDRESS_AGENT or UNMUTE_AGENT_OUTPUT over NOT_FOR_AGENT " +
            "(the user is opening a turn to the assistant). " +
            "Examples: ROOM_SIDE_CONVERSATION + high confidence should push NOT_FOR_AGENT or MUTE_AGENT_OUTPUT, not ADDRESS_AGENT, " +
            "only when the participant text truly does not address " +
            AGENT_NAME +
            ". " +
            "CRITICAL: If roomIntent is ROOM_SIDE_CONVERSATION, ROOM_BACKCHANNEL, or ROOM_AMBIGUOUS and agentIntent is AGENT_YIELDING or AGENT_SILENT_OR_EMPTY, " +
            "the assistant should stay out of the conversation — prefer NOT_FOR_AGENT or MUTE_AGENT_OUTPUT. " +
            "Do NOT emit UNMUTE_AGENT_OUTPUT just because the agent said a short phrase (brief ack / yielding) while humans are talking among themselves; that output should be treated as unwelcome unless the room clearly addressed " +
            AGENT_NAME +
            ". " +
            "ROOM_ADDRESSES_AGENT + AGENT_YIELDING may still be ADDRESS_AGENT or UNMUTE_AGENT_OUTPUT (user opened a turn). " +
            "Do not set ADDRESS_AGENT from agent output text alone; room must address " +
            AGENT_NAME +
            " or clearly seek the assistant.\n\n" +
            "Return JSON only. intent must be one of: MUTE_AGENT_OUTPUT, UNMUTE_AGENT_OUTPUT, ADDRESS_AGENT, NOT_FOR_AGENT, BACKCHANNEL, NONE. " +
            "Be language-agnostic. Prefer NONE when uncertain. No prose outside JSON."
        }
      ]
    },
    contents: [
      {
        role: "user",
        parts: [
          {
            text:
              `agentName=${AGENT_NAME}\n` +
              `silentMode=${silentMode}\n` +
              `afterInterrupt=${Boolean(afterInterrupt)}\n` +
              "Note: latestOutputTranscript and recentOutputTranscripts are Live API agent output (what the assistant chose to say). " +
              "latestInputTranscript and recentInputTranscripts are room/participant speech.\n" +
              `latestInputTranscript=${latestInputTranscript || ""}\n` +
              `latestOutputTranscript=${latestOutputTranscript || ""}\n` +
              `recentInputTranscripts=${JSON.stringify(recentInputTranscripts || [])}\n` +
              `recentOutputTranscripts=${JSON.stringify(recentOutputTranscripts || [])}\n` +
              "Return exactly one JSON object with keys: roomIntent, agentIntent, roomConfidence, agentConfidence, " +
              'intent, confidence, needsConfirmation, reason — and nothing else.'
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      topP: 0.8,
      maxOutputTokens: 220,
      thinkingConfig: {
        thinkingBudget: 0
      },
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          roomIntent: {
            type: "STRING",
            enum: [
              "ROOM_ADDRESSES_AGENT",
              "ROOM_SIDE_CONVERSATION",
              "ROOM_AMBIGUOUS",
              "ROOM_BACKCHANNEL"
            ]
          },
          agentIntent: {
            type: "STRING",
            enum: [
              "AGENT_ENGAGING_USER",
              "AGENT_YIELDING",
              "AGENT_SILENT_OR_EMPTY",
              "AGENT_UNCLEAR"
            ]
          },
          roomConfidence: { type: "NUMBER" },
          agentConfidence: { type: "NUMBER" },
          intent: {
            type: "STRING",
            enum: [
              "MUTE_AGENT_OUTPUT",
              "UNMUTE_AGENT_OUTPUT",
              "ADDRESS_AGENT",
              "NOT_FOR_AGENT",
              "BACKCHANNEL",
              "NONE"
            ]
          },
          confidence: {
            type: "NUMBER"
          },
          needsConfirmation: {
            type: "BOOLEAN"
          },
          reason: {
            type: "STRING"
          }
        },
        required: [
          "roomIntent",
          "agentIntent",
          "roomConfidence",
          "agentConfidence",
          "intent",
          "confidence",
          "needsConfirmation",
          "reason"
        ]
      }
    }
  };

  const started = Date.now();
  let data;
  let modelUsed = PRESENCE_MODEL;
  try {
    data = await postGenerateContentWithRetries(apiKey, PRESENCE_MODEL, payload, PRESENCE_TIMEOUT_MS);
  } catch (primaryErr) {
    if (PRESENCE_MODEL_FALLBACK && PRESENCE_MODEL_FALLBACK !== PRESENCE_MODEL) {
      console.warn(
        `[presence] primary model failed, trying fallback ${PRESENCE_MODEL_FALLBACK}:`,
        String(primaryErr.message || primaryErr)
      );
      modelUsed = PRESENCE_MODEL_FALLBACK;
      data = await postGenerateContentWithRetries(
        apiKey,
        PRESENCE_MODEL_FALLBACK,
        payload,
        PRESENCE_TIMEOUT_MS
      );
    } else {
      throw primaryErr;
    }
  }

  const { rawText: modelText, parsed } = extractPresenceParseResult(data);
  let normalized = normalizePresenceResult(parsed, modelText);

  if (normalized.parsedFrom !== "json") {
    const retryUrlModel = modelUsed;
    const retryPayload = {
      contents: [
        {
          role: "user",
          parts: [
            {
              text:
                "Return ONLY JSON with keys roomIntent, agentIntent, roomConfidence, agentConfidence, intent, confidence, needsConfirmation, reason. " +
                'roomIntent: ROOM_ADDRESSES_AGENT|ROOM_SIDE_CONVERSATION|ROOM_AMBIGUOUS|ROOM_BACKCHANNEL. ' +
                "agentIntent: AGENT_ENGAGING_USER|AGENT_YIELDING|AGENT_SILENT_OR_EMPTY|AGENT_UNCLEAR. " +
                'intent: MUTE_AGENT_OUTPUT|UNMUTE_AGENT_OUTPUT|ADDRESS_AGENT|NOT_FOR_AGENT|BACKCHANNEL|NONE.' +
                `\nlatestInputTranscript=${latestInputTranscript || ""}` +
                `\nlatestOutputTranscript=${latestOutputTranscript || ""}`
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 180,
        thinkingConfig: {
          thinkingBudget: 0
        },
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            roomIntent: {
              type: "STRING",
              enum: [
                "ROOM_ADDRESSES_AGENT",
                "ROOM_SIDE_CONVERSATION",
                "ROOM_AMBIGUOUS",
                "ROOM_BACKCHANNEL"
              ]
            },
            agentIntent: {
              type: "STRING",
              enum: [
                "AGENT_ENGAGING_USER",
                "AGENT_YIELDING",
                "AGENT_SILENT_OR_EMPTY",
                "AGENT_UNCLEAR"
              ]
            },
            roomConfidence: { type: "NUMBER" },
            agentConfidence: { type: "NUMBER" },
            intent: {
              type: "STRING",
              enum: [
                "MUTE_AGENT_OUTPUT",
                "UNMUTE_AGENT_OUTPUT",
                "ADDRESS_AGENT",
                "NOT_FOR_AGENT",
                "BACKCHANNEL",
                "NONE"
              ]
            },
            confidence: {
              type: "NUMBER"
            },
            needsConfirmation: {
              type: "BOOLEAN"
            },
            reason: {
              type: "STRING"
            }
          },
          required: [
            "roomIntent",
            "agentIntent",
            "roomConfidence",
            "agentConfidence",
            "intent",
            "confidence",
            "needsConfirmation",
            "reason"
          ]
        }
      }
    };
    try {
      const retryData = await postGenerateContentWithRetries(
        apiKey,
        retryUrlModel,
        retryPayload,
        PRESENCE_TIMEOUT_MS
      );
      const { rawText: retryText, parsed: retryParsed } = extractPresenceParseResult(retryData);
      normalized = normalizePresenceResult(retryParsed, retryText);
    } catch {
      // keep previous normalized
    }
  }

  const latencyMs = Date.now() - started;
  return {
    intent: normalized.intent,
    confidence: normalized.confidence,
    needsConfirmation: normalized.needsConfirmation,
    reason: normalized.reason,
    roomIntent: normalized.roomIntent,
    agentIntent: normalized.agentIntent,
    roomConfidence: normalized.roomConfidence,
    agentConfidence: normalized.agentConfidence,
    parsedFrom: normalized.parsedFrom,
    latencyMs,
    modelUsed,
    rawSample: modelText.slice(0, 200)
  };
}

function extractAdjustParseResult(apiResponse) {
  const candidate = apiResponse?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const textParts = [];
  for (const part of parts) {
    if (typeof part.text === "string" && part.text.trim()) {
      textParts.push(part.text.trim());
    }
  }
  if (textParts.length === 0) {
    return { rawText: "", parsed: null };
  }
  for (let i = textParts.length - 1; i >= 0; i -= 1) {
    const parsed = parsePresenceJson(textParts[i]);
    if (parsed && typeof parsed === "object") {
      return { rawText: textParts[i], parsed };
    }
  }
  const joined = textParts.join("\n");
  return { rawText: joined, parsed: parsePresenceJson(joined) };
}

function normalizeAdjustResult(parsed) {
  if (!parsed || typeof parsed !== "object") {
    return { reply: "Could not parse tuning response.", adjustments: {} };
  }
  const reply =
    typeof parsed.reply === "string" && parsed.reply.trim()
      ? parsed.reply.trim()
      : "No textual reply from model.";
  const adjustments = {};
  const n = (x) => {
    if (x === null || x === undefined) return null;
    const v = Number(x);
    return Number.isFinite(v) ? v : null;
  };
  const has = (k) => Object.prototype.hasOwnProperty.call(parsed, k) && parsed[k] !== undefined;
  if (has("muteThreshold")) {
    const mt = n(parsed.muteThreshold);
    if (mt != null) adjustments.muteThreshold = Math.max(0.78, Math.min(0.99, mt));
  }
  if (has("unmuteThreshold")) {
    const ut = n(parsed.unmuteThreshold);
    if (ut != null) adjustments.unmuteThreshold = Math.max(0.72, Math.min(0.98, ut));
  }
  if (has("lowConfidenceThreshold")) {
    const lc = n(parsed.lowConfidenceThreshold);
    if (lc != null) adjustments.lowConfidenceThreshold = Math.max(0.45, Math.min(0.85, lc));
  }
  if (has("scoreMargin")) {
    const sm = n(parsed.scoreMargin);
    if (sm != null) adjustments.scoreMargin = Math.max(0.02, Math.min(0.12, sm));
  }
  return { reply, adjustments };
}

/**
 * Natural-language tuning for client-side presence DP thresholds (parallel to Live session).
 */
async function adjustPresenceWithGemini({ apiKey, userMessage, history, snapshot }) {
  const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
  const hist = Array.isArray(history) ? history.slice(-10) : [];

  const systemText =
    `You are a tuning assistant for "presence intelligence" in a multi-person voice room with an assistant named ${AGENT_NAME}. ` +
    "The browser runs a decision policy (DP) with numeric thresholds. The user will ask you to make muting/unmuting stricter or looser, " +
    "or to react faster/slower to classifier confidence.\n\n" +
    "You MUST respond with a single JSON object only (no markdown fences), with these keys:\n" +
    '- "reply": string — short helpful message (1-4 sentences) acknowledging what you changed or why you made no change.\n' +
    '- "muteThreshold": optional number in [0.78, 0.99] — higher means harder to commit MUTE (less aggressive muting).\n' +
    '- "unmuteThreshold": optional number in [0.72, 0.98] — higher means harder to commit UNMUTE.\n' +
    '- "lowConfidenceThreshold": optional number in [0.45, 0.85] — below this, classifier confidence blocks DP unless bypass rules fire.\n' +
    '- "scoreMargin": optional number in [0.02, 0.12] — minimum gap between winning unmute vs mute scores.\n' +
    "Use JSON numbers (not strings) for every threshold you include.\n" +
    "When the user asks to change behavior, sensitivity, muting, unmuting, thresholds, or how aggressive the policy is, you MUST include " +
    "at least one of muteThreshold, unmuteThreshold, lowConfidenceThreshold, or scoreMargin with a concrete numeric value (small delta from the snapshot). " +
    "Only omit all threshold keys if the user is chatting without requesting a change, or the request is unsafe/unclear — then explain in reply.\n" +
    "Only include threshold keys you intend to change. Omit keys entirely if the current value should stay (do not send null).\n" +
    "Current snapshot describes live state; prefer small deltas (e.g. ±0.01–0.03) from those values.";

  const contents = [];
  for (const h of hist) {
    const role = h.role === "model" ? "model" : "user";
    const t = typeof h.text === "string" ? h.text : "";
    if (!t.trim()) continue;
    contents.push({ role, parts: [{ text: t }] });
  }
  const lastUser =
    `Current snapshot (JSON):\n${JSON.stringify(snap)}\n\nTuning request:\n${String(userMessage || "").trim()}`;
  contents.push({ role: "user", parts: [{ text: lastUser }] });

  const payload = {
    systemInstruction: { parts: [{ text: systemText }] },
    contents,
    generationConfig: {
      temperature: 0.2,
      topP: 0.9,
      maxOutputTokens: 512,
      responseMimeType: "application/json"
    }
  };

  const started = Date.now();
  let data;
  let modelUsed = PRESENCE_ADJUST_MODEL;
  try {
    data = await postGenerateContentWithRetries(
      apiKey,
      PRESENCE_ADJUST_MODEL,
      payload,
      PRESENCE_ADJUST_TIMEOUT_MS
    );
  } catch (primaryErr) {
    if (PRESENCE_ADJUST_MODEL_FALLBACK && PRESENCE_ADJUST_MODEL_FALLBACK !== PRESENCE_ADJUST_MODEL) {
      console.warn(
        `[presence-adjust] primary model failed, trying fallback ${PRESENCE_ADJUST_MODEL_FALLBACK}:`,
        String(primaryErr.message || primaryErr)
      );
      modelUsed = PRESENCE_ADJUST_MODEL_FALLBACK;
      data = await postGenerateContentWithRetries(
        apiKey,
        PRESENCE_ADJUST_MODEL_FALLBACK,
        payload,
        PRESENCE_ADJUST_TIMEOUT_MS
      );
    } else {
      throw primaryErr;
    }
  }
  const { rawText, parsed } = extractAdjustParseResult(data);
  const { reply, adjustments } = normalizeAdjustResult(parsed);
  const latencyMs = Date.now() - started;
  return {
    reply,
    adjustments,
    parsedFrom: parsed && typeof parsed.reply === "string" ? "json" : "fallback",
    latencyMs,
    modelUsed,
    rawSample: rawText.slice(0, 200)
  };
}

/**
 * Periodic in-session analysis: digest + snapshot → bounded threshold suggestions (same JSON shape as adjust).
 * Cross-session persistence is a client concern (future: sessionId + storage).
 */
async function reviewPresenceSessionWithGemini({ apiKey, digest, snapshot }) {
  const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
  const systemText =
    `You are a session analyst for "presence intelligence" in a voice room with assistant ${AGENT_NAME}. ` +
    "You receive a compact digest of ONE browser session: DP scores, applied controls, classifier health. " +
    "Propose at most small bounded adjustments to numeric policy thresholds so the room feels responsive without oscillation.\n\n" +
    "Respond with ONE JSON object only (no markdown fences). Keys:\n" +
    '- "reply": string — 2-4 sentences: what you observed and what you changed or why thresholds stay the same.\n' +
    '- "muteThreshold", "unmuteThreshold", "lowConfidenceThreshold", "scoreMargin": optional numbers (same ranges as live tuning).\n' +
    "Include threshold keys ONLY if you recommend a change; omit keys to leave values unchanged. Prefer at most one or two small deltas (e.g. ±0.01–0.02) per review.\n" +
    "If the session looks balanced or the digest is sparse, explain in reply and OMIT all threshold keys.\n" +
    "Use JSON numbers, not strings.";

  const userText =
    `Session digest (single tab session; not persisted across reloads until the client adds session storage):\n${String(digest || "").trim().slice(0, 14000)}\n\nCurrent snapshot JSON:\n${JSON.stringify(snap)}`;

  const contents = [{ role: "user", parts: [{ text: userText }] }];
  const payload = {
    systemInstruction: { parts: [{ text: systemText }] },
    contents,
    generationConfig: {
      temperature: 0.15,
      topP: 0.85,
      maxOutputTokens: 512,
      responseMimeType: "application/json"
    }
  };

  const started = Date.now();
  let data;
  let modelUsed = PRESENCE_ADJUST_MODEL;
  try {
    data = await postGenerateContentWithRetries(
      apiKey,
      PRESENCE_ADJUST_MODEL,
      payload,
      PRESENCE_ADJUST_TIMEOUT_MS
    );
  } catch (primaryErr) {
    if (PRESENCE_ADJUST_MODEL_FALLBACK && PRESENCE_ADJUST_MODEL_FALLBACK !== PRESENCE_ADJUST_MODEL) {
      console.warn(
        `[presence-review] primary model failed, trying fallback ${PRESENCE_ADJUST_MODEL_FALLBACK}:`,
        String(primaryErr.message || primaryErr)
      );
      modelUsed = PRESENCE_ADJUST_MODEL_FALLBACK;
      data = await postGenerateContentWithRetries(
        apiKey,
        PRESENCE_ADJUST_MODEL_FALLBACK,
        payload,
        PRESENCE_ADJUST_TIMEOUT_MS
      );
    } else {
      throw primaryErr;
    }
  }
  const { rawText, parsed } = extractAdjustParseResult(data);
  const { reply, adjustments } = normalizeAdjustResult(parsed);
  const latencyMs = Date.now() - started;
  return {
    reply,
    adjustments,
    parsedFrom: parsed && typeof parsed.reply === "string" ? "json" : "fallback",
    latencyMs,
    modelUsed,
    rawSample: rawText.slice(0, 200)
  };
}

module.exports = {
  classifyPresenceWithGemini,
  adjustPresenceWithGemini,
  reviewPresenceSessionWithGemini,
  PRESENCE_MODEL,
  PRESENCE_MODEL_FALLBACK,
  PRESENCE_TIMEOUT_MS,
  PRESENCE_ADJUST_MODEL,
  PRESENCE_ADJUST_MODEL_FALLBACK
};
