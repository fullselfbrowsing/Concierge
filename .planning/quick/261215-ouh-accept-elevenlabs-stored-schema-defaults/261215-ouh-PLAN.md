---
phase: quick-261215-ouh
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - packages/concierge-realtime/src/elevenlabs/agents.ts
  - packages/concierge-realtime/test/elevenlabs-agents.test.ts
  - docs/integrations/elevenlabs-agents.md
autonomous: true
requirements:
  - QUICK-261215-ouh

must_haves:
  truths:
    - "The recorded real `GET /v1/convai/tools/{id}` export of `open_status` (2026-12-15) verifies as [] against { name: \"open_status\", parameters: { type: \"object\", properties: {}, required: [] } }"
    - "Core's Zod-derived catalog schema (with $schema, minLength, maxLength, pattern, format, minimum, maximum, exclusiveMinimum, default, const) verifies as [] against the schema ElevenLabs stored for it, and the same holds for a root object without required (stored as required: [])"
    - "The same Zod-derived schema with additionalProperties, minItems, maxItems, and uniqueItems added (what a strict object and a bounded array emit) still verifies as [] against that stored export"
    - "Each non-default platform value (is_omitted: true, dynamic_variable set, constant_value set, is_system_provided: true, non-null allowed_values, allowed_values_dynamic_variable set) yields [{ toolName, reason: \"parameters\" }], even when the expected schema carries the same value"
    - "Drift in a kept keyword on a recorded export (type, a required entry, items type, an enum value) is still reported as parameters"
    - "Property names under properties and enum literal contents are never skipped: a property named dynamic_variable or minLength is compared, and enum literals containing { is_omitted: false } are compared"
    - "enum: null and required: [] equal absent, while enum [\"a\"] vs [\"b\"] and required [] vs [\"query\"] still mismatch; nullable anyOf is not normalized"
    - "The integration guide explains what the check tolerates, what it always flags, and which keywords ElevenLabs rejects"
  artifacts:
    - path: "packages/concierge-realtime/src/elevenlabs/agents.ts"
      provides: "canonicalSchema that skips unstored keywords and neutral ElevenLabs platform defaults at schema positions, and throws on non-default platform values; updated verifyElevenLabsClientTools JSDoc"
      contains: "unstoredKeywords"
    - path: "packages/concierge-realtime/test/elevenlabs-agents.test.ts"
      provides: "Recorded real-export fixtures and regression tests for tolerated defaults, always-flagged settings, scope guards, and kept-keyword drift"
      contains: "tool_5401m9xrfmk8enwrwp4pfw0kq8qc"
    - path: "docs/integrations/elevenlabs-agents.md"
      provides: "Two to three sentences on what the check accepts, what it flags, and what ElevenLabs rejects"
      contains: "uniqueItems"
  key_links:
    - from: "verifyElevenLabsClientTools"
      to: "canonicalSchema (both sides)"
      via: "existing try/catch that pushes reason parameters when canonicalSchema throws"
      pattern: "catch \\{\\s*mismatches\\.push\\(\\{ toolName, reason: \"parameters\" \\}\\)"
    - from: "canonicalSchema"
      to: "unstoredKeywords / platformDefaults"
      via: "skip checks guarded by position === \"schema\" only"
      pattern: "platformDefaults\\.get\\(name\\)"
    - from: "docs/integrations/elevenlabs-agents.md"
      to: "verifyElevenLabsClientTools behavior"
      via: "paragraph after \"Compare the actual exported client tools during deployment or CI.\""
      pattern: "nullable `anyOf`"
---

<objective>
Make `verifyElevenLabsClientTools` return `[]` for a correctly configured hosted agent whose tools come from a real ElevenLabs export, without weakening the checks that matter. A live run on 2026-12-15 showed every tool in a real `GET /v1/convai/tools/{id}` export reported `{ reason: "parameters" }`, so the documented example in docs/integrations/elevenlabs-agents.md throws on real agents. 0.5.0 is unpublished; fix before release.

