---
phase: quick-261215-p8t
plan: 01
status: complete
subsystem: concierge-realtime
tags: [realtime, consent, delivery-ledger, elevenlabs, explicit-turns, barge-in]
requires: []
provides:
  - "Internal revokeAll({ retainHolding }) on RealtimeDeliveryLedgerInternal"
  - "abandonTurn(notifyProvider, cause) with local/turn/provider causes"
  - "Fresh workTail per abandoned turn with overlap-safe accept/run finally blocks"
  - "Local-catalog abort of in-flight work on a superseding transcript or typed text"
  - "Uncorrelated silent-selection origins armed only after their follow-up is sent"
affects:
  - packages/concierge-realtime
tech-stack:
  added: []
  patterns:
    - "Abandonment cause parameter decides what a turn boundary revokes"
key-files:
  created: []
  modified:
    - packages/concierge-realtime/src/delivery-ledger.ts
    - packages/concierge-realtime/src/session.ts
    - packages/concierge-realtime/test/delivery-ledger.test.ts
    - packages/concierge-realtime/test/shared-session.test.ts
    - packages/concierge-realtime/test/elevenlabs-agents.test.ts
decisions:
  - "retainHolding stays an internal ledger option; the public RealtimeDeliveryLedger type is unchanged"
  - "Only a human turn start (cause 'turn') keeps held readbacks; interrupt(), stopIntent, aborts, follow-up failures, decode/send failures and stop still revoke them"
  - "A provider interruption (cause 'provider') does not reset the explicit turn ledger; app-driven interrupt() still does"
  - "Superseded explicit-mode calls are aborted session-side via abortInFlightWork; agents.ts is untouched"
metrics:
  started: 2026-12-16T00:19:45Z
  completed: 2026-12-16T00:22:54Z
  duration: ~4 min
  tasks: 3
  files: 5
  tests_before: 118
  tests_after: 126
---

# Quick Task 261215-p8t: Fix five realtime session defects Summary

The realtime session now keeps drained readbacks across a human turn start so the next turn can still confirm them. It also keeps the app's explicit turn through a provider interruption and aborts explicit-mode tool work after the channel tells the agent that work was aborted. Silent-selection tool origins are armed only after their follow-up is sent, and work left running from an abandoned turn no longer blocks the next turn's tools. The ledger uses an internal `retainHolding` option and `abandonTurn` gets a `cause` parameter.

## Tasks

| Task | Name | Commit | Files |
| ---- | ---- | ------ | ----- |
| 1 | Keep held readbacks and the explicit turn across human/provider turn boundaries; fresh workTail per abandoned turn (fixes 1, 2, 5) | c635b32 | delivery-ledger.ts, session.ts, delivery-ledger.test.ts, shared-session.test.ts, elevenlabs-agents.test.ts |
| 2 | Abort superseded explicit-mode work; arm uncorrelated origins after their follow-up (fixes 3, 4) | 20aee5d | session.ts, shared-session.test.ts, elevenlabs-agents.test.ts |
| 3 | Full realtime verification and comment hygiene | (verification only, no commit) | none |

## What changed

**delivery-ledger.ts**
- `RealtimeDeliveryLedgerInternal` redeclares `revokeAll` with a module-local `RevokeAllOptions` type that adds `retainHolding`. The implementation skips groups with `holding` set when that option is true. The public type in `types.ts` is unchanged.

**session.ts**
- `abandonTurn(notifyProvider, cause = "local")`:
  - Resets the explicit turn ledger only when `cause !== "provider"`.
  - Passes `retainHolding: cause === "turn"` to `revokeAll`.
  - Sets `workTail = Promise.resolve()` so new runs do not queue behind abandoned ones.
- `startTurn` calls `abandonTurn(notifyProvider, "turn")`. `response.interrupted` calls `abandonTurn(false, "provider")`. Every other call site keeps the default `"local"`.
- Old and new runs can now overlap, so two guards were added:
  - `accept`'s finally clears `abortPageDispatch` only if it still equals this dispatch's `page.abort`.
  - `run`'s finally returns to `listening` only when `binding.epoch === turnEpoch`.
