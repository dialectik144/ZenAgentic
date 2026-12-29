# ZenAgentic Distributed Execution

Optional private networking, remote workers and remote GPU inference — without
giving up local-first operation. ZenAgentic remains fully useful with every
remote service disconnected; nothing in this document requires a VPS, a VPN
account, or any paid infrastructure, and **no infrastructure is provisioned by
this project**. Remote deployment over a real network is **not yet verified**;
the protocol is verified locally with disposable worker processes
(`test/distributed.test.ts`).

## 1. Architecture boundaries

```
┌──────────────────────── Mission Control (this server) ───────────────────────┐
│ Browser UI (Devices view)                                                    │
│ SQLite: registries, projects/tasks, workers, remote tasks + events, usage    │
│ Orchestration: routing, budgets, approvals, reconciliation                   │
└───────┬──────────────────┬──────────────────────┬──────────────────┬─────────┘
        │ per-worker token │ provider API key     │ OpenCode loopback│
        ▼                  ▼                      ▼                  │
┌───────────────┐  ┌──────────────────┐  ┌────────────────┐  (local only)
│ Remote worker │  │ Inference        │  │ OpenCode       │
│ (npm run      │  │ endpoints:       │  │ coding runtime │
│  worker)      │  │ local / private- │  │ (unchanged)    │
│ - echo        │  │ remote / cloud   │  └────────────────┘
│ - workspace   │  └──────────────────┘
│ - inference   │        ▲ GPU workers often run their
└───────────────┘        │ own inference endpoint locally
        └────────────────┘ (worker calls it; MC never sees its key)
```

- **Mission Control** is the only store of truth (one SQLite file, no second
  database). Workers and inference endpoints are configured locations, not
  authorities.
- **Execution location is explicit and configurable per task**: local
  (OpenCode/chat on this host), a named remote worker, or a worker pool
  (any authorised worker advertising the capability).
- OpenCode remains a supported coding runtime exactly as before; remote
  workers are an additional, narrower execution surface (no arbitrary shell).

## 2. Private networking (Tailscale profile)

ZenAgentic does **not** manage VPNs, firewalls or public exposure. The
recommended profile is [Tailscale](https://tailscale.com) (WireGuard-based,
MagicDNS names like `desktop.tailnet.ts.net`):

1. Install Tailscale on Mission Control host and each worker/GPU device; join
   them to your tailnet. This creates encrypted device-to-device paths.
2. **Never use Tailscale Funnel** (public internet exposure). To reach a
   loopback-bound Mission Control from another tailnet device, either:
   - run the worker on the same host (loopback), or
   - expose the server inside the tailnet only, e.g. `tailscale serve`
     (tailnet-scoped HTTPS proxy to `http://127.0.0.1:3000`), or
   - bind `HOST` to the tailnet IP with `ALLOW_NON_LOOPBACK=true` **and**
     `ZENAGENTIC_AUTH_TOKEN` set (worker tokens are still required per worker).
3. Restrict with tailnet ACLs/grants so only your devices can reach the port.
4. Record the advertised MagicDNS name/IP in the worker's **Network address**
   field (Devices view or registration). It is display/health information
   only: **private-network membership alone grants no application permission**.
   Every worker-call still requires its per-worker token, and every provider
   call its own configured key. Revoke a device in both places (tailnet admin
   *and* Devices → Revoke) when retiring it.

An equivalent private network (WireGuard, LAN segment, SSH tunnel loopback)
works the same way: the worker's `ZENAGENTIC_URL` is any URL that reaches
Mission Control over that private path. ZenAgentic never changes firewall
settings and never assumes reachability means trust.

Connection health: heartbeat round-trip latency and last-seen time are shown
per worker in the Devices view and `/api/workers`; a worker is "online" only
when active and seen within 90 seconds. Provider readiness (including
measured latency) is at `GET /api/providers/:id/readiness`.

## 3. Remote worker protocol