Purpose: ElevenLabs adds platform fields with neutral defaults at every schema node, silently drops many JSON Schema keywords, and rejects others outright. The verifier only ignored `$schema`, `$id`, `title`, and `description`. Per the user decision, compare only keywords ElevenLabs actually stores; ignore platform fields only at their neutral default; always flag settings that make ElevenLabs fill or hide a parameter the model cannot control.

Output: a corrected `canonicalSchema` plus JSDoc, regression tests built from recorded real exports, and a short docs addition.
</objective>

<execution_context>
@$HOME/.claude/get-shit-done/workflows/execute-plan.md
@$HOME/.claude/get-shit-done/templates/summary.md
</execution_context>

<context>
@.planning/STATE.md
@./CLAUDE.md
@/Users/lakshman/.claude/plans/fix-the-bug-for-scalable-badger.md
@packages/concierge-realtime/src/elevenlabs/agents.ts
@packages/concierge-realtime/test/elevenlabs-agents.test.ts
@docs/integrations/elevenlabs-agents.md

<planner_findings>
Verified during planning against the recorded data (HEAD 6e44907):

1. Evidence files are gitignored (.gitignore line 28 ignores `.context/`), so tests must INLINE the data; CI cannot read them. Never `git add` anything under `.context/`.
   - `.context/tmp/el-live/deployed-tools.json`: array of two full tool objects. Index 0 is `open_status` (id `tool_5401m9xrfmk8enwrwp4pfw0kq8qc`) with `tool_config.parameters` equal to { description: "", dynamic_variable: "", is_omitted: false, type: "object", required: [], properties: {} }.
   - `.context/tmp/el-live/results/probe-rich.json`: keys `accepted` and `noRequired`, each with `sent` and `stored` (plus `changes`, `mismatches`, `deleted`, which are NOT needed in tests).

2. `accepted.sent` and `noRequired.sent` are core's UNSTRIPPED `resolveCatalog({}).tools[0].parameters` for the Zod schemas in `.context/tmp/el-live/probe-rich.mjs` (the probe stripped rejected keys only in the POST body, and recorded the unstripped catalog schema as `sent`). So `sent` is verbatim what an app passes as `parameters`, including `$schema`. Use it as the expected side directly. zod is NOT a dependency of concierge-realtime (only of core), and the locked decisions forbid new dependencies, so inline the recorded `sent` rather than deriving it from Zod in the test.

3. PRIVACY: `deployed-tools.json[0].access_info.creator_name` and `.creator_email` hold the user's real personal email address. This repo is public (MIT). Inline the `open_status` object verbatim EXCEPT set both of those two fields to "owner@example.com". The verifier never reads `access_info`, so this does not change what the test proves. Do not write the real address into any committed file, including the SUMMARY.

4. A scratch reimplementation of the change below was run against the recorded data. Results: accepted pair equal; noRequired pair equal; open_status vs { type: object, properties: {}, required: [] } equal; accepted.sent plus additionalProperties: false (root and dates), minItems/maxItems/uniqueItems on tags equal; each of the six non-default platform values throws (so the existing catch reports parameters) both when only the configured side has it and when both sides have it; drift in query.type, root required, sort.enum, dates.required, tags.items.type all unequal; a property named dynamic_variable on both sides equal; a property named minLength on one side unequal; enum [{ is_omitted: false, v: 1 }] vs [{ v: 1 }] unequal and [{ is_omitted: true }] on both sides equal; enum null vs absent equal; enum ["a"] vs ["b"] and ["a"] vs null unequal; required [] vs ["query"] unequal.

5. Why throw on non-default platform values rather than just keep the key: `canonicalSchema` is only called inside the try/catch in `verifyElevenLabsClientTools`, whose catch already pushes `{ toolName, reason: "parameters" }`. Throwing makes these settings an unconditional mismatch, even if the expected schema somehow carries the same value. That is what lets the JSDoc and docs say the check "always flags" them. Keeping the key in the canonical string would let two identical non-default values compare equal.

6. Typecheck coverage: the realtime package `typecheck` script runs `tsc -p tsconfig.json` (which excludes src/elevenlabs) and `tsc -p tsconfig.dom.json` (which covers it). Tests are NOT typechecked, but keep them valid TypeScript. The test file runs in the vitest `realtime` project (environment node). `structuredClone` is available there.

