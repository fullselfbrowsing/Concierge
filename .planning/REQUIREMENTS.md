# Requirements — Concierge v0.5

**Milestone:** Shared Realtime Voice Runtime

**Defined:** 2026-12-11

**Core value:** A consequential app action runs only when a human-origin confirmation is bound to that exact payload.

The v0.1 requirements and certification evidence are in the [milestone archive](milestones/v0.1-REQUIREMENTS.md).

## v0.5 Requirements

### OpenAI session reliability

- [x] **OAI-01**: A late cancel (`response_cancel_not_active`) or overlapping response request (`conversation_already_has_active_response`) settles the affected pending request and leaves the next turn usable. An expired session closes and releases the microphone.
- [x] **OAI-02**: Each OpenAI response uses the last acknowledged tool catalog at response start. Core rechecks that revision against current admission before dispatch. A response before the first acknowledgement or a call to an unacknowledged or stale page action never reaches a handler. Cover navigation, rejected updates, teardown, and retry.

### Mixed page and host tools

- [x] **MIX-01**: An app can opt in to a host executor for explicitly registered `foreignTools`. The executor receives invocation identity and an abort signal. Registered page actions continue to run through core, and publication-only callers retain their behavior.
- [x] **MIX-02**: A page–host–page batch runs in order and correlates each result to its call. The session sends one follow-up when the batch permits continuation.
- [x] **MIX-03**: Colliding tool names resolve without ambiguous dispatch. Duplicate deliveries have no duplicate effect or follow-up. Terminal actions and interruption during host work prevent later calls and stale output.

### Reply and playback coordination

- [x] **SPK-01**: An app can choose silent tool selection and execution followed by one spoken final reply, including when several tool-only responses precede it.
- [x] **SPK-02**: The session links playback completion to the originating calls and turn. A new user turn, interruption, send failure, or disconnect revokes pending delivery-dependent actions and suppresses stale audio.
- [x] **SPK-03**: The app can subscribe to status, caption, and error events and control transcript redaction. Tool-selection text stays out of the user transcript, and private reply policy follows the reply across tool-only responses.
- [x] **SPK-04**: The app can opt an eligible action into one continuation after completed playback and supply its wording. Interruption cancels the scheduled continuation.

### OpenAI with ElevenLabs text-to-speech

- [x] **TTS-01**: An app can keep OpenAI input, reasoning, and tool selection and select ElevenLabs for final speech using a configurable voice ID and model. An optional entry point supports cancellable server-side synthesis and a browser playback sink. The ElevenLabs key stays on the server.
- [x] **TTS-02**: A completed action produces one ElevenLabs rendition and a matching caption. Local playback completion settles correlated delivery. Interruption stops playback and synthesis and prevents the old turn from resuming or acknowledging deferred review.
- [x] **TTS-03**: The public docs include a runnable example outside the hotel domain with placeholder configuration, a page action, a host tool, interruption, and the adapter's delivery guarantees.

### Hosted ElevenLabs Agents

- [x] **AGT-01**: An app can start a private hosted agent conversation with scoped credentials from its server and with OpenAI credentials absent. The adapter maps supported tool, transcript, interruption, error, and disconnect events into the shared session. Interruption, failure, and reconnect leave at most one owner of microphone and audio resources.
- [x] **AGT-02**: A repeatable derivation or verification step aligns client-tool names and schemas with deployed agent configuration and supports waiting for results. The agent receives results for a registered page action and an authenticated host tool using real provider identifiers. Admission checks the live page catalog on every call and returns a structured unavailable result for actions invalidated by navigation. Document verified tool update, delivery, and retry behavior for the chosen interface.
- [x] **AGT-03**: Hosted checkout uses voice delivery only when the adapter proves the required correlated local playback and confirmation evidence. With insufficient voice evidence, ordinary conversation and tools stay usable and the traveler can complete Voyza's on-screen review and confirmation.
- [x] **AGT-04**: The public docs include a runnable private-agent example outside the hotel domain with placeholder configuration, client-tool setup, a page action, a host tool, interruption, and observed delivery guarantees.

### Voyza adoption

- [x] **VYZ-01**: A clean worktree based on Voyza's current `origin/main` records the targeted legacy test baseline before edits. The reference checkout at `8a4ce2cc2` supplies catalog and UX expectations and contains local discovery-tool edits.
- [x] **VYZ-02**: Voyza can select OpenAI voice by default, OpenAI with ElevenLabs TTS, or hosted ElevenLabs Agents. It documents private setup and configurable voice ID, model, and agent ID. The voice hook owns one package session and supplies page context, the host executor, and UI subscriptions in place of the migrated generic batch, catalog, speech, and provider error paths.
- [x] **VYZ-03**: Voyza retains its voice pill, enablement switch, live captions, interruptible walkthroughs, private review, and later human confirmation. Hotel actions, inventory, prompts, tool eligibility, redaction, pricing, authoritative review, and LiteAPI handoff stay in the app. Reuse the realtime session, tool, and turn routes where appropriate and preserve authenticated `X-Firebase-Token` behavior.

