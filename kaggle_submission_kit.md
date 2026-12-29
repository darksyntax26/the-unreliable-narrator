# The Unreliable Narrator (V3) — Kaggle Submission Writeup Kit

> Prepared for **Gemini 4 Sprints** from verified checkpoint `0309964` on `v3-development`.
> Contains zero secrets, API keys, credentials, or private database identifiers.

---

## 1. Concise Project Description (Elevator Pitch)
**The Unreliable Narrator** is a cinematic AI-powered detective mystery game where **the narrator itself is your biggest suspect**. Across a seven-case escalating campaign, every briefing consists of six official statements — **three truths and exactly three deliberate lies**. Players explore interactive multi-location crime scenes, collect and combine forensic clues, interrogate evidence-aware AI witnesses (via text or voice), map contradictions in an Evidence Board and Archive Forge, team up in real-time private co-op rooms, and submit a formal accusation scored by a deterministic 60-point judge before unsealing the narrator's confession.

---

## 2. Problem Statement & Solution

### The Problem
Most "AI detective" prototypes fall into one of two traps:
1. **Unconstrained chatbots:** LLMs invent unsupported clues, leak answers prematurely, change the facts mid-session, or award arbitrary points — breaking fairness and game integrity.
2. **Shallow wrappers:** Text-heavy prompt boxes that strip away the atmosphere, visual deduction, and cooperative play that make mystery games compelling.

### Our Solution
**Hybrid Deterministic Authority + Adaptive Gemini Agents.**
The backend owns every rule that affects fairness — the exact 3-lie ledger, 60-point scoring rubric, clue unlock gates, XP progression, and multiplayer concurrency locks. Gemini (`gemini-helium`) operates strictly *inside* those guardrails to deliver atmospheric briefings, context-aware hints, natural personality-driven witness interrogations, and tailored judge commentary — with safe deterministic fallbacks if the API is ever throttled or unavailable.

---

## 3. Key Features & Innovation

1. **Seven-Case Escalating Campaign (`case_0427` → `case_0433`):** Easy to Final difficulty, each validated programmatically (`6` statements, `3` lies, `3` truths, `5` physical exhibits, `3–4` distinct witnesses, `6–8` timeline events).
2. **Adaptive Narrator & Investigation Memory:** `investigationMemory.ts` feeds bounded, session-isolated discovery context (revealed clues, inspected exhibits, interrogation stage) to Gemini so hints adapt to what *you* actually found — never spoiling unrevealed details.
3. **Evidence-Aware Witness Interrogation (Text & Voice):** Confront witnesses with specific exhibits (`POST /api/ask` + optional `evidenceId`), trigger repeat-question awareness and interrogation pressure, and speak/listen via optional browser Web Speech STT/TTS (`Permissions-Policy: microphone=(self)`).
4. **Interactive Crime Scenes, Clue Combiner & Forensic Puzzles:** Multi-location scene exploration, tool-gated inspections (UV flashlight, magnifying glass, document/audio/fingerprint analysis), monotonic 7-stage clue progression, and 7 puzzle mechanics (`locked_container`, `torn_document`, `fingerprint_match`, `record_diff`, `timeline_order`, `photo_diff`, `audio_signal`).
5. **Evidence Intelligence & Archive Forge:** Server-computed statement readiness, contradiction signals, and recommended next actions (`GET /api/investigation/intelligence`), paired with an interactive string-pinning Evidence Board and a 5-tab Archive Forge dossier (`#/case/:id/archive`).
6. **Real-Time Private Co-op Rooms (Cross-Instance SSE Outbox):** Up to 4 investigators join via 6-character code or invite link (`#/hq?room=CODE`), sync suspected lies, notes, rationales, shared discoveries, and collaborative witness inquiries in real time. Every mutation writes atomically to a durable `coop_room_events` outbox table (`v6`), enabling multi-instance Cloud Run SSE delivery with monotonic `id:` frames, `Last-Event-ID` reconnect replay, and a JSON poll fallback — **zero Redis or paid broker required**.
7. **Zero-Dependency Security & Player Identity:**
   - Local email/password authentication with salted `scrypt` hashing, account lockout, HttpOnly `SameSite=Lax` cookies, CSRF origin protection, and RBAC (`player`/`admin` with offline CLI provisioning).
   - **Zero-dependency Google Sign-In OAuth** using Node `node:crypto` RS256 verification against Google's public JWKS, immutable `sub` binding, silent email auto-link takeover protection (`409 ACCOUNT_LINK_REQUIRED`), and explicit authenticated linking (`POST /api/auth/google/link`).
   - Guest mode with atomic, idempotent opt-in guest-to-account progress migration.
