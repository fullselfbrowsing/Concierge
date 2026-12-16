# @full-self-browsing/concierge

## 0.5.0

### Minor Changes

- 542cdcf: Ship the shared Realtime session with acknowledged catalog binding, ordered page
  and host tool execution, and playback-aware delivery. Add optional ElevenLabs
  speech and hosted Agents integrations while retaining the default OpenAI voice
  mode and contract v4.

## 0.4.0

### Minor Changes

- 2ffb743: Ship `@full-self-browsing/concierge-dom`: registered-element resolve, reveal, and untrusted readback.
- 2ffb743: Ship Concierge 0.4: contract v4 consent kernel, catalog acknowledgement, dispatch observability, DOM and realtime packages, adapter last-event/null-bridge hooks, and the five-package release set.

  Two details worth knowing before you write against `concierge-dom`. An `AnchorRef` now returns the cleanup for the element it attached, so React 19 releases exactly the node each JSX site registered; React 18 ignores the return value and keeps the `ref(null)` protocol. A key holds a set of registrations rather than one, so several simultaneously mounted nodes for one record all stay reachable.

## 0.3.0

### Minor Changes

- Add declared, Standard Schema-validated structured action results with
  detached, recursively frozen, size-bounded JSON data and explicit observer
  redaction.
- Add action-scoped bridge registries with action-first precedence, stage
  fallback, cross-stage support, and action-level `explain()` details.
- Add the framework-neutral `openai-realtime` codec for acknowledged catalog
  publication, completed function-call extraction, and correlated output events.
- Preserve structured results through batches, workflows, AI SDK helpers, and
  signed browser reports; add the closed `precondition_failed` reason.
- Move the synchronized package family to runtime contract v3. Existing
  data-less actions and stage-scoped bridges remain supported unchanged.

## 0.2.1

### Patch Changes

- 6b3fba6: Add an opt-in React action overlay with configurable two-color glow, an
  optional Powered by FSB badge, and a concurrency-safe activity hook.
- 6b3fba6: Add FSB-compatible anonymous browser telemetry with origin-wide privacy
  controls and automatic, opt-out React and Svelte runtime mounting.

## 0.2.0

### Minor Changes

- Add atomic dynamic catalogs, revision-bound dispatch, lifecycle observation,
  explicit batch outcomes, response-scoped identity, and serial app workflows.
- Add optional AI SDK 6/7 catalog adapters and the replay-protected ES256
  signed browser bridge through package subpath exports.

## 0.1.0

### Minor Changes

- Ship the consent-gated core together with its reactive React and Svelte adapters.