### Candidate verification

- [x] **EVD-01**: Upstream build, typecheck, tests, and packed-archive compatibility pass. New optional entry points pass import, declaration, and SSR checks, including an OpenAI-only consumer. Deterministic provider transcripts, controllable playback, and real browser audio lifecycle coverage exercise the shared behavior.
- [x] **EVD-02**: Voyza installs the exact candidate archives before publication, resolves one physical core, and imports public entry points. Upstream equivalents of migrated tests and Voyza integration tests, typecheck, build, and local E2E pass with provider fixtures where needed.
- [x] **EVD-03**: Each mode records start, a page action, a server lookup, spoken result, caption, interruption, navigation, and teardown. A separate synthetic checkout case verifies interrupted playback and the selected confirmation path. Report fixture and live results separately. Record the live test agent and voice without collecting credentials, signed URLs, tokens, or private transcripts. Missing live credentials yield a pending result and reproducible steps.

### Protected release and registry upgrade

- [ ] **REL-01**: After candidate verification, the Changeset and protected release workflow package, verify, seal, and publish the fixed five-package set at one version. Record candidate archive identities and registry availability independently while approval is pending.
- [ ] **REL-02**: After publication, Voyza pins all four Concierge dependencies to the actual npm version and updates `web/pnpm-lock.yaml` and `web/package-lock.json`. A clean registry install, `pnpm why @full-self-browsing/concierge` from `web/`, and repeated consumer smoke tests verify the upgrade.
- [x] **REL-03**: The delivery report includes upstream and consumer diffs, published version or candidate archive identifiers, instructions for each mode, removed Voyza helpers and remaining ownership, and pass, fail, or pending evidence for each mode.

## Verification commands

In the isolated Voyza worktree, capture the pre-migration baseline with these suites.

```sh
pnpm --dir web test \
  src/components/ai-chat/use-realtime-voice-chat.test.tsx \
  src/lib/ai/realtime-speech-coordinator.test.ts \
  src/lib/ai/tools/realtime.test.ts \
  src/lib/ai/concierge/voyza-concierge.test.ts \
  src/components/voice-control/checkout/checkout-stage-handlers.test.tsx
```

Run the remaining and replacement consumer suites after the migration, plus the web typecheck, build, and local E2E.

```sh
pnpm --dir web run typecheck
pnpm --dir web build
npm --prefix e2e run test:local
```

Follow the current [release guide](../RELEASING.md) for the upstream build, tests, and archive compatibility checks.

## Future Requirements

- General server-side consent verification and cross-framework Fetch handlers.
- Additional transports and framework adapters from the v0.1 backlog.

## Scope Boundaries

- The core continues to own dispatch and consent for app-declared page actions. Host authentication and booking authority belong to Voyza.
- Provider integrations use optional entry points. Apps can import the base session during SSR.
- Hosted agent behavior is constrained by the selected provider interface and its verified capabilities. The browser evaluates admission against the live page catalog.
- The milestone covers synthetic checkout evidence. The production payment path stays with Voyza's LiteAPI handoff.

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| OAI-01 | Phase 11 | Complete |
| OAI-02 | Phase 11 | Complete |
| VYZ-01 | Phase 11 | Complete |
| MIX-01 | Phase 12 | Complete |
| MIX-02 | Phase 12 | Complete |
| MIX-03 | Phase 12 | Complete |
| SPK-01 | Phase 13 | Complete |
| SPK-02 | Phase 13 | Complete |
| SPK-03 | Phase 13 | Complete |
| SPK-04 | Phase 13 | Complete |
| TTS-01 | Phase 14 | Complete |
| TTS-02 | Phase 14 | Complete |
| TTS-03 | Phase 14 | Complete |
| AGT-01 | Phase 15 | Complete |
| AGT-02 | Phase 15 | Complete |
| AGT-03 | Phase 15 | Complete |
| AGT-04 | Phase 15 | Complete |
| VYZ-02 | Phase 16 | Complete |
| VYZ-03 | Phase 16 | Complete |
| EVD-01 | Phase 16 | Complete |
| EVD-02 | Phase 16 | Complete |
| EVD-03 | Phase 16 | Complete |
| REL-01 | Phase 17 | Pending |
| REL-02 | Phase 17 | Pending |
| REL-03 | Phase 17 | Complete |

**Coverage:** 25 requirements mapped to 7 phases.
