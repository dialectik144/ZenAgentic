# AGENTS.md

Permanent instructions for coding agents working on ZenAgentic.

**Start by reading [CONTINUATION.md](CONTINUATION.md)** for the verified current state, branch/commit, test results, limitations and next task. [ROADMAP.md](ROADMAP.md) defines intended milestones and acceptance criteria; CONTINUATION.md records what is verified as implemented. Then read only the sections you need:

- [ARCHITECTURE.md](ARCHITECTURE.md) — system boundaries, registries, data model, invariants, accepted decisions. §1b is the single authoritative capability matrix (implemented / tested / simulated / unverified / planned / blocked).
- [ROADMAP.md](ROADMAP.md) — ordered milestones, dependencies and acceptance criteria.
- [README.md](README.md) — product overview, current capabilities, quick start.
- [docs/SETUP.md](docs/SETUP.md) — Android/Termux, Windows, backup, restore, migration.
- [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) — providers, OpenCode integration, plugins/MCP, future deployments.
- [docs/LOCAL_INFERENCE.md](docs/LOCAL_INFERENCE.md) — Windows readiness, local inference planning and the benchmark framework.

## Permanent engineering rules

- Inspect existing implementations before extending or replacing them.
- The verified repository defines the current state; the latest approved requirements define the destination.
- Preserve functioning systems and unrelated work.
- Use small, tested changes and existing abstractions where suitable.
- Protect active sessions, credentials, user data and authorised workspaces.
- Request approval before destructive changes, paid inference, infrastructure purchases, public exposure or consequential system modifications.
- Keep dependencies and resource consumption proportionate (runtime dependencies: none; Node.js built-ins only).
- Distinguish real execution, automated tests, fixtures, untested functionality and planned work — never present simulated functionality as operational.
- Use isolated workspaces for concurrent coding agents.
- Keep source, application data and credentials separate (`.env` and `data/` are gitignored).
- Maintain cross-platform application logic for Termux and Windows.
- Run relevant tests, typechecking and build validation before committing.
- Commit verified changes locally and push to `origin master` automatically when checks pass (standing user approval granted 2026-12-29). Never force-push or rewrite history; report push failures instead of hiding them.
- Update CONTINUATION.md after each milestone.

## Commands

```sh
cd ~/projects/ZenAgentic
npm run typecheck   # TypeScript type check
npm test              # build + node:test suite
npm start             # serve on http://127.0.0.1:3000 (uses data/zenagentic.db)
```

Requires Node.js >= 22.13.0 (built-in `node:sqlite`). No runtime npm dependencies.
