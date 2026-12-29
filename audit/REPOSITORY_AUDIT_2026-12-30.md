# ZenAgentic Repository Audit

**Audit date:** 2026-12-30  
**Repository:** [dialectik144/ZenAgentic](https://github.com/dialectik144/ZenAgentic)  
**Audited ref:** **master** at **dd41522d8c2c130fea80e2e39eafa63237a4cf40**  
**Scope:** Static review of current source, tests, handoff/audit documentation, and the latest GitHub Actions run. This report is documentation only; no application code or tests were changed or run for this audit.

## Summary

Three actionable findings remain:

1. **Node 24 Windows CI is red** on the conversation ordering test. The failure is real; the suspected timestamp-tie cause is an inference and needs confirmation.
2. **Playbook and toolbox path checks do not resolve symlinks.** A path that passes the lexical “inside this directory” check can still point outside the configured directory and be read into task context.
3. **The Chat composer remains a single horizontal row on narrow screens.** Current markup and CSS retain the layout implicated by the older mobile audit; current visual rendering was not available to recheck.

The current CONTINUATION.md header is stale against the live branch and latest CI result. The older UX audit is explicitly dated to an earlier commit; its M1 OpenCode false-Ready finding is fixed in current code and should be treated as historical.

## Prioritised findings

### P1 — Windows Node 24 CI failure: conversation ordering assertion

**Type:** Verified failing check; root cause inferred  
**Area:** Conversation store test  
**Evidence:** GitHub Actions [run 52602764274](https://github.com/dialectik144/ZenAgentic/actions/runs/52602764274), on **dd41522**

The run completed with **5 of 6 jobs passing**. Only **windows-latest × Node 24** failed. Checkout, npm ci, and typecheck passed; npm test failed at “ConversationStore creates, lists, appends and reads conversations,” at [test/store.test.ts:37-40](../test/store.test.ts#L37-L40). The assertion expects the newly created second conversation to be first (“most recently updated first”); the test log shows 145 passed and 1 failed. npm run build was skipped because the test step failed. The workflow has no artifact-upload step, so this is a test failure, not an artifact problem.

The store records timestamps with Date.toISOString() and orders by updated_at DESC, created_at DESC ([src/store.ts:1335-1358](../src/store.ts#L1335-L1358), [src/store.ts:1422-1429](../src/store.ts#L1422-L1429)). **Likely explanation, not proven by the logs:** rapid operations can receive equal millisecond timestamps; SQL then has no final tie-breaker, while the test assumes a strict order. The log does not print the two records’ timestamps, so confirm them before calling this the cause.

**Smallest likely fix:** make equal-timestamp ordering deterministic (for example, add a stable creation-order tie-breaker) and make the test explicitly cover tied timestamps or use a controlled clock. If product semantics require strict “last activity” ordering even when the wall clock does not advance, use a monotonic activity sequence rather than relying on timestamp resolution alone.

Node.js 20 deprecation and punycode notices are warnings; the setup steps succeeded and they do not explain this failure. Ubuntu Node 22/24/26 and Windows Node 22/26 passed in this run.

### P1 — Symlinks can bypass playbook/toolbox directory containment

**Type:** Source-verified boundary defect  
**Area:** Private playbook loading and referenced workspace files  
**Evidence:** [src/playbooks.ts:110-124](../src/playbooks.ts#L110-L124), [src/playbooks.ts:219-240](../src/playbooks.ts#L219-L240), [test/playbooks.test.ts:147-168](../test/playbooks.test.ts#L147-L168)

resolveInside() checks only the normalized path string. statSync() follows symlinks, and the later readFileSync() reads the resolved path. Therefore, a Markdown symlink located under the configured playbook directory, or a toolbox reference under the workspace that is a symlink, can resolve to a file outside that root and be read into task context. This requires a symlink and an ID/reference that reaches it; the review did not establish a remote unauthenticated exploit path.

Existing tests cover lexical traversal and external URLs, but not symlink escapes. The UX audit already notes that resolvePlaybookPath lacks realpathSync; this remains true in the live source.

**Recommended fix:** resolve the base and candidate with realpathSync (or an equivalent canonical-path check), then enforce containment on the canonical target before reading. Add fixtures for both playbook-file and toolbox-file symlink escapes, confirming outside content is never returned. Keep handling explicit when symlink creation is unavailable on a test platform.

### P2 — Mobile Chat composer has no narrow-screen layout adaptation

**Type:** Source-verified layout risk; current rendering unverified  
**Area:** Chat  
**Evidence:** [public/app.js:1801-1807](../public/app.js#L1801-L1807), [public/styles.css:1320-1335](../public/styles.css#L1320-L1335), responsive rules at [public/styles.css:1836-1895](../public/styles.css#L1836-L1895)

The image attachment label, image chip, textarea, and Send button remain in one flex row. The mobile media rules only reduce composer padding; they do not wrap or move attachment controls and do not set a minimum usable width for the textarea. The earlier UX audit recorded a very narrow textarea at 390px. That is historical visual evidence; this audit did not run a browser, so the exact current rendered width is **unverified**.

**Recommended fix:** at the mobile breakpoint, place the attachment/preview controls on a compact second row and give the textarea the full available width. Verify at 390×844 and desktop widths, including long image names and keyboard focus.

## Documentation reconciliation

- [CONTINUATION.md:5-18](../CONTINUATION.md#L5-L18) still presents d4fa5cf / CI run 52599372480 as the latest pushed state and describes the M1 fix as local-only. Live master is dd41522; the latest run on it is 52602764274, with the Node 24 failure above. Reconcile the current-state header and keep dated historical entries labelled as history.
- [UX_MASTER_AUDIT.md](../UX_MASTER_AUDIT.md) is an earlier audit, targeted at 6ecfb1e. Its M1 false-Ready issue is no longer current: [public/app.js:927-930](../public/app.js#L927-L930) now requires a successful lastState === "available" check before setting codingReady. Preserve that as a fixed finding rather than reopening it.
- Windows CI passing is not equivalent to a physical Windows 11 smoke test. The latest CI run does not verify desktop browser rendering, touch behavior, screen-reader behavior, or a live Windows OpenCode/MCP session.

## Verified strengths and scope boundaries

- Current code distinguishes enabled-but-unchecked OpenCode from verified readiness.
- The existing suite exercises local/fake-provider flows; the latest CI result gives cross-platform evidence, with the single Node 24 Windows failure reported above.
- The existing UX audit already labels MCP manual calls, routing preview, and direct Coding Agent/profile-memory bridging as integration gaps or future work. This audit does not reclassify those known boundaries as regressions.
- No local browser, running app, physical Windows device, live OpenCode service, or live inference provider was exercised. No paid model call was made. No application tests were run during this audit.

## Suggested order

1. Inspect timestamps and fix the Node 24 conversation-ordering failure; verify with the existing test and a fresh CI run.
2. Close the symlink containment gap with regression tests.
3. Rework and visually verify the mobile Chat composer.
4. Refresh the continuation document’s current-state header after the above results are known.
