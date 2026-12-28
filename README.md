# The Unreliable Narrator — V2.0.0

A cinematic, multi-agent AI detective mystery adventure where the player progresses through four increasingly challenging investigations, exposes three deliberate lies inside every six-sentence briefing, links forensic proof across an interactive Evidence Board, earns server-authoritative rewards, and unseals each narrator's confession.

> V1.0.0 remains permanently preserved on branch `main` and tag `v1.0.0`. V2 development lives on branch `v2-development`.

## Campaign Investigations

| Level | Case ID | Title | Difficulty | Initial State |
| --- | --- | --- | --- | --- |
| **01** | `case_0427` | **The Haveli Clock** | Easy | Unlocked (exact V1 Case 0427 preserved) |
| **02** | `case_0428` | **The Midnight Alibi** | Medium | Unlocks on clearing Level 01 (2+ lies) |
| **03** | `case_0429` | **The Vanishing Witness** | Hard | Unlocks on clearing Level 02 (2+ lies) |
| **04** | `case_0430` | **The Final Deception** | Expert | Unlocks on clearing Level 03 (2+ lies) |

## Four-Agent AI Architecture

Coordinated server-side by `server/agents/orchestrator.ts` using `@google/genai` (configurable via `GEMINI_MODEL`, default `gemini-helium` — verified on Gemini API Free Tier & Interactions API), with deterministic fallbacks for every role:

1. **Agent 1 — Narrator** (`server/services/narratorService.ts`): Polishes the 6-sentence briefing (anchor-validated), generates subtle directional Hint Token clues (`POST /api/hint`), and delivers the post-reveal confession. Never leaks `lieLedger`.
2. **Agent 2 — Witness** (`server/services/witnessService.ts`): Distinct character persona, motives, and boundaries per witness across all 4 cases; supports heightened **`pressureMode`** via Interrogation Retry tokens (`POST /api/retry-question`).
3. **Agent 3 — Judge** (`server/services/judgeService.ts`): Produces per-statement judicial feedback prose from locked rulings. **Numeric points, pass/fail (`liesIdentified >= 2`), unlocks, and rewards are strictly controlled by deterministic backend logic.**
4. **Agent 4 — Case Designer** (`server/services/caseDesignerService.ts` & `server/scripts/design-case.ts`): **Offline CLI generation and validation tool only** (`npm run design:case`, `npm run validate:cases`). Never exposed as a live HTTP endpoint and never writes unvalidated AI cases into live gameplay.

## Key V2 Features

- **Cinematic Introduction:** 36-second 5-chapter film-still sequence (archive, stopped clock, desk/phone, rain window, title reveal) with slow camera motion, timed foley (clock tick/tock, paper rustle, vintage telephone ring, rain bed), Play/Pause (`Space`), Skip (`ESC`), Replay (`R`), chapter scrubber, returning-player skip preference, and `Replay Intro` access.
- **Investigation HQ (Command Room):** 4 campaign dossiers with optimized original artwork, `Continue Case` shortcut when active, sealed/locked files, Career XP bar, Honors drawer, stats, and token inventory.
- **Interactive 2.5D Crime Scenes:** Wide photorealistic room photography for every case (`scene_0427.jpg`–`scene_0430.jpg`) with 6 accurately placed physical hotspots, smooth camera zoom-to-object, hidden forensic discovery actions, keyboard navigation, and direct logging to the Evidence Room.
- **Human-Like AI Interrogation & Evidence Confrontation:** All 13 witnesses across Levels 01–04 feature cohesive photorealistic noir portraits (`640px` optimized JPEGs for Levels 02–04; original V1 photos preserved for Case 0427). Present any exhibit (`POST /api/ask` / `POST /api/retry-question` with `evidenceId`) to confront witnesses in character or spend a Retry token for `pressureMode`.
- **Investigation Board & Timeline:** SVG-threaded slate board linking Statements `S1`–`S6` ↔ Exhibits `A`–`E` ↔ Witnesses with player-controlled theory status tags (`Unverified` / `Supported` / `Questionable` / `Contradiction`), Evidence Scanner overlay, and chronological Timeline with statement comparison filtering.
- **Server-Authoritative Progression:**
  - **Pass / unlock rule:** Expose at least **2 of 3 lies**.
  - **V1 per-case score rank (0–60):** preserved intact (`Chief Archival Detective` for 55–60).
  - **V2 Campaign Career XP rank:** `Rookie Detective` → `Field Operative` → `Case Specialist` → `Senior Archivist` → `Grandmaster of the Archive`.
  - **Idempotency:** Session-level (`claimedSessionIds`) + case-level (`firstClearCaseIds`, `firstPerfectCaseIds`) guards prevent duplicate XP, bonuses, unlocks, or achievement grants.
  - **Reward tokens:** Hint Tokens, Evidence Scanner charges, and Interrogation Retry tokens are validated and decremented atomically server-side.