7. No changeset: the unreleased v0.5 surface is covered by `.changeset/shared-realtime-voice.md`, same as quick task 261214-h0e.
</planner_findings>

<interfaces>
Current code in packages/concierge-realtime/src/elevenlabs/agents.ts (lines 524-550), unchanged until this plan:

```typescript
const schemaMaps = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
const schemaValues = new Set([ "items", "prefixItems", "contains", "additionalItems", "additionalProperties", "propertyNames",
  "unevaluatedItems", "unevaluatedProperties", "allOf", "anyOf", "oneOf", "not", "if", "then", "else", "contentSchema" ]);
const annotations = new Set(["$schema", "$id", "title", "description"]);

function canonicalSchema(value: unknown, position: "schema" | "map" | "literal" = "schema", unordered = false): string;
// loop: for (const name of Object.keys(record).sort()) {
//   if (position === "schema" && annotations.has(name)) continue;
//   ...child position: "map" children and schemaValues -> "schema"; schemaMaps -> "map"; else "literal"
//   sortArray = position === "schema" && (name === "required" || name === "enum")
//   entries.push(`${JSON.stringify(name)}:${canonicalSchema(ownData(record, name), child, sortArray)}`)
// }

export function verifyElevenLabsClientTools(
  expected: ReadonlyArray<ElevenLabsClientToolContract>,
  configured: ReadonlyArray<unknown>,
): ReadonlyArray<ElevenLabsClientToolMismatch>;
// reads field(input, "tool_config") ?? input; compares
// canonicalSchema(actual ?? emptySchema) !== canonicalSchema(parameters ?? emptySchema) inside try { } catch { push parameters }
```

From ../host.js (already imported in agents.ts): `asRecord(value): object | null` (plain objects only), `ownData(record, key): unknown` (own data property value, else undefined).

Existing tests to keep or adjust in packages/concierge-realtime/test/elevenlabs-agents.test.ts:
- ~line 309, inside describe("ElevenLabs hosted protocol"): it("checks hosted name, parameter schema, and waiting for a result") — keep unchanged; its `{ ...parameters, required: [] }` vs `required: ["query"]` row must still yield parameters.
- ~line 432, top level: it.each(["const", "enum"])("compares literal keys and nested arrays inside %s") — keep the enum behavior, change the const case (see Task 1).
</interfaces>
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: Accept ElevenLabs stored defaults and unstored keywords in canonicalSchema, with failing-first recorded-export tests</name>
  <files>packages/concierge-realtime/test/elevenlabs-agents.test.ts, packages/concierge-realtime/src/elevenlabs/agents.ts</files>
  <behavior>
    - Recorded open_status: verifyElevenLabsClientTools([{ name: "open_status", parameters: { type: "object", properties: {}, required: [] } }], [recordedOpenStatus]) equals []
    - Zod-derived pair: expected { name: "catalog_lookup", parameters: recordedCatalogSchema } vs a configured client tool (expects_response true) with parameters recordedStoredSchema equals []
    - noRequired pair: recordedOptionalSchema vs recordedOptionalStored equals []
    - Rejected keywords on the app side: a clone of recordedCatalogSchema with additionalProperties: false at the root and on properties.dates, plus minItems: 1, maxItems: 5, uniqueItems: true on properties.tags, vs recordedStoredSchema equals []
    - Non-default platform values, one it.each row each: ["is_omitted", true], ["dynamic_variable", "user_id"], ["constant_value", "x"], ["is_system_provided", true], ["allowed_values", ["a"]], ["allowed_values_dynamic_variable", "v"]. Set on properties.query of a clone of recordedStoredSchema. (a) expected recordedCatalogSchema vs that configured export yields [{ toolName: "catalog_lookup", reason: "parameters" }]; (b) the same mutated schema on BOTH sides also yields [{ toolName: "catalog_lookup", reason: "parameters" }]
    - enum: { type: "string", enum: null } vs { type: "string" } under a property equals []; enum ["a"] vs ["b"] yields parameters; enum ["a"] vs enum null yields parameters
    - required: an object schema with required: [] vs the same schema without required equals []
    - Scope guards: properties { dynamic_variable: { type: "string" } } on both sides equals [], and on one side only yields parameters; properties { minLength: { type: "string" } } on one side only yields parameters; enum [{ is_omitted: false, value: "a" }] vs enum [{ value: "a" }] yields parameters; enum [{ is_omitted: true }] on both sides equals []
    - Kept-keyword drift on the recorded export (each vs recordedCatalogSchema yields parameters): properties.query.type "string" to "number"; "dates" removed from root required; properties.tags.items.type "string" to "number"; properties.sort.enum ["price", "rating"] to ["price", "distance"]
    - const: the former const case now asserts const is ignored (both configured("A") and configured("B") equal []); the enum case is unchanged (A equals [], B yields parameters)
    - RED expectation before the source edit: recorded open_status, Zod-derived pair, noRequired pair, rejected-keywords case, enum-null, required-empty, const-ignored, and every it.each (b) assertion FAIL. Scope guards, kept-keyword drift, and it.each (a) assertions already pass (they guard against an over-broad fix)
  </behavior>
  <action>
