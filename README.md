# The Unreliable Narrator — V1.0.0

An AI-powered detective mystery web application where the player investigates **Case 0427 — The Haveli Clock**, interrogates witnesses, examines forensic evidence, and exposes three deliberate lies hidden inside a six-sentence case briefing.

## Core Concept

- The narrator presents **six individually identifiable statements** (`S1`–`S6`).
- Exactly **three statements are deliberate lies** (`S2`, `S3`, `S5`) and **three are accurate facts** (`S1`, `S4`, `S6`).
- A secret server-side `lie_ledger` holds the authoritative truth and is **never sent** to the browser before a formal accusation is submitted.
- Players examine five exhibits (`EX-0427-A` through `EX-0427-E`), question three witnesses (`Priya Menon`, `Mohan Sharma`, and `Inspector Rao`), flag suspected lies with supporting exhibits, and unlock the narrator's confession only after filing their accusation.

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide React
- **Backend:** Node.js, Express 4, TypeScript (`tsx` in development, `esbuild` bundle in production)
- **AI:** Official `@google/genai` SDK via the server-side Interactions API (`ai.interactions.create`) with automatic deterministic archival fallback
- **Storage:** In-memory server-side session store (`crypto.randomBytes(32)` Bearer tokens, 6h TTL, 500-session cap), structured JSON case file (`server/data/case_0427.json`), and `localStorage` strictly for non-sensitive notes drafts and completed score summaries

## Project Structure

```text
server.ts                      # Express server: security headers, /api routes, Vite dev / dist static
Dockerfile                     # Multi-stage production container for Google Cloud Run
.dockerignore                  # Excludes secrets, tests, node_modules from container build
server/
  config.ts                    # Environment variables (GEMINI_API_KEY, GEMINI_MODEL, PORT, NODE_ENV)
  types.ts                     # Shared backend domain types
  data/case_0427.json          # Case 0427 authoritative truth, exhibits, witnesses, confession
  game/
    caseLoader.ts              # Loads and validates 6-statement / 3-lie invariants
    sanitizers.ts              # Input sanitization, ID allowlists, zero-leak guards
    scoring.ts                 # Authoritative backend scoring (+10 / +5 / +5, max 60)
    sessionStore.ts            # Session management with TTL pruning
  services/
    geminiClient.ts            # Shared @google/genai client with timeout, retry & key redaction
    narratorService.ts         # Narrator briefing & confession module
    witnessService.ts          # Grounded witness interrogation module
    judgeService.ts            # Accusation review module (backend-locked numeric points)
  routes/gameRoutes.ts         # IP-rate-limited /api endpoints
src/
  components/                  # Landing, Case Intro, Workspace, Interrogation, Evidence, Accusation, Results
  lib/                         # Typed API client, assets manifest, non-sensitive preferences
  types/game.ts                # Frontend-only types (no secret ledger definitions)
tests/
  verify-game.ts               # Automated invariant, scoring, security & API lifecycle tests
```

## Setup & Local Development

1. Install dependencies:
   ```bash
   npm install
   ```

2. Create a local `.env` file from `.env.example` (never commit `.env`):
   ```bash
   cp .env.example .env
   ```

3. Configure environment variables:
   - `GEMINI_API_KEY`: Your Google Gemini API key (server-only, never prefixed with `VITE_`).
   - `GEMINI_MODEL`: Configurable model ID available under your API tier (defaults to `gemini-helium`).
   - `PORT`: Server port (defaults to `3000` locally; Cloud Run injects `8080`).
   - `NODE_ENV`: `development` locally, `production` when running `npm start`.

   If `GEMINI_API_KEY` is omitted, unauthorized, or hits a free-tier quota limit, the app displays a notice banner and falls back seamlessly to deterministic archival narration and witness transcripts so the entire mystery remains playable.

4. Start the development server (`http://localhost:3000`):
   ```bash
   npm run dev
   ```

5. Run verification checks:
   ```bash
   npm run lint
   npm run test:game
   npm run build
   ```

6. Run the production build locally:
   ```bash
   npm run build && npm start
   ```

## API Endpoints

All `/api/*` endpoints apply `Cache-Control: no-store` and lightweight in-memory per-IP rate limiting (HTTP `429` with `Retry-After` when exceeded).

| Endpoint | Method | Rate Limit | Purpose |
| --- | --- | --- | --- |
| `/api/health` | `GET` | 120 / min | Server health and `aiConfigured` boolean (never exposes keys) |
| `/api/start` | `POST` | 15 / min | Starts a session, creates server-side `lie_ledger`, returns 6 statements |
| `/api/evidence` | `GET` | 60 / min | Returns all 5 exhibits; accepts optional `?inspect=<evidenceId>` |
| `/api/ask` | `POST` | 20 / min (+600ms cooldown) | Sends `{ witnessId, question }`, returns grounded in-character reply |
| `/api/accuse` | `POST` | 15 / min | Validates IDs & citations, scores once on the backend, locks duplicate filings |
| `/api/reveal` | `POST` | 15 / min | Unseals `lie_ledger`, resolution, and confession (HTTP `403` before accusation) |

## Scoring Rules

| Action | Points |
| --- | ---: |
| Identify a lie (`S2`, `S3`, `S5`) | +10 each (max 30) |
| Preserve a truth (`S1`, `S4`, `S6`) | +5 each (max 15) |
| Matching exhibit citation (`S2` → Exhibit A, `S3` → Exhibit B, `S5` → Exhibit C) | +5 each (max 15) |
| Wrong exhibit citation or false accusation | 0 |
| **Maximum Score** | **60** |

Rank titles: **Chief Archival Detective** (55–60), Senior Case Investigator (45–54), Field Inspector (30–44), Junior Analyst (15–29), Observer of Records (0–14).

## Security Notes

- `GEMINI_API_KEY` stays strictly on the server and is scrubbed from error classification.
- `lieLedger` is never exposed on `/api/start`, `/api/evidence`, or `/api/ask`.
- Malformed JSON returns HTTP `400`; oversized payloads (>64 KB) return HTTP `413`.
- Security headers include `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Strict-Transport-Security` in production HTTPS requests.
- `server.ts` disables `x-powered-by` and enables `trust proxy` (1 hop) in production.

## Google Cloud Run Deployment

The included multi-stage [Dockerfile](Dockerfile) builds `dist/`, copies `server/data/case_0427.json`, runs as non-root `USER node`, listens on `0.0.0.0:$PORT` (`8080`), and serves both the SPA and `/api/*` from a single container.

When ready to deploy (after verifying your GCP project and billing/free-tier limits):

```bash
gcloud run deploy the-unreliable-narrator \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars GEMINI_MODEL=gemini-helium \
  --set-secrets GEMINI_API_KEY=GEMINI_API_KEY:latest
```

*Note: Because sessions are stored in memory, keep Cloud Run at `--max-instances=1` (or sticky sessions) for consistent session state during V1.*

## Roadmap

- **V2:** Multi-turn cross-examination memory, deeper agent coordination across Narrator/Witness/Judge, richer contradiction matching, and selectable narrator personas.
- **V3:** Multiple mystery cases, difficulty tiers, player profiles/leaderboard, ambient audio, and competition showcase polish.
