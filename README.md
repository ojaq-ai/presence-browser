# Gemini Live API - Milestone 0

Local browser audio loop:

- microphone input
- Gemini Live API realtime audio session
- speaker output

This is the minimum latency-first baseline before any Google Meet integration.

## Run

1. Install dependencies:

```bash
npm install
```

2. **Presence classifier (recommended):** create `.env` in the project root with:

```bash
GEMINI_API_KEY=your_key_here
```

Copy from `.env.example` if you like. Restart the server after changing `.env`.

The **PresenceClassifier** runs on the server at `POST /api/presence/classify` (parallel to the Live WebSocket). The browser does not call Gemini for presence directly.

3. Start local server:

```bash
npm start
```

4. Open:

`http://localhost:3000`

5. In the UI:
   - paste your Gemini API key (used for the **Live WebSocket** only)
   - keep model default or change it
   - click Connect
   - click Start Mic
   - speak and listen for audio reply

## Notes

- Live session still uses the API key from the page for local dev speed.
- **Presence** uses `GEMINI_API_KEY` from `.env` on the server (ideal path: key not used for presence in the browser).
- For production, move to ephemeral tokens and do not expose API keys.
- The log panel prints first-chunk audio latency samples in ms.
- Presence logs: `Presence Shadow Decision [server]` after each transcript (min length 3 chars), plus metrics dump.
- If Gemini returns **503 / high demand**, the server **retries** the same model with backoff, then tries **`PRESENCE_MODEL_FALLBACK`** (default `gemini-2.0-flash`). Tune via `.env`.