- `turn.transcribed` has a new `else if (localCatalog) abortInFlightWork()` branch. The `sendUserText` handle calls `abortInFlightWork()` when no typed turn is started and the catalog is local.
- The early `uncorrelatedOrigins.add(responseId)` at the start of `run` is gone. The origin is now added in the success path after its result events and `sendResponseRequest` succeed, and not when `result.stale` is true.

## Regression tests (all observed failing before their fix, passing after)

| Fix | Test | File | Failure before the fix |
| --- | ---- | ---- | ---------------------- |
| 1 (ledger unit) | keeps a readback that is waiting for attestation when revoking with retainHolding | test/delivery-ledger.test.ts | held group revoked alongside waiting |
| 1 | keeps a drained readback for attestation only across a human turn start (beginTurn) | test/shared-session.test.ts | report was `interrupted`, no attestation |
| 1 (fail-closed guard) | same it.each, (interrupt) case | test/shared-session.test.ts | passes before and after (intended) |
| 2 | keeps the app's explicit turn when the provider reports an interruption | test/elevenlabs-agents.test.ts | host never called (turn_required rejection) |
| 3 | aborts explicit-mode tool work that a new transcript supersedes | test/elevenlabs-agents.test.ts | host signal `aborted === false` |
| 3 | aborts explicit-mode tool work that a new typed text supersedes | test/elevenlabs-agents.test.ts | host signal `aborted === false` |
| 4 | does not let a reply already in progress settle a running tool batch's deferral | test/shared-session.test.ts | `tools/completed` reported right after the greeting drained |
| 5 | runs a new turn's page tool while host work from an abandoned turn is still pending | test/shared-session.test.ts | page `lookup` handler never called |

## Verification

- `pnpm exec vitest run packages/concierge-realtime` (repo root): **13 files, 126/126 tests pass** (118 pre-existing + 8 new).
- `pnpm typecheck` in packages/concierge-realtime (`tsc -p tsconfig.json` and `tsconfig.dom.json`): **clean**.
- `git diff 91d6d68 -- packages/concierge-realtime/src/types.ts packages/concierge-realtime/src/elevenlabs/agents.ts`: empty (no public type or channel change).
- `git diff 91d6d68 --numstat -- packages/concierge-realtime/test`: additions only (45/59/83 lines added, 0 removed). **No existing test was edited.**
- Added comment lines contain no references to findings, phases, plans, or task IDs. Neither commit message has a Co-Authored-By or AI attribution line.
- `git status --short` shows only the untracked quick-task directory.

## Deviations from Plan

None in behavior. Two small style choices:
- In `delivery-ledger.ts` the widened options type is a module-local `RevokeAllOptions` alias, which the internal interface and the implementation share. The plan inlined the same shape. The behavior and the public surface are unchanged, and the typecheck under `isolatedDeclarations` is clean.
- In the `sendUserText` handle, the typed-turn `startTurn` line became a braced `if/else if` so the explanatory comment sits inside the `localCatalog` branch.

## Known Stubs

None.

## Threat Flags

None. The plan's threat register covers every changed surface (T-p8t-01 through T-p8t-06). The fail-closed `interrupt` case pins T-p8t-01, and the fix 3 and fix 4 tests pin T-p8t-03 and T-p8t-04.

## Self-Check: PASSED

- FOUND: packages/concierge-realtime/src/delivery-ledger.ts (contains `retainHolding`)
- FOUND: packages/concierge-realtime/src/session.ts (contains `abandonTurn(false, "provider")`, `abandonTurn(notifyProvider, "turn")`, `else if (localCatalog)`, single `uncorrelatedOrigins.add(responseId)`)
- FOUND: packages/concierge-realtime/test/delivery-ledger.test.ts (contains `retainHolding`)
- FOUND: packages/concierge-realtime/test/shared-session.test.ts (contains `abortWork: false`)
- FOUND: packages/concierge-realtime/test/elevenlabs-agents.test.ts (contains `human-1`)
- FOUND: commit c635b32
- FOUND: commit 20aee5d
