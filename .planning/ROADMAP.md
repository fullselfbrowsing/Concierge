# Roadmap: Concierge

**Current status:** v0.5 candidate verified. Protected publication and the Voyza registry upgrade are pending.

## Milestones

- ✅ **v0.1 First Release** — Phases 1–10 (shipped 2026-08-12)
- 🚧 **v0.5 Shared Realtime Voice Runtime** — Phases 11–17 (six complete, release pending)

## Phases

<details>
<summary>✅ v0.1 First Release (Phases 1–10) — SHIPPED 2026-08-12</summary>

- [x] Phase 1: Type surface completion (15/15 plans) — completed 2026-07-28
- [x] Phase 2: Packaging, build, and release (12/12 plans) — completed 2026-07-29
- [x] Phase 3: Action declaration and build-time validation (8/8 plans) — completed 2026-07-30
- [x] Phase 4: Stages, catalog assembly, and explain() (8/8 plans) — completed 2026-07-30
- [x] Phase 5: Bridge registry and the no-bridge path (7/7 plans) — completed 2026-07-31
- [x] Phase 6: Dispatcher (8/8 plans) — completed 2026-08-07
- [x] Phase 7: Session and the transport seam (7/7 plans) — completed 2026-08-10
- [x] Phase 8: Consent kernel (8/8 plans) — completed 2026-08-10
- [x] Phase 9: React and Svelte adapters (13/13 plans) — completed 2026-08-12
- [x] Phase 10: Close v0.1 release certification and evidence gaps (7/7 plans) — completed 2026-08-12

</details>

The [v0.1 archive](milestones/v0.1-ROADMAP.md) preserves the original roadmap, requirements, audit, and phase evidence. Use the corresponding historical checkout for path-dependent v0.1 certification checks.

### 🚧 v0.5 Shared Realtime Voice Runtime

**Milestone goal:** Ship a shared session for OpenAI voice, OpenAI with ElevenLabs TTS, and hosted ElevenLabs Agents, then migrate Voyza and verify all three through the public packages.

**Provider assumptions to verify**