RED. Edit packages/concierge-realtime/test/elevenlabs-agents.test.ts. Do not change any existing test except the const case described at the end.

Fixtures: add module-level constants just above describe("ElevenLabs hosted protocol"), with a one-line comment saying they were recorded from the ElevenLabs API on 2026-12-15 (core's Zod-derived catalog schema and what GET /v1/convai/tools/{id} returned for it). Names: recordedOpenStatus (deployed-tools.json index 0), recordedCatalogSchema (probe-rich.json accepted.sent), recordedStoredSchema (accepted.stored), recordedOptionalSchema (noRequired.sent), recordedOptionalStored (noRequired.stored). Generate the literal text programmatically rather than retyping it: run node to read the two JSON files, apply the redaction from planner_findings 3 (set access_info.creator_name and access_info.creator_email to "owner@example.com"), and print JSON.stringify(value, null, 2) for each; paste that output. Compact formatting (for example one schema node per line) is fine, but do not add, drop, rename, or alter any other key or value. Keep the full open_status object including id, tool_config metadata (interruption_mode, assignments, dynamic_variables, execution_mode, and so on), access_info, usage_stats, response_mocks, latest_version_id. Never commit the real creator address (planner_findings 3).

Tests: inside describe("ElevenLabs hosted protocol"), directly after the existing "checks hosted name, parameter schema, and waiting for a result" test, add tests for every bullet in the behavior block except the const one. Suggested structure: one test for the three recorded pairs plus the rejected-keywords clone; one it.each for the six non-default platform values asserting both (a) and (b); one test for enum-null and required-empty; one test for the scope guards; one it.each (or a single test with labelled mutations) for kept-keyword drift. Build mutated schemas with structuredClone of the recorded constants, never by mutating the shared constants. A small local helper that wraps parameters as a configured client tool, for example { type: "client", name: "catalog_lookup", expects_response: true, parameters }, keeps tests short. Each expected-mismatch assertion uses toEqual([{ toolName, reason: "parameters" }]) exactly, so a stray extra mismatch also fails.

Const case (per locked decision): replace the top-level it.each(["const", "enum"]) with a plain it for the enum case (same body with keyword fixed to "enum", same title wording "compares literal keys and nested arrays inside enum"), and add a separate it titled along the lines of "ignores const, which ElevenLabs does not store" that builds the same schema shape with const and asserts that both configured("A") and configured("B") verify as []. Put a short comment on it: ElevenLabs drops const when it stores a tool, so the verifier ignores it; Concierge still validates arguments with the action's schema before the handler runs.

Run pnpm --filter @full-self-browsing/concierge-realtime test and confirm the RED expectation from the behavior block (the listed tests fail; scope guards, drift, and it.each (a) pass). Commit only the test file with message "test: pin ElevenLabs stored schema defaults from a recorded export".

GREEN. Edit packages/concierge-realtime/src/elevenlabs/agents.ts. Reuse asRecord, ownData, schemaMaps, schemaValues, annotations; add no imports and no dependencies; reference no DOM globals.

- Add a module-level Set named unstoredKeywords next to annotations, with two short comments: keywords ElevenLabs drops when it stores a tool (minLength, maxLength, pattern, format, minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, default, const), and keywords ElevenLabs rejects, so registered schemas cannot contain them (additionalProperties, minItems, maxItems, uniqueItems). $schema is already in annotations. Leave additionalProperties in schemaValues; the skip runs first.
- Add a module-level Map named platformDefaults from field name to a predicate that returns true for the neutral value ElevenLabs stores: dynamic_variable and allowed_values_dynamic_variable when the value is ""; is_omitted and is_system_provided when false; allowed_values when null; constant_value when "" or null. Comment: ElevenLabs adds these to each stored schema node; any other value makes ElevenLabs fill or hide the parameter, so the model cannot control it.
- In canonicalSchema's loop, keep every new check inside position === "schema" so map keys (property names) and literal contents (enum values) are never touched. Read the value once with ownData. In order: skip annotations and unstoredKeywords; skip enum when the value is null; skip required when the value is an array of length 0 (empty required is no constraint, and ElevenLabs stores [] when the app sends none); for a key in platformDefaults, skip it when its predicate holds, otherwise throw a plain Error with a short internal message (verifyElevenLabsClientTools already catches and reports parameters; see planner_findings 5). Then compute child position and sortArray exactly as today, passing the already-read value instead of calling ownData twice. Do NOT normalize anyOf, nullable unions, type arrays, or empty properties; nullable anyOf stays a genuine mismatch.
- Rewrite the verifyElevenLabsClientTools JSDoc, keeping its first sentence pair. State: ElevenLabs stores each parameter schema with its own fields and keeps only part of JSON Schema. The check accepts those fields at their defaults, treats enum null and an empty required list as absent, and ignores keywords ElevenLabs drops or rejects (name a few, for example minLength, pattern, format, minimum, default, const, additionalProperties); Concierge still validates arguments with the action's schema before a handler runs. Tool names, type, properties, required, items, and enum must match. It always reports parameters for a dynamic variable, a constant value, allowed values, or a parameter ElevenLabs omits or provides itself, because the model cannot control it. Plain, concise tone; no markdown tables.

Rebuild and retest until green: pnpm --filter @full-self-browsing/concierge-realtime test, then typecheck, then build (tsdown attw and publint gates must stay clean). Commit only agents.ts with message "fix: accept ElevenLabs stored schema defaults in verifyElevenLabsClientTools".

Both commit messages: conventional style, NO Co-Authored-By line and no AI or Claude attribution of any kind (the user's global rule overrides every default). Do not add a changeset (planner_findings 7). Do not push.
  </action>
  <verify>
    <automated>cd /Users/lakshman/conductor/workspaces/concierge/toronto && pnpm --filter @full-self-browsing/concierge-realtime test && pnpm --filter @full-self-browsing/concierge-realtime typecheck && pnpm --filter @full-self-browsing/concierge-realtime build && grep -q "unstoredKeywords" packages/concierge-realtime/src/elevenlabs/agents.ts && grep -q "platformDefaults" packages/concierge-realtime/src/elevenlabs/agents.ts && grep -q "tool_5401m9xrfmk8enwrwp4pfw0kq8qc" packages/concierge-realtime/test/elevenlabs-agents.test.ts && grep -q "allowed_values_dynamic_variable" packages/concierge-realtime/test/elevenlabs-agents.test.ts && test -z "$(grep -E 'creator_(name|email)' packages/concierge-realtime/test/elevenlabs-agents.test.ts | grep -v 'owner@example.com')" && test -z "$(git log --format=%B 6e44907..HEAD | grep -Ei 'co-authored-by|generated with')" && echo "task 1 ok"</automated>
  </verify>
  <done>The realtime test projects pass, including the recorded open_status export, both Zod-derived recorded pairs, the rejected-keywords clone, all six non-default platform rows (configured-only and both-sides), enum-null and required-empty equivalence, scope guards, kept-keyword drift, the unchanged enum literal test, and the new const-ignored test. The existing "checks hosted name, parameter schema, and waiting for a result" test passes unchanged. Typecheck and build (attw, publint) are clean. The test file contains no real creator address. Two commits exist (RED test, GREEN fix) with no attribution lines.</done>
</task>

<task type="auto">
  <name>Task 2: Document what the check accepts and flags, then run full verification</name>
  <files>docs/integrations/elevenlabs-agents.md</files>
  <action>
In docs/integrations/elevenlabs-agents.md, find the paragraph that starts "Pass the deployed tool export and the runtime demo token to" and contains "Compare the actual exported client tools during deployment or CI." Add a new short paragraph immediately after that paragraph (before "Ask the agent to open the status panel"), so the existing paragraph's flow into "For a larger app" is not broken. Keep it to 1-3 sentences, wrapped at roughly 78 characters like the surrounding text, in the guide's plain, concise tone. It must say, per the locked decision:
- the check accepts the defaults ElevenLabs stores on each parameter and ignores keywords ElevenLabs does not store (name a few, for example `minLength`, `pattern`, `format`, `minimum`, `default`, and `const`), and Concierge still validates page-action arguments against the action's schema before the handler runs;
- it still reports a parameter that uses a dynamic variable, a constant value, or allowed values, or that ElevenLabs omits or fills in on the server;
- ElevenLabs requires a description on every parameter and rejects `$schema`, `additionalProperties`, `minItems`, `maxItems`, `uniqueItems`, and nullable `anyOf`, so register an ElevenLabs-compatible schema.
Do not change any other part of the guide, including the code sample.

Commit with message "docs: explain which ElevenLabs schema fields the tool check accepts". No Co-Authored-By or AI attribution lines. Do not push. Do not touch ROADMAP.md.

Then run the full verification list: pnpm --filter @full-self-browsing/concierge-realtime test, pnpm --filter @full-self-browsing/concierge-realtime typecheck, pnpm --filter @full-self-browsing/concierge-realtime build, node scripts/release/check.mjs source, and pnpm test (whole workspace). If any fails because of this plan's changes, fix it in the owning file and amend nothing; make a follow-up conventional commit instead.

Live re-verification against ElevenLabs is done by the orchestrator after execution. Make no network calls to ElevenLabs.
  </action>
  <verify>
    <automated>cd /Users/lakshman/conductor/workspaces/concierge/toronto && grep -q 'nullable `anyOf`' docs/integrations/elevenlabs-agents.md && grep -q 'uniqueItems' docs/integrations/elevenlabs-agents.md && grep -q 'dynamic variable' docs/integrations/elevenlabs-agents.md && node scripts/release/check.mjs source && pnpm test && test "$(git diff --name-only 6e44907..HEAD -- packages docs scripts .changeset | sort | tr '\n' ' ')" = "docs/integrations/elevenlabs-agents.md packages/concierge-realtime/src/elevenlabs/agents.ts packages/concierge-realtime/test/elevenlabs-agents.test.ts " && test -z "$(git log --format=%B 6e44907..HEAD | grep -Ei 'co-authored-by|generated with')" && test -z "$(git status --porcelain -- packages docs scripts .changeset)" && echo "task 2 ok"</automated>
  </verify>
  <done>The guide has a 1-3 sentence paragraph after the deployment-or-CI paragraph covering accepted defaults, ignored unstored keywords with local validation, always-flagged settings, the description requirement, and the rejected keywords including nullable anyOf. check.mjs source and the whole-workspace pnpm test pass. Since 6e44907, only agents.ts, the test file, and the guide changed under packages, docs, scripts, and .changeset (no changeset added). Three commits total, none with attribution lines; nothing pushed.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| ElevenLabs tool export to app deployment check | The export is provider-controlled data describing what the hosted model can call and with which parameters. The verifier is the app's gate that the deployed agent matches the app's tool contract. |
| Hosted model to Concierge dispatch | The model's tool arguments cross into the app. Concierge validates them with the action's Standard Schema before any handler runs. |
| Repository to public | Test fixtures are committed to a public MIT repo. |

## STRIDE Threat Register

| Threat ID | Category | Component | Disposition | Mitigation Plan |
|-----------|----------|-----------|-------------|-----------------|
| T-ouh-01 | Tampering | canonicalSchema platformDefaults (constant_value, dynamic_variable, is_system_provided, is_omitted, allowed_values, allowed_values_dynamic_variable) | mitigate | Ignore these fields only at their exact neutral value; any other value throws inside canonicalSchema, which the existing catch reports as parameters on either side. it.each covers all six fields, configured-only and both-sides. |
| T-ouh-02 | Tampering | unstoredKeywords (minLength, pattern, format, minimum, maximum, default, const, additionalProperties, minItems, maxItems, uniqueItems, ...) no longer compared | accept | ElevenLabs cannot store these (dropped or rejected), so comparing them can only produce false mismatches. Concierge still validates arguments with the action's Standard Schema before a handler runs, so the constraints stay enforced at dispatch. Names, type, properties, required, items, and non-null enum remain strict; drift tests on a recorded export prove it. |
| T-ouh-03 | Elevation of Privilege | Over-broad skipping (property names or enum literals that happen to match a skipped keyword) | mitigate | Every skip is guarded by position === "schema"; scope-guard tests cover properties named dynamic_variable and minLength and enum literals containing is_omitted. |
| T-ouh-04 | Tampering | Nullable anyOf and other unions | accept | Not normalized; stays a genuine mismatch, and the docs tell apps to register an ElevenLabs-compatible schema. |
| T-ouh-05 | Information Disclosure | Recorded open_status fixture in a public repo | mitigate | access_info.creator_name and creator_email are replaced with owner@example.com before inlining; Task 1 verify fails if any other creator value appears in the test file. No credentials exist in the fixtures. |
| T-ouh-06 | Denial of Service | Documented deployment check throws on every real agent | mitigate | This is the defect being fixed; the recorded real export and Zod-derived pairs now verify as []. |
</threat_model>

<verification>
Run from /Users/lakshman/conductor/workspaces/concierge/toronto:
1. pnpm --filter @full-self-browsing/concierge-realtime test: all pass, including the new recorded-export, platform-default, scope-guard, drift, and const-ignored tests
2. pnpm --filter @full-self-browsing/concierge-realtime typecheck: clean
3. pnpm --filter @full-self-browsing/concierge-realtime build: attw and publint stay clean
4. node scripts/release/check.mjs source: passes
5. pnpm test: whole workspace passes
6. git diff --name-only 6e44907..HEAD under packages, docs, scripts, .changeset lists exactly the three planned files; no changeset added
7. git log --format=%B 6e44907..HEAD contains no Co-Authored-By or AI attribution
8. Live re-verification (verify-tools.mjs, run-agents.mjs, probe export vs Zod source) is run by the orchestrator after execution, not by the executor
</verification>

<success_criteria>
- A correctly configured hosted agent's real tool export verifies as [] against the app's catalog, so the documented example no longer throws
- Neutral ElevenLabs platform fields, enum null, empty required, and keywords ElevenLabs drops or rejects are ignored symmetrically at schema positions only
- Non-default platform settings are always reported as parameters; kept-keyword drift is still reported; nullable anyOf is not normalized
- JSDoc and the integration guide state what the check tolerates and what it always flags
- Three atomic conventional commits (test, fix, docs) with no attribution lines; no changeset; nothing pushed; ROADMAP.md untouched
</success_criteria>

<output>
Create `.planning/quick/261215-ouh-accept-elevenlabs-stored-schema-defaults/261215-ouh-SUMMARY.md` when done. Record:
- The RED failures observed before the fix and the GREEN result after
- The final unstoredKeywords and platformDefaults contents, and that non-default platform values throw so they are flagged even when both sides carry them
- That the open_status fixture is verbatim except access_info.creator_name and creator_email, redacted to owner@example.com because the repo is public (do not write the real address)
- That nullable anyOf remains a mismatch by design, and that live re-verification is pending the orchestrator
</output>
</content>
</invoke>