- **Procedural Web Audio Engine:** 100% original synthesized Web Audio API ambient soundscape & SFX (zero copyrighted assets, autoplay-safe, mute + volume slider).

## Local Persistence & Future Cloud Run Storage

- **Local V2 development:** Profiles persist via `JsonProfileRepository` (`server/game/jsonProfileRepository.ts`) to `${DATA_DIR || 'server/data/runtime'}/profiles.json` (gitignored). Every read-modify-write cycle is **serialized through an async mutex queue** and flushed via `fsync` + **atomic temp-file rename** to prevent lost updates or partial writes under concurrent requests. Player tokens are opaque 256-bit `HttpOnly; SameSite=Lax` cookies stored strictly as **SHA-256 hashes** on disk.
- **Important Cloud Run Warning:** Cloud Run's local container filesystem is **ephemeral** — even with `--max-instances=1`, scale-to-zero, restarts, and new revisions wipe local disk. For durable Cloud Run progression storage, replace `JsonProfileRepository` via the `ProfileRepository` interface (`server/game/profileRepository.ts`) with a persistent adapter such as **Firestore**, **Cloud SQL (PostgreSQL)**, or a **GCS-backed** store.

## Commands

```bash
npm install
cp .env.example .env       # Set GEMINI_API_KEY (optional; archival fallback works without it)
npm run dev                # Start dev server on http://localhost:3000
npm run lint               # TypeScript check
npm run validate:cases     # Validate all 4 campaign cases
npm run test:game          # V1 regression API & scoring tests
npm run test:v2            # V2 campaign, concurrency, persistence & reward tests
npm run build              # Production Vite + esbuild build
npm start                  # Serve production build (NODE_ENV=production)
npm run design:case -- --theme "..." --difficulty Medium --case-number 0431
```

## API Endpoints

All `/api/*` endpoints enforce `Cache-Control: no-store` and memory-bounded per-IP rate limiting (HTTP `429` + `Retry-After`).

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/health` | `GET` | Health status, version (`2.0.0`), and `aiConfigured` boolean |
| `/api/profile` | `GET` | Server-authoritative Career XP, rank, tokens, unlocks & achievements |
| `/api/cases` | `GET` | Campaign mission summaries with player lock/completion state |
| `/api/start` | `POST` | Starts session for `{ caseId }` (defaults to `case_0427`; `403` if locked) |
| `/api/evidence` | `GET` | Returns exhibits for active session (`?inspect=<id>` records review) |
| `/api/ask` | `POST` | Standard witness interrogation (Agent 2) |
| `/api/retry-question` | `POST` | Consumes 1 Retry token for `pressureMode` cross-examination |
| `/api/hint` | `POST` | Consumes 1 Hint token for a subtle directional clue (Agent 1) |
| `/api/scan` | `POST` | Consumes 1 Scanner charge once per session for board lead links |
| `/api/accuse` | `POST` | Authoritative backend scoring (+10 / +5 / +5, max 60) & lock |
| `/api/reveal` | `POST` | Unseals ledger, confession, and idempotent campaign rewards (`403` pre-accusation) |

## Security Highlights

- `GEMINI_API_KEY` remains strictly server-side and is scrubbed from error classification.
- `lieLedger` and `isCulprit` never cross `/api/cases`, `/api/profile`, `/api/start`, `/api/evidence`, `/api/ask`, `/api/hint`, `/api/scan`, or `/api/retry-question`.
- Client-supplied score, XP, unlock, token, or achievement fields are ignored.
- Security headers include `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and conditional production `Strict-Transport-Security`.
- Malformed JSON returns HTTP `400`; >64 KB payloads return HTTP `413`; `x-powered-by` is disabled.