Implemented in `src/worker.ts` (library) and `src/worker-cli.ts`
(`npm run worker`). Verified locally by `test/distributed.test.ts`,
including a spawned CLI worker process.

### Registration and identity

Two paths, both create a worker with a random 32-byte token; **only its
SHA-256 hash is stored**, and the token is returned once:

- **Admin-created** (Devices view → *Register a worker*, or
  `POST /api/workers`): immediately `active`.
- **Self-registration** (`POST /api/workers/register`, header
  `x-zenagentic-enrolment-token: $ZENAGENTIC_WORKER_ENROLMENT_TOKEN`):
  created `pending`; it cannot lease tasks until an admin approves it
  (Devices → *Approve* or `PATCH /api/workers/:id {"status":"active"}`).
  Disabled (503) when the enrolment token env var is unset.

Worker-authenticated endpoints take `Authorization: Bearer <worker-token>`
(or `X-ZenAgentic-Worker-Token`). Unknown/revoked tokens get 401. Revocation
(`POST /api/workers/:id/revoke`) cuts access immediately, including for
in-flight leases (their next event/result is rejected; the task reconciles to
`uncertain` on lease expiry).

A worker **cannot expand its own permissions**: heartbeats may report
resources/network info but never capabilities; capability changes are
admin-only (`PATCH`). Capabilities are the fixed task kinds it may lease:

| Kind | Meaning | Scope |
| --- | --- | --- |
| `echo` | Return payload text | none (connectivity check) |
| `workspace-list` | List names in a directory | worker's configured roots only |
| `workspace-read` | Read a text file (≤64 KB returned, SHA-256 evidence) | roots only; secret basenames (`.env*`, `*.key`, `*.pem`, credentials…) refused; symlink escapes refused |
| `inference` | Chat completion via the worker's own OpenAI-compatible endpoint | worker-local endpoint + key; MC never sees the key |

There is deliberately **no arbitrary shell task kind**.

### Task lifecycle and reliability

States: `queued → leased → running → completed | failed | cancelled |
timed_out`, plus `uncertain` (see below).

- **Submission** (`POST /api/remote-tasks`, admin): validates kind, assigned
  worker capability, linked project-task privacy flags, private-data consent
  (§5), and shared budget (§6). `idempotencyKey` makes resubmission return
  the existing task instead of creating a duplicate.
- **Leasing**: workers poll (`POST /api/workers/:id/tasks/lease`, normally via
  `npm run worker`). Mission Control leases the oldest eligible queued task —
  capability advertised, explicit assignment honoured, concurrency cap
  (`maxConcurrency`) respected — for `ZENAGENTIC_WORKER_LEASE_MS`
  (default 60 s). Attempts increment per lease.
- **Events/progress**: workers report events (`.../events`); each event renews
  the lease and is persisted (`remote_task_events`, visible in Devices →
  *Events* and `GET /api/remote-tasks/:id`).
- **Cancellation**: admin cancel sets `cancelRequested`; queued tasks cancel
  immediately, running workers observe it via cancel-check polling and report
  `cancelled`. Timeout: the worker aborts after `timeoutMs` and reports
  `timed_out`.
- **Results/evidence**: one terminal result per task (`.../result`, ≤200 KB
  result/evidence). Results are stored and shown as **untrusted worker data**
  (`evidence.untrusted: true`); they can never grant permissions or act as
  instructions.
- **Disconnects**: on lease expiry, a task that never reported *started* is
  safely requeued (the reference worker reports `started` before executing).
  A task that **was started** becomes `uncertain` — it is **never silently
  rerun**, because it may have partially executed. An operator reconciles it
  explicitly in the Devices view: *Requeue* (bounded by `maxAttempts`,
  recorded as an explicit decision, previous outcome noted as unknown) or
  *Mark failed*. Task history/evidence is preserved throughout, including in
  JSON export.