- ElevenLabs documents server-configured tool definitions and client handlers with optional result waiting. Its documented client events expose contextual updates without a tool-schema update. Plan for configured tool schemas and live local admission while verifying the chosen SDK and transport. [Client tools](https://elevenlabs.io/docs/eleven-agents/customization/tools/client-tools) · [Client-to-server events](https://elevenlabs.io/docs/eleven-agents/customization/events/client-to-server-events)
- Verify which events the chosen hosted connection exposes and whether they correlate with actual browser playback. Use the on-screen checkout path whenever the transport lacks the required delivery evidence. [JavaScript SDK](https://elevenlabs.io/docs/eleven-agents/libraries/java-script) · [Client events](https://elevenlabs.io/docs/eleven-agents/customization/events/client-events#agent_response_complete)

- [x] **Phase 11: OpenAI Session Reliability** (completed 2026-12-11)
- [x] **Phase 12: Mixed Page and Host Tool Execution** (completed 2026-12-11)
- [x] **Phase 13: Reply and Playback Coordination** (completed 2026-12-11)
- [x] **Phase 14: ElevenLabs Text-to-Speech** (completed 2026-12-11)
- [x] **Phase 15: Hosted ElevenLabs Agents** (completed 2026-12-11)
- [x] **Phase 16: Voyza Migration and Candidate Verification** (completed 2026-12-11)
- [ ] **Phase 17: Protected Release and Registry Upgrade**

#### Phase 11: OpenAI Session Reliability

**Goal:** Preserve the current OpenAI experience while moving response error recovery and catalog binding into the package session.

**Depends on:** The v0.4.0 runtime and the Voyza reference.

**Requirements:** OAI-01, OAI-02, VYZ-01

**Success Criteria**

1. The targeted Voyza tests run on current `origin/main` in a separate worktree, with the handoff checkout available as a reference for tool and UX parity.
2. Late cancel and overlapping response errors settle the affected work and the next turn proceeds. Session expiration releases the mic.
3. Navigation during a response, rejected updates, missing initial acknowledgement, and teardown with retry never send an unacknowledged or stale control to a handler.

**Plans:** 1/1 plans complete

- [x] 11-01: OpenAI Session Reliability

#### Phase 12: Mixed Page and Host Tool Execution

**Goal:** Let a session execute explicitly registered host tools alongside core-dispatched page actions.

**Depends on:** Phase 11

**Requirements:** MIX-01, MIX-02, MIX-03

**Success Criteria**

1. A page–host–page fixture executes in order, returns results under their original call IDs, and sends one permitted follow-up.
2. The host executor receives scoped call identity and cancellation. Duplicate deliveries, a collision, a terminal action, and an interrupted host call each have a defined, tested outcome with no duplicate or later effect.
3. A caller using `foreignTools` for publication alone sees its existing behavior.

**Plans:** 1/1 plans complete

- [x] 12-01: Mixed Page and Host Tool Execution

#### Phase 13: Reply and Playback Coordination

**Goal:** Move portable speech and delivery coordination into the existing session contract.

**Depends on:** Phase 12

**Requirements:** SPK-01, SPK-02, SPK-03, SPK-04

**Success Criteria**

1. Multiple silent tool rounds produce one final rendition. Selection text stays out of the transcript and a private reply stays private across follow-ups.
2. Captions, errors, and playback events use the shared lifecycle. Evidence for completing a delivery maps to the actual player, turn, and originating calls.
3. New turns, interrupted playback, send failure, and disconnect revoke pending delivery and suppress stale audio. Eligible app-authored continuation runs once after successful playback and is cancelled on interruption.

**Plans:** 1/1 plans complete

- [x] 13-01: Reply and Playback Coordination

#### Phase 14: ElevenLabs Text-to-Speech

**Goal:** Let an OpenAI session speak its final reply through a configurable ElevenLabs voice.

**Depends on:** Phase 13

**Requirements:** TTS-01, TTS-02, TTS-03

**Success Criteria**

1. With a selected voice and model, a completed page action produces one ElevenLabs rendition and a matching caption through the browser playback sink. Synthesis uses the app's server-held credentials.
2. Mid-audio interruption aborts synthesis and playback. The old turn cannot continue or acknowledge deferred review. The local playback end is the correlated completion signal.
3. A public neutral-domain example shows setup, page and host tools, interruption, and delivery semantics.

**Plans:** 1/1 plans complete

- [x] 14-01: ElevenLabs Text-to-Speech

#### Phase 15: Hosted ElevenLabs Agents

**Goal:** Run a private ElevenLabs Agent as the conversation provider through the same public session contract.

**Depends on:** Phase 13

**Requirements:** AGT-01, AGT-02, AGT-03, AGT-04

**Success Criteria**

1. A private agent starts with scoped credentials and no OpenAI configuration, calls a page action and an authenticated host tool, receives both correlated results, and continues.
2. A repeatable check matches tool names, schemas, and result-wait settings to the hosted configuration. After navigation, a stale tool call receives a structured unavailable result.
3. Interruption, failure, and reconnect pass ownership tests for mic and audio. The adapter uses its verified delivery capabilities, with on-screen review and confirmation when checkout needs stronger evidence.
4. A public neutral-domain example documents private setup, tool registration, supported events, interruption, and observed delivery and retry behavior.

**Plans:** 1/1 plans complete

- [x] 15-01: Hosted ElevenLabs Agents

#### Phase 16: Voyza Migration and Candidate Verification

**Goal:** Adopt the public session in Voyza and prove all three modes with built npm archives before publication.

**Depends on:** Phase 14, Phase 15

**Requirements:** VYZ-02, VYZ-03, EVD-01, EVD-02, EVD-03

**Success Criteria**

1. In the separate Voyza worktree, the default remains OpenAI voice and both ElevenLabs modes are configurable. The voice hook runs one package session and its migrated generic batch, catalog, speech, and error paths are removed.
2. Voyza preserves the voice pill, captions, walkthrough interruption, protected host APIs, and its domain-owned checkout, redaction, pricing, and payment flow.
3. Upstream build, typecheck, tests, archive compatibility, SSR and OpenAI-only import checks pass. Deterministic fixtures and real browser audio cover the runtime lifecycle.
4. The packed-candidate Voyza install uses public exports and one physical core. Consumer tests, typecheck, build, and local E2E pass.
5. Record each mode's action, lookup, speech, caption, interruption, navigation, and teardown plus the separate checkout case. Report fixture and live results independently and record reproducible steps for any pending live runs.

**Plans:** 1/1 plans complete

- [x] 16-01: Voyza Migration and Candidate Verification

#### Phase 17: Protected Release and Registry Upgrade

**Goal:** Release the verified lockstep package set and confirm Voyza against the published npm version.

**Depends on:** Phase 16

**Requirements:** REL-01, REL-02, REL-03

**Success Criteria**

1. A lockstep Changeset and the applicable release-line manifest feed the workflow in [RELEASING.md](../RELEASING.md). Once the protected publish job succeeds, the five registry package versions and provenance agree with the release evidence.
2. Voyza's four pins and both web lockfiles resolve the published version. A clean registry install resolves a single core and repeats the consumer smoke tests.
3. The delivery report links both diffs, identifies candidate archives and published availability, documents mode selection and runtime ownership, and records a result for each mode.

**Plans:** 1

- [ ] 17-01: Protected Release and Registry Upgrade

## Progress

| Phase | Milestone | Plans Complete | Status | Completed |
|-------|-----------|----------------|--------|-----------|
| 1. Type surface completion | v0.1 | 15/15 | Complete | 2026-07-28 |
| 2. Packaging, build, and release | v0.1 | 12/12 | Complete | 2026-07-29 |
| 3. Action declaration and build-time validation | v0.1 | 8/8 | Complete | 2026-07-30 |
| 4. Stages, catalog assembly, and explain() | v0.1 | 8/8 | Complete | 2026-07-30 |
| 5. Bridge registry and the no-bridge path | v0.1 | 7/7 | Complete | 2026-07-31 |
| 6. Dispatcher | v0.1 | 8/8 | Complete | 2026-08-07 |
| 7. Session and the transport seam | v0.1 | 7/7 | Complete | 2026-08-10 |
| 8. Consent kernel | v0.1 | 8/8 | Complete | 2026-08-10 |
| 9. React and Svelte adapters | v0.1 | 13/13 | Complete | 2026-08-12 |
| 10. Release certification and evidence closure | v0.1 | 7/7 | Complete | 2026-08-12 |
| 11. OpenAI Session Reliability | v0.5 | 1/1 | Complete    | 2026-12-11 |
| 12. Mixed Page and Host Tool Execution | v0.5 | 1/1 | Complete    | 2026-12-11 |
| 13. Reply and Playback Coordination | v0.5 | 1/1 | Complete    | 2026-12-11 |
| 14. ElevenLabs Text-to-Speech | v0.5 | 1/1 | Complete    | 2026-12-11 |
| 15. Hosted ElevenLabs Agents | v0.5 | 1/1 | Complete    | 2026-12-11 |
| 16. Voyza Migration and Candidate Verification | v0.5 | 1/1 | Complete    | 2026-12-11 |
| 17. Protected Release and Registry Upgrade | v0.5 | 0/1 | Awaiting publication | — |
