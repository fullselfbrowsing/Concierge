---
phase: quick-261215-ouh
plan: 01
subsystem: concierge-realtime / elevenlabs agents
tags: [elevenlabs, tool-verification, json-schema, realtime]
requires: []
provides:
  - verifyElevenLabsClientTools accepts real ElevenLabs tool exports
affects:
  - packages/concierge-realtime/src/elevenlabs/agents.ts
  - docs/integrations/elevenlabs-agents.md
tech-stack:
  added: []
  patterns:
    - Position-scoped schema canonicalization (skips only at schema positions, never map keys or literals)
    - Throw-to-flag inside canonicalSchema, reported by the existing catch as reason parameters
key-files:
  created: []
  modified:
    - packages/concierge-realtime/src/elevenlabs/agents.ts
    - packages/concierge-realtime/test/elevenlabs-agents.test.ts
    - docs/integrations/elevenlabs-agents.md
decisions:
  - Compare only keywords ElevenLabs stores; ignore dropped and rejected keywords symmetrically at schema positions
  - Ignore ElevenLabs platform fields only at their neutral default; any other value throws so it is flagged even when both sides carry it
  - enum null and an empty required list equal absent; nullable anyOf is not normalized and stays a mismatch
requirements:
  - QUICK-261215-ouh
metrics:
  duration: ~6 min
  completed: 2026-12-15
  tasks: 2
  files: 3
---

# Quick 261215-ouh Plan 01: Accept ElevenLabs Stored Schema Defaults Summary

`verifyElevenLabsClientTools` now returns `[]` for a real ElevenLabs tool export
by ignoring keywords ElevenLabs drops or rejects and platform fields at their
neutral defaults, while still flagging any parameter the platform fills or
hides and any drift in names, `type`, `properties`, `required`, `items`, or
`enum`.

## Commits

| Task | Commit | Message |
| ---- | ------ | ------- |
| 1 (RED) | 51f523b | test: pin ElevenLabs stored schema defaults from a recorded export |
| 1 (GREEN) | 30882ea | fix: accept ElevenLabs stored schema defaults in verifyElevenLabsClientTools |
| 2 | 0cf5b11 | docs: explain which ElevenLabs schema fields the tool check accepts |

## RED and GREEN

RED (after commit 51f523b, before the fix): 13 failed, 105 passed in the
realtime projects. Failing exactly as planned:

- accepts the recorded export of a tool without parameters (open_status)
- accepts the recorded export of a Zod-derived catalog schema
- accepts the recorded export of a catalog schema without required fields
- ignores keywords ElevenLabs rejects in the app's schema
- all six "always reports a parameter with ..." rows, each failing at the
  both-sides (b) assertion, so every configured-only (a) assertion passed
- treats a null enum as absent but still compares enum values
- treats an empty required list as absent but still compares required names
- ignores const, which ElevenLabs does not store

Passing in RED as required (guards against an over-broad fix): the scope-guard
test, all four kept-keyword drift rows, the unchanged enum literal test, and
the existing "checks hosted name, parameter schema, and waiting for a result".

GREEN (after commit 30882ea): realtime projects 118/118 passed. Typecheck
clean. Build clean with `[attw] No problems found` and `[publint] No issues
found`.

Final verification: `node scripts/release/check.mjs source` passed; whole
workspace `pnpm test` passed 791/791 across 73 files.

## Final canonicalSchema contents

`unstoredKeywords`:

- Dropped by ElevenLabs on store: `minLength`, `maxLength`, `pattern`,
  `format`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`,
  `multipleOf`, `default`, `const`
- Rejected by ElevenLabs on registration: `additionalProperties`, `minItems`,
  `maxItems`, `uniqueItems`

(`$schema` stays in the existing `annotations` set alongside `$id`, `title`,
`description`.)

`platformDefaults` (field to neutral value):

- `dynamic_variable`: `""`
- `allowed_values_dynamic_variable`: `""`
- `is_omitted`: `false`
- `is_system_provided`: `false`
- `allowed_values`: `null`
- `constant_value`: `""` or `null`

Any other value for a `platformDefaults` field throws inside `canonicalSchema`.
The existing try/catch in `verifyElevenLabsClientTools` turns that into
`{ toolName, reason: "parameters" }`, so these settings are flagged even when
the expected schema carries the identical value. All new skips and the throw
run only when `position === "schema"`, so property names under `properties`
and enum literal contents are never skipped. `enum: null` and `required: []`
are skipped as absent. `anyOf`, nullable unions, type arrays, and empty
`properties` are not normalized.

The `verifyElevenLabsClientTools` JSDoc now states what is tolerated, what must
match, and what is always reported.

## Fixtures

The test file inlines five constants generated programmatically from the
gitignored evidence under `.context/tmp/el-live/` (nothing under `.context/`
was staged): `recordedOpenStatus` (deployed-tools.json index 0, id
`tool_5401m9xrfmk8enwrwp4pfw0kq8qc`), `recordedCatalogSchema` /
`recordedStoredSchema` (probe-rich.json `accepted.sent` / `.stored`), and
`recordedOptionalSchema` / `recordedOptionalStored` (`noRequired.sent` /
`.stored`). A generator script emitted compact JS literals and a round-trip
check confirmed each evaluated constant is deep-equal (and JSON-identical) to
the source data after redaction.

The open_status object is verbatim except `access_info.creator_name` and
`access_info.creator_email`, both set to `owner@example.com` because the repo
is public. The verifier never reads `access_info`, so this does not change
what the test proves.

## Deviations from Plan

### Minor structural choices (no rule trigger)

- The three recorded pairs and the rejected-keywords clone are four separate
  `it`s rather than one, and enum-null and required-empty are two `it`s, so
  each RED failure was observable on its own instead of being masked by the
  first failing assertion.
- Added one assertion that a nullable `anyOf` still mismatches the plain type,
  to pin the "not normalized" must-have truth directly. It passed in RED and
  GREEN, as expected.
- Added a reverse-direction assertion in the required test (`required: []` on
  the expected side, absent on the stored side) to show the equivalence is
  symmetric.

No bugs, missing critical functionality, or blockers were found. No changeset
added (covered by `.changeset/shared-realtime-voice.md`). Nothing pushed.
ROADMAP.md and STATE.md left to the orchestrator.

## Verification notes

- Tests are not part of the package typecheck. A one-off tsc pass over the
  test file (scratch config, deleted afterwards) showed no errors in any new
  fixture or test; it reported only pre-existing errors in untouched code
  (an existing `Symbol()` catalog revision, an existing action fixture's
  `~standard.version` literal, and `test/fixtures.ts` under
  isolatedDeclarations).
- Live re-verification against ElevenLabs (verify-tools.mjs, run-agents.mjs,
  probe export vs Zod source) is pending the orchestrator. No network calls
  to ElevenLabs were made during execution.

## Known Stubs

None.

## Threat Flags

None. No new network endpoints, auth paths, or trust-boundary surface. The
threat register's mitigations (T-ouh-01, T-ouh-03, T-ouh-05, T-ouh-06) are
implemented and covered by tests; T-ouh-02 and T-ouh-04 are accepted as
planned.

## Self-Check: PASSED
