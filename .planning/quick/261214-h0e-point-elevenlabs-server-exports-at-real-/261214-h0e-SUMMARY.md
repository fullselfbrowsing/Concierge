---
phase: quick-261214-h0e
plan: 01
status: complete
subsystem: concierge-realtime exports
tags: [exports, conditions, edge-runtime, cloudflare-workers, nextjs-edge, sveltekit, elevenlabs, release-compatibility]
requirements: [QUICK-261214-h0e]
dependency_graph:
  requires: []
  provides:
    - "Edge-runtime conditions (workerd, worker, edge-light) ordered before the browser guard on ./elevenlabs/tts and ./elevenlabs/agents-server"
    - "pnpm-test regression: manifest key order + spawned-node resolution under four real condition sets"
    - "Archive-level regression in runOpenAIRealtimeCell via EDGE_RUNTIME_CONDITIONS"
  affects:
    - packages/concierge-realtime/package.json
    - scripts/release/compatibility.mjs
tech_stack:
  added: []
  patterns:
    - "Probe export resolution with full bundler condition SETS (always including browser), never a lone server condition"
    - "Exact-message assert via node:assert/strict throws(fn, { message }) rather than anchored regexes"
key_files:
  created: []
  modified:
    - packages/concierge-realtime/package.json
    - packages/concierge-realtime/test/export-surface.test.ts
    - scripts/release/compatibility.mjs
decisions:
  - "Order is types, workerd, worker, edge-light, browser, default. browser must follow every server-runtime condition because resolvers take the first matching key."
  - "Accepted T-h0e-02: a webpack target webworker client build now gets the real helper. The stub guards against developer error, not a secret boundary, and edge server runtimes are a declared target."
  - "No changeset: the ElevenLabs subpaths are unreleased v0.5 surface already covered by .changeset/shared-realtime-voice.md."
  - "Core's ./ai-sdk/server export has the same browser-stub pattern and was intentionally left unchanged (out of scope)."
metrics:
  duration: "~2 min"
  started: "2026-12-14T18:19:12Z"
  completed: "2026-12-14T18:20:59Z"
  tasks: 2
  commits: 3
  files_modified: 3
---

# Quick 261214-h0e: Point ElevenLabs server exports at real implementations on edge runtimes Summary

`./elevenlabs/tts` and `./elevenlabs/agents-server` now list `workerd`, `worker` and `edge-light` ahead of the `browser` guard. As a result, `createElevenLabsTts` and `createElevenLabsConversationToken` resolve to their real implementations under the Wrangler, SvelteKit Cloudflare adapter and Next.js edge condition sets. Client bundles that resolve with `browser` alone still fail closed to `server-unavailable.js`.

## Tasks

| Task | Name | Commit(s) | Files |
| ---- | ---- | --------- | ----- |
| 1 | Order edge-runtime conditions ahead of the browser guard (TDD) | `8567433` (RED), `5d73916` (GREEN) | packages/concierge-realtime/test/export-surface.test.ts, packages/concierge-realtime/package.json |
| 2 | Certify edge-runtime resolution from packed archives | `6dddf1f` | scripts/release/compatibility.mjs |

## Before / After Probe Output

The probes ran from `packages/concierge-realtime` (the package self-resolves its own name there) on Node v24.14.1, with `NODE_OPTIONS` unset. Each probe calls `createElevenLabsTts({ apiKey: "", voiceId: "", modelId: "" })` and `createElevenLabsConversationToken({ agentId: "", apiKey: "" })` and prints both thrown messages.

| Condition set | Before (3dddefb) | After (5d73916) |
| ------------- | ---------------- | --------------- |
| Wrangler `workerd worker browser` | STUB: "Create the ElevenLabs synthesizer on the server." / "Mint the ElevenLabs conversation token on the server." | REAL: "ElevenLabs synthesis requires an API key, voice ID, and model ID." / "Configure an ElevenLabs agent and server API key." |
| SvelteKit Cloudflare `worker browser` | STUB (same as above) | REAL (same as above) |
| Next.js edge `edge-light worker browser` | STUB (same as above) | REAL (same as above) |
| Client bundle `browser` | STUB | STUB (unchanged, fail-closed preserved) |
| Plain Node (no conditions) | REAL | REAL |
| `worker` alone | REAL | REAL |
| `workerd` alone | REAL | REAL |
| `edge-light` alone | REAL | REAL |

