# Cloud Run Deployment & Production Readiness Guide

This document describes the production architecture, required configuration, external blockers, and deployment procedure for **The Unreliable Narrator (V3)**.

> **Important:** Do not commit secrets or `.env` files to source control. Do not deploy or create billable cloud resources until billing, promotional credits, and deployment settings are reviewed and explicitly approved.

## 1. Current Production Readiness Summary

| Component | Status | Notes |
|---|---|---|
| Container (`Dockerfile`) | Ready (not built locally) | Pinned `node:24-alpine`, non-root `USER node`, `/app/server/data/runtime` owned `700`, `HEALTHCHECK` on `/api/ready`. Note: `docker` and `gcloud` CLI are **not installed** in the local workspace. |
| Graceful Shutdown | Ready | 8-second forced drain timeout closing HTTP connections and database pools cleanly. |
| Readiness & Health Probes | Ready | `GET /api/health` and `GET /api/ready` (pings DB + verifies 7 campaign cases loaded). |
| Production Admin CLI | Ready | Compiled to `dist/provision-admin.js` (no `tsx` needed at runtime). |
| Voice Permissions Policy | Ready | `Permissions-Policy: camera=(), microphone=(self), geolocation=(), payment=()`. |
| Server-side Gemini Isolation | Ready | `GEMINI_API_KEY` stays strictly server-side with secret redaction, fallback logging, and fatal-error cooldown. |
| Durable Production Database (Neon PostgreSQL) | **Live Verified (`v1`–`v5`) / `v6` Pending Approval** | `pg` `^8.23.1` installed, advisory-locked migrations `v1`–`v6` implemented. Live Neon currently has `v1`–`v5` and 64 migrated players (`1,545` XP, `22` achievements). Apply additive `v6` (`coop_room_events`) after explicit approval. |
| Cross-Instance Co-op Rooms & SSE | **Code Ready & Verified (SQLite Multi-Instance + Mocked PG)** | Durable DB outbox (`coop_room_events` in migration `v6`), monotonic `id:` SSE frames, `Last-Event-ID` reconnect replay, `1500ms` per-active-room outbox polling (idle rooms issue 0 queries), `X-Accel-Buffering: no`, JSON poll fallback (`GET /api/rooms/:code/events/poll`), host-only close (`POST /api/rooms/:code/close`). Zero Redis/paid broker needed. |
| Google Sign-In OAuth | **Code Ready — Credentials Required** | Zero-dependency Google Identity Services RS256 ID-token verifier (`server/auth/googleAuth.ts`), strict `iss`/`aud`/`exp`/`email_verified`/`sub` checks, takeover prevention (`409 ACCOUNT_LINK_REQUIRED`), explicit linking (`POST /api/auth/google/link`), lazy client script loader (`src/lib/googleGis.ts`). Requires setting `GOOGLE_CLIENT_ID` in `.env` / Secret Manager + Google Cloud Console Authorized JS Origins. |

## 2. Environment Variables (Names Only — Never Commit Values)

### Required for Production
- `NODE_ENV` — `production`
- `PORT` — `8080` (default set in `Dockerfile`)
- `APP_URL` — canonical public HTTPS URL (e.g. `https://<service>.a.run.app`)
- `GEMINI_API_KEY` — stored in Secret Manager, injected only into the server container
- `GEMINI_MODEL` — defaults to `gemini-helium`
- `SESSION_SECRET` — strong random 64-hex string stored in Secret Manager

### Database (Neon PostgreSQL Target)
Configured target project metadata (no credentials stored here):
- **Provider:** Neon (Free plan — auto-suspends after inactivity)
- **Region:** AWS Asia Pacific 1 (Singapore) — pair Cloud Run with `asia-southeast1` (nearest) or `asia-south1`
- **Branch / Database / Role:** `production` / `neondb` / `neondb_owner` (Primary compute)

