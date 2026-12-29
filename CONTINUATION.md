# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** `e6d4ada` (`Document Windows readiness and local inference benchmark framework`) — the distributed-execution milestone below is committed on top of it (see `git log`); **nothing new pushed** (approval required; local was already ahead of `origin/master`).
- **Working tree:** clean after the distributed-execution commit.
- **Running process:** older ZenAgentic build still running on `http://127.0.0.1:3000` (left untouched; verified healthy during smoke checks). Latest build is in `dist/` and activates on next `npm start`.

## Actual validation results (this environment)

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3.
- `npm run typecheck` → exit 0
- `npm test` → **65 tests, 65 pass, 0 fail**
  - Previous 58 tests preserved and passing (schema-version assertions updated 3→4; routing fixture gained `locationClass: null`; no behavioural regressions).
  - New `test/distributed.test.ts` (7 tests): enrolment registration pending→approved, wrong-token/revoked rejection, hashed-token secrecy in list/export, echo execution, idempotent deduplication, capability scoping + pool leasing, worker-local inference, workspace confinement incl. secret refusal, privacy/data-class/budget gating (402), cancellation propagation, worker timeout, lease-expiry → `uncertain` with explicit bounded requeue (no silent rerun), `maxAttempts` bound, private-remote routing classes + readiness latency, dashboard device state, and a spawned standalone `worker-cli` process completing a task end-to-end over loopback.
- `npm run build` → exit 0; `node --check public/app.js` → OK.
- `node dist/src/worker-cli.js` without env → exit 2 with setup guidance (no crash).
- Disposable-port smoke (temp `DATA_DIR`, cleaned up): `/api/health` healthy, `/api/workers` returned empty registry with zeroed counts; the live `127.0.0.1:3000` server remained healthy and untouched.
- No real secrets in the diff (test-only fixture strings in `test/distributed.test.ts` only).

## Distributed execution (implemented this milestone — milestone 8)

- **Workers:** registry with admin-create (active) or enrolment-token self-registration (`ZENAGENTIC_WORKER_ENROLMENT_TOKEN`, created `pending` until approved); random 32-byte tokens shown once, stored only as SHA-256 hashes, never exported; revocation immediate. Heartbeats report resources/last-seen/measured latency; capabilities are admin-only (workers cannot expand their own permissions). Worker-auth routes are exempt from the single-user Mission Control token but keep Host/origin guards; every lease re-checks capability, assignment, data class and concurrency.
- **Reference worker:** `src/worker.ts` + `npm run worker` (`src/worker-cli.ts`). Fixed task kinds only (`echo`, `workspace-list`, `workspace-read` confined to worker-configured roots with secret/symlink refusal, `inference` via the worker's own OpenAI-compatible endpoint). No arbitrary remote shell. Bounded exponential backoff (1s→30s).
- **Remote tasks:** persistent IDs + idempotency keys, leased execution with persisted events/progress, cancellation propagation, worker-enforced timeouts, shared-budget reservation at submission (402 semantics incl. unknown-cost blocking), untrusted result/evidence recording (`remote-worker` usage source). Disconnect semantics: never-started leases safely requeue; started tasks become `uncertain` and are **never silently rerun** — explicit operator requeue (bounded by `maxAttempts`, audited) or mark-failed. Evidence survives worker loss and JSON export (workers excluded from exports by design; re-register after restore). Schema v4.
- **Remote inference:** provider/model **location classes** (`local` / `private-remote` / `public-cloud`, explicit override or derived from runtime/category). `localOnly`/`privacyRestricted` routing and chat admit only `local` (private-remote excluded, fallbacks included); `allowPrivateRemote` opts into private-remote; `GET /api/providers/:id/readiness` reports location class, connection/model state and measured latency without spending tokens. Remote is never assumed cheaper/faster — ranking uses measured observations.
- **Privacy:** local-only/privacy-restricted project tasks cannot link to remote tasks; `containsPrivateData` requires explicit `allowRemoteData` and a worker authorised for `private-project`.
- **Mission Control:** new **Devices** view (worker table with status/online/capabilities/network/heartbeat latency/resources, create + approve + revoke, remote-task placement with payload/idempotency/budget/private-data controls, cancel/events/requeue/mark-failed), dashboard device summary tile, relationship-graph worker/remote-task nodes. UI rendering remains **Unverified** (no headless browser); backing APIs are tested.
- **Docs:** new `docs/DISTRIBUTED.md` (architecture boundaries, Tailscale private-networking profile — no Funnel, no firewall changes, membership ≠ permission — worker protocol, Hostinger VPS orchestration-only profile with sizing/env/backup/upgrade/rollback, verification status). ARCHITECTURE §1b/§3.8, ROADMAP milestone 8, INTEGRATIONS, README updated equivalently.
- **Evidence honesty:** all distributed verification is **local** (disposable worker processes over loopback HTTP, shortened 1.2s real leases for expiry). No Tailscale/VPS/GPU deployment has been tested; that remains **Blocked** on user-provisioned infrastructure + explicit approval. Simulated vs real is distinguished in `docs/DISTRIBUTED.md` §8.

## Windows compatibility status (unchanged)

- **Prepared but not physically validated.** Node built-ins only; `node:path` throughout; `src/platform.ts` isolates platform differences; CI workflow exists but has not executed (commits unpushed). Physical Windows 11 execution remains **unverified**.

## Migration readiness (unchanged)

- `docs/SETUP.md` Android/Termux → Windows 11 procedure and `docs/LOCAL_INFERENCE.md` remain current; distributed additions are additive (schema v4 migrates in place; older exports still import).

## Remaining blockers / limitations

- No Windows 11 hardware/CI run; no real Tailscale/VPS/GPU deployment tested (blocked on approval + infrastructure). No local inference server/model in this workspace; real benchmark numbers unavailable.
- Verification execution (`POST /api/verify`) remains unimplemented (policies/consent only).
- MCP/plugin/local-executable runtime execution remains unimplemented (registry/discovery/test only).
- External calendar integrations remain unimplemented.
- Full interrupted-task recovery UI for local OpenCode tasks and routing-rule-driven automatic dispatch remain planned.
- Live cloud Chat inference blocked on user API key; Coding Agent live path uses authenticated OpenCode free model.
- Visual browser testing unavailable (no headless browser); Devices view rendering unverified.
- SQLite backups contain worker token *hashes* (treat backup files as sensitive; JSON exports exclude workers entirely).

## Exact next implementation task

With explicit approval: provision a throwaway private deployment (Tailscale tailnet or LAN) with one worker host (+ optional GPU inference endpoint), register it via the Devices view/enrolment flow, run `npm run worker`, and verify a remote task end-to-end including disconnect→`uncertain`→requeue over the real private network; then push local commits and observe the Windows CI run. In parallel (no infrastructure needed): milestone 4 (`POST /api/verify` writer–checker execution) using `verification_policies` and privacy-filtered memory context.
