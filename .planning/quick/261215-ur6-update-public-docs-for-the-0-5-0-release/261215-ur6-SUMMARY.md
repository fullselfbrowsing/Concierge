---
phase: quick-261215-ur6
plan: 01
subsystem: docs
tags: [release, docs, migration, support-policy, elevenlabs, realtime]

requires:
  - phase: 17-protected-release-and-registry-upgrade
    provides: pending 0.5.0 minor changeset and .release/lines/0.5.json
provides:
  - docs/migrations/0.4-to-0.5.md migration guide
  - root, package README, and integration guide text moved to the 0.5 line
  - SUPPORT.md 0.5 maintenance window with the published 0.4 window kept
  - hosted ElevenLabs Agents browser support section (WebKit failure, Safari unverified)
affects: [release-0.5.0, version-packages-pr]

tech-stack:
  added: []
  patterns:
    - "Packed package READMEs link repository docs with absolute blob/main URLs"

key-files:
  created:
    - docs/migrations/0.4-to-0.5.md
  modified:
    - README.md
    - COMPATIBILITY.md
    - SUPPORT.md
    - SECURITY.md
    - CONTRIBUTING.md
    - HANDOFF.md
    - packages/concierge/README.md
    - packages/concierge-react/README.md
    - packages/concierge-svelte/README.md
    - packages/concierge-realtime/README.md
    - docs/integrations/ai-sdk.md
    - docs/integrations/structured-results.md
    - docs/integrations/elevenlabs-agents.md

key-decisions:
  - "0.5 maintenance window follows the 0.4 pattern: later of six months after 0.5.0 or 90 days after 0.6.0; the published 0.4 window is kept unchanged"
  - "Edge claims for ElevenLabs server helpers are limited to export resolution checked from the packed archive, not runtime certification"
  - "Hosted Agents browser support states only the live evidence: Chromium and Firefox passed, Playwright WebKit failed closed, real Safari unverified"

patterns-established: []

requirements-completed: [QUICK-261215-ur6]

duration: ~10min
completed: 2026-12-15
---

# Quick 261215-ur6: Update public docs for the 0.5.0 release Summary

**Added a 0.4-to-0.5 migration guide covering the realtime union widenings, partial transcripts, recoverable OpenAI response races, and new handle methods. Moved install ranges, support policy, and current-line wording to 0.5. Recorded that hosted ElevenLabs Agents fail closed in WebKit.**

## Performance

- **Duration:** ~10 min
- **Completed:** 2026-12-16T04:20:15Z
- **Tasks:** 3/3
- **Files modified:** 14 (1 created, 13 edited), all Markdown

## Accomplishments

- `docs/migrations/0.4-to-0.5.md` has eight sections: the fixed-set upgrade with the `pnpm why` check, no changes in core/React/Svelte/DOM, realtime changes that affect existing code, custom providers, opt-in features, the known WebKit limitation, and a link to COMPATIBILITY.md.
- README, COMPATIBILITY, SUPPORT, SECURITY, CONTRIBUTING, and HANDOFF now present 0.5 as the current line on contract v4. Every install and upgrade command uses `@^0.5`.
- SUPPORT.md adds a 0.5 window (later of six months after `0.5.0` or 90 days after `0.6.0`) and keeps the published 0.4 window (six months after `0.4.0` or 90 days after `0.5.0`). The 0.3 paragraph now covers 0.4 and 0.5 adapters.
- COMPATIBILITY.md lists all eight realtime subpaths and explains how the two ElevenLabs server helpers resolve under `workerd`/`worker`/`edge-light`. It says this is checked only by resolution. It also records the hosted Agents WebKit failure and the 0.4/0.5 mixing rule, which the peer range catches and the contract check does not.
- The core, React, and Svelte package READMEs (packed into tarballs) say 0.5. The core and realtime READMEs link the new guide with absolute URLs.
- The hosted Agents guide has a `## Browser support` section with the WebKit failure, the fail-closed behavior, the Safari caveat, and the TTS speech-path result in all three engines.

## Task Commits

1. **Task 1: Write docs/migrations/0.4-to-0.5.md**: `eee7b96` (docs)
2. **Task 2: Move root policy docs to the 0.5 line**: `c350e67` (docs)
3. **Task 3: Update packed package READMEs and integration guides**: `c962a99` (docs)

## Verification

- All three plan `<automated>` gates printed OK.
- `pnpm test`: 73 files, 799 tests passed, including `packages/concierge/test/readme-security.test.ts`.
- `node scripts/release/check.mjs source`: passed.
- `git diff --name-only 222c272..HEAD` lists only the 14 Markdown files. No CHANGELOG, `.changeset/`, `package.json`, lockfile, or `src/` changes.
- None of the three commit messages has a `Co-Authored-By` line or a Claude mention.
- No agent, tool, or voice IDs, usage figures, or harness paths from `.context/v0.5-live-elevenlabs.md` appear in public docs.

## Source checks against verified_facts

I checked the planner's facts against source before writing the guide:

- OpenAI `transcription.delta` maps to `turn.transcribing` (openai/index.ts:250). The session emits `partial` (session.ts:961-967) and an empty-text `partial` on a detected turn start (session.ts:951-955). Confirmed.
- `conversation_already_has_active_response` / `response_cancel_not_active` decode as recoverable (openai/index.ts:199-210), and the session emits `response_request_rejected` (session.ts:1092-1106). Confirmed.
- For a custom provider, 0.4's session reported `channel_fault` for a recoverable `error` signal but did not stop (feaf02a session.ts:585-596). The guide says it "used to report `channel_fault`" and does not claim 0.4 stopped. This agrees with the plan.
- Minor nuance not in the plan: partial human transcripts are suppressed while a reply is marked private via `transcriptPolicy` (session.ts:963). This is opt-in, so the default-mode statement stays accurate. I left it out of the guide.

## Deviations from Plan

None. The plan was executed as written.

The plan's `<files>` lists and the action text agree. `packages/concierge-dom/README.md` has no version-specific text and was left unchanged, as the plan expected.

## Notes

- The executor's worktree allow-list (`worktree-agent-*`) does not match this Conductor branch (`LakshmanTurlapati/lakshmanturlapati/start-gsd-milestone`). The orchestrator told me to commit on this branch without switching. The branch is not protected and HEAD was attached, so I committed there. Nothing was pushed.
- RELEASING.md was out of scope and was not edited. It already describes the 0.4/0.5 relationship correctly.

## Known Stubs

None.

## Self-Check: PASSED

- FOUND: docs/migrations/0.4-to-0.5.md
- FOUND: eee7b96, c350e67, c962a99 in `git log`