8. **Dual-Engine Persistence (`SQLite` + `Neon PostgreSQL`):** Clean repository abstraction covering profiles, sessions, accounts, and co-op rooms across local `node:sqlite` (WAL) and production PostgreSQL (`pg` + advisory-locked migrations `v1`–`v6`).
9. **Cinematic Archival Noir UI:** Dark editorial palette (`#0e0d0c`, aged brass `#c6a564`, burgundy seal `#6e1d27`), Cormorant Garamond / DM Sans / IBM Plex Mono typography, 5-chapter opening sequence, custom cursor, reduced-motion & keyboard accessibility (`Escape` modal dismissal, ARIA roles), and responsive desktop/tablet/mobile layouts.

---

## 4. Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide Icons, Web Speech API (optional STT/TTS), lazy route chunks (`React.lazy` / `Suspense`) |
| **Backend** | Node.js `>=22.13.0` (`node:24-alpine` in Docker), Express 4, `esbuild` production bundle, `node:crypto` (`scrypt`, SHA-256, RS256 JWKS verification) |
| **AI Layer** | Google Gemini API (`@google/genai`, default model `gemini-helium`), server-side isolated `geminiClient.ts` with secret redaction, fatal-error cooldown, and deterministic fallback |
| **Database** | SQLite (`node:sqlite` WAL) for local/isolated dev; Neon PostgreSQL (`pg`) with pooled runtime + direct advisory-locked migrations (`v1`–`v6`) for production |
| **Real-Time** | Server-Sent Events (SSE) + PostgreSQL/SQLite `coop_room_events` outbox + `Last-Event-ID` replay + JSON poll fallback |
| **Auth** | HttpOnly session cookies, `scrypt` local auth, Google Identity Services (RS256 ID tokens), guest mode + atomic migration |
| **Cloud Target** | Google Cloud Run (`Dockerfile` pinned `node:24-alpine`, non-root `USER node`, `/api/health`, `/api/ready`, 8s graceful shutdown, compiled `dist/provision-admin.js`) |

---

## 5. Gemini AI Integration & Multi-Agent Architecture

```mermaid
flowchart LR
  Player["Player UI (React 19)"] --> API["Express API (server/routes)"]
  API --> Auth["Auth & Ownership Layer"]
  Auth --> Orch["Agent Orchestrator"]
  Orch --> Mem["Investigation Memory (Bounded & Isolated)"]
  Orch --> Narrator["Agent 1: Narrator Service"]
  Orch --> Witness["Agent 2: Witness Service"]
  Orch --> Judge["Agent 3: Judge Service"]
  Designer["Agent 4: Case Designer (Offline CLI Only)"] -.-> Cases["Validated Case JSON (7 Cases)"]
  Cases --> Orch
  Narrator --> Gemini["geminiClient.ts (Server-Side Only)"]
  Witness --> Gemini
  Judge --> Gemini
  Gemini --> Model["Gemini API (gemini-helium)"]
  Gemini -. "Timeout / Quota / Cooldown" .-> Fallback["Context-Aware Deterministic Fallback"]
  API --> DB["SQLite WAL / Neon PostgreSQL (v1-v6)"]
```

- **Agent 1 — Narrator (`narratorService.ts`):** Generates atmospheric 6-statement briefings preserving required factual anchors and exact 3-lie slots, investigation-stage-aware hints, and the final unsealed confession.
- **Agent 2 — Witness (`witnessService.ts`):** Maintains distinct character persona, established alibi boundaries, repeat-question awareness, and evidence-confrontation reactions — never inventing facts or disclosing hidden answers.
- **Agent 3 — Judge (`judgeService.ts`):** Deterministic scoring engine (`3 × 10` lies + `3 × 5` truths + `3 × 5` evidence/written contradiction bonuses = **`60` max**). Gemini provides tailored commentary only; it can never alter scores or XP.
- **Agent 4 — Case Designer (`caseDesignerService.ts`):** Strictly offline CLI tooling (`npm run design:case`) feeding `npm run validate:cases` to verify structural and logical consistency before any case ships.
- **Reliability & Security (`geminiClient.ts`):** `GEMINI_API_KEY` never leaves the server, logs redact exact keys and Bearer tokens, fatal errors enter cooldown to avoid hammering unavailable quotas, and every gameplay path degrades gracefully to context-aware deterministic responses.

---

## 6. Setup & Deployment Instructions

### Local Setup (SQLite — Zero External Services Required)
```bash
npm install
cp .env.example .env
# Optional: set GEMINI_API_KEY for live Gemini AI
# Optional: set GOOGLE_CLIENT_ID for Google Sign-In
npm run dev
# Opens http://localhost:3000 (Express + Vite middlewareMode)
```