Environment variables:
- `DB_PROVIDER` — `postgres` in production (strictly **never** falls back silently to SQLite/memory); `sqlite` for local fallback/isolated QA
- `DATABASE_URL` — Neon **pooled** (`-pooler`) connection string (`postgresql://...?sslmode=verify-full`), stored in Secret Manager
- `DIRECT_DATABASE_URL` — Neon **direct** (non-`-pooler`) connection string used strictly for advisory-locked DDL migrations (`runPostgresMigrations()`) so session-level locks never collide with PgBouncer transaction pooling
- `DB_POOL_MAX` — max pool connections per instance (default `5`; keep small for Cloud Run, e.g. `3–5`, so `max_instances × DB_POOL_MAX` stays below your Neon connection limit)
- `DB_CONNECT_TIMEOUT_MS` — `10000` (absorbs Neon Free-plan auto-suspend wake-up latency)
- `DB_IDLE_TIMEOUT_MS` — `30000`
- `DB_QUERY_TIMEOUT_MS` — `15000`
- `DB_SSL_MODE` — optional override; TLS (`rejectUnauthorized: true`) is **automatically enabled** for `*.neon.tech` endpoints, `sslmode=require|verify-full|verify-ca`, and `NODE_ENV=production`
- `DB_SSL_REJECT_UNAUTHORIZED` — `true`

### Google Sign-In OAuth (Optional Until Configured)
- `GOOGLE_CLIENT_ID` — OAuth 2.0 Web Application Client ID from Google Cloud Console (public identifier, safe to expose via `GET /api/auth/providers`; no client secret required for Google Identity Services ID-token flow)

#### Google Cloud Console Setup Checklist
1. Open **Google Cloud Console → APIs & Services → OAuth consent screen**: configure app name (`The Unreliable Narrator`), support email, and test users (or publish to Production when ready).
2. Go to **Credentials → Create Credentials → OAuth client ID → Web application**.
3. Add **Authorized JavaScript origins**:
   - Local dev: `http://localhost:3000`, `http://127.0.0.1:3000`
   - Production: `https://<your-cloud-run-service-url>` (exact HTTPS origin, no trailing slash)
4. Authorized redirect URIs are **not required** for the GIS client-side ID-token popup/callback flow (though you may leave blank).
5. Copy the generated Client ID (`*.apps.googleusercontent.com`) into `GOOGLE_CLIENT_ID` in local `.env` or Cloud Run env vars.
6. Restart the app — `GET /api/auth/providers` will automatically switch `google.enabled` to `true`, enabling both Sign-In (`#/login`, `#/register`) and explicit Account Linking (`#/account`).

## 3. PostgreSQL Migrations & Live Data Safety
1. **Installed driver:** `pg` (`^8.23.1`, MIT license) — zero native build step.
2. **Current live Neon state:** Migrations `v1`–`v5` applied; `64` players, `64` `case_progress`, `6` `claimed_sessions`, `1` `sessions`, `0` `interrogation_turns`, `1` `audit_logs` migration marker, `1,545` XP, `22` achievements.
3. **Pending additive migration `v6` (`coop_room_events`):**
   - Must be applied explicitly once approved (do **not** run destructive DDL or truncate production tables).
   - Take a Neon branch snapshot before applying schema changes:
     ```bash
     npx tsx server/scripts/migrate-postgres.ts
     ```
   - Safe and idempotent (`appliedVersions: [6]`, `skippedVersions: [1,2,3,4,5]`).
   - Note: `createRepositoriesAsync()` also runs pending advisory-locked migrations (`pg_advisory_lock(84270427)`) on server startup using `DIRECT_DATABASE_URL` when set.

## 4. Multi-Instance SSE Architecture (Zero Extra Cost)
- Every mutation to a co-op room appends a monotonic row into `coop_room_events` inside the same ACID transaction as the room update.
- Each Cloud Run replica delivers immediate updates to local subscribers AND polls `coop_room_events` every `1500ms` **only while at least one SSE client is connected to that room on that replica**. Idle rooms perform zero background queries (keeping Neon Free compute hours safe).
- Responses include `id: <event_id>` and `X-Accel-Buffering: no`. Reconnecting clients pass `Last-Event-ID` (or `?lastEventId=`) for monotonic catch-up.
- Proxies that buffer SSE can fall back to `GET /api/rooms/:code/events/poll?after=<eventId>`.
- Cloud Run request timeout: set `--timeout=300` (or up to `3600`) for long-lived SSE streams; EventSource reconnects automatically on timeout.
- **Note on scaling:** With PostgreSQL + `v6` outbox, `--max-instances=2..4` is safe for co-op rooms. Start conservatively at `--max-instances=2` and `DB_POOL_MAX=3` (`<= 6` total connections).