## Why worker-only probes were rejected as non-regressions

Node turns on only the conditions it is given. With a lone `--conditions=worker`, `workerd` or `edge-light`, `browser` is never active, so resolution falls through to `default`. The real helper loads even with the buggy manifest, as the last three "Before" rows show. A probe like that passes before and after the fix and proves nothing. Real edge bundlers turn on `browser` alongside their own conditions, so every regression row in the unit test, and in `EDGE_RUNTIME_CONDITIONS` in the compatibility cell, uses the full real-world set with `browser` included. `selfTest()` now asserts that every row ends in `browser`.

## TDD Gate Compliance

- RED `8567433` (`test: ...`): the shape test and the three edge-set rows failed. The client-bundle row passed. This matches the plan's RED expectation (4 failed, 6 passed).
- GREEN `5d73916` (`fix: ...`): all 10 export-surface tests pass. There was no refactor commit because none was needed.

## Verification Commands and Results

| # | Command | Result |
| - | ------- | ------ |
| 1 | `pnpm --filter @full-self-browsing/concierge-realtime build` | PASS: attw "No problems found", publint "No issues found" |
| 2 | `pnpm exec vitest run --project realtime --project realtime-dom` | PASS: 13 files, 101 tests |
| 3 | `node scripts/release/check.mjs source` | PASS: `{"status":"passed","mode":"source",...}` |
| 4 | `node scripts/release/compatibility.mjs self-test` | PASS, including the new edge-runtime table assertion |
| 5 | `node --check scripts/release/compatibility.mjs` | PASS |
| 6 | Direct probes (Wrangler, SvelteKit CF, Next edge, browser-only) | PASS: real messages under all 3 edge sets, stub under browser-only |
| 7 | `git diff --quiet -- packages/concierge/package.json` | PASS: core untouched |
| 8 | Task 2 grep checks (table referenced 5x outside comments, exact messages present, browser run retained) | PASS |
| 9 | Dry run of the cell's exact eval source under each set (self-resolved) | PASS under 3 edge sets. FAILS under browser-only as intended, which shows the cell would have caught the defect |
| 10 | `pnpm test` (full workspace) | PASS: 73 files, 774 tests |

`compatibility.mjs certify` was not run locally because it needs packed archives and network installs. It runs in CI.

## Deviations from Plan

None. The plan was executed exactly as written.

Note: neither `prettier` nor `oxlint` is installed in the workspace (`pnpm exec` reports "Command not found"), so no format or lint gate could run on the edited files. The new code follows the existing two-space style of the surrounding code.

## Threat Model Disposition

- T-h0e-01 (mitigate): `browser` still points at `server-unavailable.js`. The export-surface client-bundle row and the retained compatibility browser run both assert the stub.
- T-h0e-02 (accept): as planned.
- T-h0e-03 (mitigate): the exact key order is pinned in the export-surface test, and archive-level resolution is certified per edge set.
- T-h0e-04 (mitigate): fixed, and guarded in both the unit tests and the compatibility cell.

## Follow-up (out of scope, candidate todo)

Core's `./ai-sdk/server` export in `packages/concierge/package.json` has the same pre-existing pattern: a `browser` condition pointing at a server-unavailable stub, with no `workerd` / `worker` / `edge-light` conditions ahead of it. It probably resolves to the stub on Cloudflare Workers, the SvelteKit Cloudflare adapter and Next.js edge in the same way. Per the plan it was intentionally left byte-for-byte unchanged, verified with `git diff --quiet`. A follow-up should apply the same ordering and add matching regressions. Note that `scripts/release/check.mjs` asserts core's exact export key list and the `./ai-sdk/server` browser guard, so that change will also need a `check.mjs` update.

## Known Stubs

None. `server-unavailable.js` is an intentional fail-closed guard for client bundles, not a data stub.

## Self-Check: PASSED

- FOUND: packages/concierge-realtime/package.json (contains `"workerd": "./dist/elevenlabs/tts.js"` and `"edge-light": "./dist/elevenlabs/agents-server.js"`)
- FOUND: packages/concierge-realtime/test/export-surface.test.ts (contains `edge-light`)
- FOUND: scripts/release/compatibility.mjs (contains `EDGE_RUNTIME_CONDITIONS`)
- FOUND: commit 8567433
- FOUND: commit 5d73916
- FOUND: commit 6dddf1f