- **Worker exit/reconnect**: `npm run worker` loops with bounded exponential
  backoff (1 s → 30 s cap, reset on success) until SIGINT/SIGTERM. A
  reconnected worker simply resumes leasing new tasks; uncertain tasks still
  need explicit reconciliation.

### Worker configuration (worker machine)

```sh
ZENAGENTIC_URL=http://127.0.0.1:3000            # or https://… via tailscale serve
ZENAGENTIC_WORKER_ID=<id from registration>
ZENAGENTIC_WORKER_TOKEN=<token shown once>
WORKER_WORKSPACE_ROOTS=/srv/work                # ; or , separated; enables workspace tasks
WORKER_INFERENCE_BASE_URL=http://127.0.0.1:8080/v1   # optional, on/near worker
WORKER_INFERENCE_MODEL=…
WORKER_INFERENCE_API_KEY=…                      # stays on the worker
npm run worker
```

## 4. Remote model inference

Providers already support any OpenAI-compatible (or Anthropic) base URL.
What changed is the explicit **location class** of every provider/model:

| Location class | Meaning | Derived from |
| --- | --- | --- |
| `local` | This device / loopback servers | local category, local runtime |
| `private-remote` | Authorised private endpoint (LAN, Tailscale, self-hosted GPU) | `lan`/`self-hosted-gpu` runtime, or explicit `locationClass` |
| `public-cloud` | Public hosted APIs | cloud category / cloud runtime |

Set it explicitly when registering a custom provider
(`locationClass: "private-remote"`) or via its runtime. Routing
(`POST /api/routing/select`, chat `routeTaskType`) now gates on it:

- `localOnly` / `privacyRestricted` (and the matching strategies) accept
  **only** `local` — private-remote endpoints are excluded, including as
  fallbacks. Chat enforces the same check before any request is sent.
- `allowPrivateRemote: true` (requirement) additionally permits
  `private-remote` candidates; `allowPrivateRemote: false` excludes them.
  Neither setting admits public-cloud into a privacy-restricted task.
- Cost/latency ranking uses **measured** usage observations; remote is never
  assumed cheaper or faster. `GET /api/providers/:id/readiness` reports
  connected/authenticated/model-available plus measured check latency and
  the location class, without spending inference tokens (`inferenceReady`
  stays false until a real Test Prompt reply).

GPU inference belongs on GPU hosts (a worker's local endpoint, a LAN GPU box,
or a rented GPU service reachable privately). Orchestration stays lightweight
and separate (§7).

## 5. Privacy and authorisation rules for remote tasks

- A project task flagged `localOnly`/`privacyRestricted` can never be linked
  to a remote task (HTTP 400); flags inherit to delegated children as before.
- A payload flagged `containsPrivateData` requires explicit
  `allowRemoteData: true` at submission, *and* the executing worker must be
  authorised for the `private-project` data class (admin-set at registration).
  Pool leasing re-checks both conditions.
- Per-worker tokens are scoped credentials: a token leases only tasks for
  that worker identity, within its advertised capabilities and concurrency.
  Workers get no Mission Control token, no provider keys (except their own
  inference key), and no access to the Mission Control host filesystem.
- All worker traffic is over the configured transport; with Tailscale this is
  WireGuard-encrypted. ZenAgentic itself is plain HTTP on loopback by default.
  Never expose it publicly; see the least-privilege checklist in
  `docs/INTEGRATIONS.md`.

## 6. Budget and audit

Remote-task submission participates in the same shared budget as chat/coding:
`estimatedCostUsd` is reserved against the aggregate/per-task spending limits
(HTTP 402 when exceeded); unknown cost blocks submission while a limit is
active. The reservation is held until the task reaches a terminal state.
Worker-reported token/cost usage is recorded under source `remote-worker`
(as *reported*, flagged in audit events as worker self-report — treat it as
untrusted and reconcile against provider invoices where it matters).

