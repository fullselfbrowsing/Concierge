---
phase: 16-voyza-migration-and-candidate-verification
status: passed
verified: 2026-12-11
---

# Exact candidate verification

Candidate archives came from upstream source `542cdcfaae8d182af2d34cffee3ec4f3f394b1c6`
and versioned Git tree `3bfdc660517763501e841104d90aacc66ff27287`.
The archive index and upstream logs are under `.context/v0.5-release-final/`.

| Evidence | Result |
|----------|--------|
| Upstream build, typecheck and tests | 745 tests passed |
| Packed compatibility | Pass for AI SDK 6 and 7, React and Svelte matrices, Next builds, SSR, and OpenAI-only imports |
| Packed browser suite | 9 passed in Chromium, Firefox, and WebKit |
| Voyza targeted suites against exact archives | 305 passed and 1 skipped |
| Voyza typecheck, production build, and local E2E | Typecheck and build passed, with 89 browser cases passed and 2 skipped |
| Consumer package identity | Four exact 0.5.0 archives and one physical Concierge core |

| Mode | Deterministic smoke | Live smoke |
|------|---------------------|------------|
| OpenAI voice | Passed default startup, page and host calls, spoken output and captions, interruption, navigation and teardown | Pending test credentials |
| OpenAI with ElevenLabs TTS | Passed page and host calls, one audio rendition with matching caption, interruption, navigation and teardown | Pending test voice and credentials |
| Hosted ElevenLabs Agent | Passed private startup, correlated page and host calls, agent caption, interruption, navigation and SDK teardown | Pending private test agent and credentials |

Synthetic checkout verification covered interrupted review audio, no resulting
delivery acknowledgement, and the hosted on-screen confirmation path.
The Voyza voice guide documents provider configuration, tool registration,
and live smoke steps. The local delivery report is
`.context/concierge-v0.5-delivery.md`. Candidate install configuration and
consumer test logs are in the Voyza worktree under
`.context/concierge-candidate/`.