## 5. Cost & Billing Safeguards
- **Never assume promotional credits impose a hard spending cap.** GCP billing accounts can continue charging after credits expire or exhaust.
- Before deploying:
  1. Confirm active billing account, credit balance, and expiry date in Google Cloud Billing.
  2. Create a billing budget alert at `$1` (50% / 90% / 100% email thresholds).
  3. Confirm Neon stays on Free plan (no paid upgrade).
  4. Use `--min-instances=0` (scales to zero when idle), `--max-instances=2`, `--cpu=1`, `--memory=512Mi`, `--concurrency=40`.
  5. Store `GEMINI_API_KEY`, `SESSION_SECRET`, `DATABASE_URL`, and `DIRECT_DATABASE_URL` in Secret Manager (review free-tier active secret version limit: 6 versions/month).

## 6. Deployment Command Reference (Do Not Execute Until Approved)
```bash
gcloud run deploy unreliable-narrator \
  --source . \
  --region asia-southeast1 \
  --platform managed \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 2 \
  --cpu 1 \
  --memory 512Mi \
  --concurrency 40 \
  --timeout 300 \
  --set-env-vars NODE_ENV=production,DB_PROVIDER=postgres,DB_POOL_MAX=3,GEMINI_MODEL=gemini-helium,APP_URL=https://<SERVICE_URL>,GOOGLE_CLIENT_ID=<OPTIONAL_CLIENT_ID> \
  --set-secrets GEMINI_API_KEY=GEMINI_API_KEY:latest,SESSION_SECRET=SESSION_SECRET:latest,DATABASE_URL=DATABASE_URL:latest,DIRECT_DATABASE_URL=DIRECT_DATABASE_URL:latest
```

## 7. Local Verification & Build Commands
```bash
npm run lint
npm run validate:cases
npm run build
npm run test:game
npm run test:v2
npm run test:v2-1
npm run test:phase1
npm run test:phase2a-step1
npm run test:phase2a-step2
npm run test:phase2b-step1
npm run test:phase2b-step2
npm run test:phase2b-step3
npm run test:phase2b-step3b
npm run test:gemini
npm run test:phase3
npm run test:phase4
npm run test:phase5
npm run test:phase7-rooms
npm run test:multiplayer-v6
npm run test:google-auth
npm run test:cloudrun-step1
```

## 8. Post-Deployment Smoke-Test Checklist
1. `GET /api/ready` returns `200` with `database: true`, `cases: true`, `loadedCases: 7`.
2. Landing page (`#/classic`) and Headquarters (`#/hq`) render cleanly on desktop and mobile with zero console/network errors.
3. Registration, login, profile edit, logout, and `/api/auth/me` (`401` when signed out) all behave properly.
4. Google Sign-In works end-to-end against live `GOOGLE_CLIENT_ID` (once configured), including `409 ACCOUNT_LINK_REQUIRED` on unlinked email collision.
5. Start Case 0427, inspect exhibit, question witness (verify `aiMode: "gemini"`), submit accusation (`60/60`), reveal confession, confirm XP persisted after refresh.
6. Create private co-op room, share invite link `#/hq?room=CODE`, join from a second browser/incognito session, sync flags/notes/exhibit, reconnect SSE, verify host-only close.
7. Confirm existing 64 production player rows remain intact and `Strict-Transport-Security` header is present over HTTPS.

## 9. Rollback Guidance
```bash
gcloud run revisions list --service unreliable-narrator --region asia-southeast1
gcloud run services update-traffic unreliable-narrator \
  --region asia-southeast1 \
  --to-revisions <PREVIOUS_HEALTHY_REVISION>=100
```
For database recovery, restore from the pre-migration Neon branch snapshot (never drop/truncate live `production`). Local rollback from PostgreSQL back to SQLite only requires restoring the saved `.env` backup (`DB_PROVIDER=sqlite`) and keeping `server/data/runtime/unreliable_narrator.sqlite` intact.