### Verification Suite
```bash
npm run lint
npm run validate:cases
npm run build
npm run test:game && npm run test:v2 && npm run test:v2-1
npm run test:phase1 && npm run test:phase2a-step1 && npm run test:phase2a-step2
npm run test:phase2b-step1 && npm run test:phase2b-step2 && npm run test:phase2b-step3 && npm run test:phase2b-step3b
npm run test:gemini && npm run test:phase3 && npm run test:phase4 && npm run test:phase5
npm run test:phase7-rooms && npm run test:multiplayer-v6 && npm run test:google-auth && npm run test:cloudrun-step1
```

### Production Architecture (Google Cloud Run + Neon PostgreSQL)
See `DEPLOYMENT.md` for full preflight details:
- Run `npx tsx server/scripts/migrate-postgres.ts` using `DIRECT_DATABASE_URL` (advisory-locked migrations `v1`–`v6`).
- Configure Cloud Run with `DB_PROVIDER=postgres`, pooled `DATABASE_URL`, `DB_POOL_MAX=3`, `GEMINI_API_KEY`, `SESSION_SECRET`, `APP_URL`, and optional `GOOGLE_CLIENT_ID` (`--min-instances=0 --max-instances=2 --memory=512Mi --timeout=300`).
- Authorize the production HTTPS origin in Google Cloud Console under **Authorized JavaScript origins**.

---

## 7. Demo Walkthrough (Recommended 2–3 Minute Video Script)
1. **0:00–0:20 — Hook & Atmosphere:** Open the 5-chapter cinematic intro (`#/classic` / `#/intro`) and Headquarters (`#/hq`) showcasing the 7-case campaign progression, career XP strip, and Honors modal.
2. **0:20–0:45 — Sign-In & Identity:** Open `#/login`, show Google Sign-In (`Continue with Google`) and `#/account` Investigator Dossier displaying linked methods and persistent stats.
3. **0:45–1:25 — Investigation & Adaptive AI:** Launch **Case 0427 — The Haveli Clock**. Show the 6 narrator statements, enter the interactive crime scene, inspect an exhibit (`EX-0427-A`), then open **Witnesses** and confront **Priya Menon** with the exhibit (demonstrate Voice mic/speak toggle + real Gemini reply).
4. **1:25–1:55 — Evidence Intelligence & Archive Forge:** Open **Evidence Board** (pinning a red thread from `S1` to an exhibit) and **Archive Forge** (coverage meter, contradiction signals, ready clue combinations).
5. **1:55–2:20 — Real-Time Co-op Room:** Open **Private Co-op Room**, create a room, copy the invite link (`#/hq?room=CODE`), show a second browser tab joining live, sharing an exhibit, and syncing flags/notes over SSE.
6. **2:20–2:50 — Formal Accusation & Confession:** Submit the 3 accusations with supporting exhibits (`60/60`), unseal the Narrator's Confession and Secret Lie Ledger, and show XP/achievement rewards unlocking **Level 02 — The Midnight Alibi**.

---

## 8. Suggested Screenshots & Evidence for the Kaggle Writeup
1. **Hero Shot:** `Command Room` (`#/hq`) showing all 7 case cards (Level 01 open, Levels 02–07 sealed) + Career Rank strip.
2. **Auth & Account:** `#/register` (dark archival noir + live `Sign up with Google` button) and `#/account` (Linked Sign-In Methods).
3. **Gameplay Core:** `WorkspacePage` (`#/case/case_0427/workspace`) with the 6 statements, flagged lies, and Crime Scene banner.
4. **Interactive Crime Scene:** `CrimeSceneView` showing hotspots, zoom loupe, and tool-gated clue inspection.
5. **Witness Confrontation:** `InterrogationView` showing an evidence-backed question + AI reply + Voice controls.
6. **Evidence Intelligence:** `EvidenceBoardView` with linked statement-to-exhibit threads + `ArchiveForgeView` matrix/contradiction panel.
7. **Multiplayer Co-op:** `CoopRoomModal` with two investigators connected (`live` SSE badge, `2/4 slots`, shared exhibit + flags + invite link).
8. **Payoff:** `ResultsPage` showing `60/60`, Narrator's Confession, 3 revealed lies, and Judge's breakdown table.
9. **Mobile Responsiveness:** `390×844` mobile `#/register` and `#/hq` screenshots proving zero horizontal overflow.
10. **Engineering Proof:** Terminal screenshot of `npm run validate:cases`, `test:multiplayer-v6` (cross-instance SSE passing), `test:google-auth` (takeover protection passing), and `npm run build` chunk table.