Every registration, approval, revocation, lease, event, cancellation,
requeue and failure is persisted (`remote_task_events`, inbox notifications)
and survives worker outages. Secrets (worker tokens, enrolment token,
provider keys) never appear in APIs, exports, logs or the UI; exports include
remote-task evidence but **exclude worker registrations** — re-register
workers after a restore (documented behaviour, not data loss).

## 7. Hostinger VPS profile (optional, not provisioned)

A small VPS is suitable **only for lightweight orchestration** (Mission
Control + worker protocol + registry). It cannot efficiently host large AI
models; keep GPU inference on GPU hardware and register it as a
`private-remote` provider/worker. **Do not provision or purchase anything
from this document without explicit approval.**

- **Sizing estimate:** 1–2 vCPU, 2–4 GB RAM, 20–40 GB disk is ample for
  Mission Control + SQLite at single-user scale. Node ≥ 22.13.0 only; no
  other runtime services required.
- **Layout:** app in `/opt/zenagentic`, data (`DATA_DIR`) on the persistent
  disk, `.env` beside it with `chmod 600`, owned by a dedicated user.
  Bind `127.0.0.1`; reach it via Tailscale (`tailscale serve` or tailnet IP +
  `ALLOW_NON_LOOPBACK=true` + `ZENAGENTIC_AUTH_TOKEN`). Never open the port
  to the public internet; do not alter provider firewall rules from the app.
- **Process supervision:** a `systemd` unit running
  `node dist/src/server.js` with `Restart=on-failure`, or the documented
  Termux/Windows equivalents for non-VPS hosts. Health: `GET /api/health`.
- **Environment (orchestrator):** `HOST`, `PORT`, `DATA_DIR`,
  `ZENAGENTIC_AUTH_TOKEN`, `ZENAGENTIC_WORKER_ENROLMENT_TOKEN`,
  `ZENAGENTIC_WORKER_LEASE_MS`, provider keys by env var name only.
- **Backup/recovery:** scheduled `GET /api/backup` (consistent SQLite
  snapshot) or offline `VACUUM INTO`, copied encrypted off-box; JSON export
  as a second channel. Restore per `docs/SETUP.md`; re-register workers
  afterwards (tokens are never in backups' JSON exports — note a raw SQLite
  backup *does* contain worker token hashes and must be handled as sensitive).
- **Upgrade:** pull/build, `npm run typecheck && npm test`, back up first,
  restart the service, verify `/api/health` and Devices view. Schema
  migrations run automatically on open (currently v6); downgrading below a
  migrated schema is refused — restore the pre-upgrade backup to roll back.
- **Monitoring:** health endpoint + Devices view (worker online/latency,
  uncertain tasks), `GET /api/usage` for spend, inbox for failures. Alert on
  `uncertain` remote tasks — they need a human decision by design.

## 8. Verification status

| Claim | Status |
| --- | --- |
| Worker registration/approval/revocation, auth rejection, hashed tokens | **Tested locally** (`test/distributed.test.ts`) |
| Scoped leasing (capability, assignment, data class), concurrency | **Tested locally** |
| Event persistence, cancellation, timeout | **Tested locally** |
| Lease expiry → `uncertain`, explicit bounded requeue, no silent rerun | **Tested locally** |
| Privacy-restricted blocking, private-data consent, budget 402 | **Tested locally** |
| Private-remote routing classes + readiness latency | **Tested locally** (fake upstream) |
| Standalone `npm run worker` CLI process end-to-end | **Tested locally** (spawned process, loopback) |
| Real Tailscale/VPS/GPU deployment | **Blocked** — requires user-provisioned infrastructure and explicit approval |
| Simulated conditions | Lease expiry is exercised with a shortened real lease (1.2 s) over loopback HTTP; no network-condition simulation beyond that |

ZenAgentic must remain useful, secure and operational when every optional
remote service is disconnected — local chat, OpenCode coding, memory,
projects and budgets are unaffected by worker/provider outages.
