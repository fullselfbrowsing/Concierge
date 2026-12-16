# Compatibility

Concierge 0.5 is a supported public preview. The five public packages form one
fixed release set and share runtime contract v4, the same contract as 0.4.

## Supported ranges

| Component | Supported range | Release certification |
| --- | --- | --- |
| Node.js | `>=22.12.0` | 22.12 floor consumer and Node 24 CI/publisher |
| `@full-self-browsing/concierge` | `^0.5.0` | Same patch as every adapter |
| `@full-self-browsing/concierge-dom` | `^0.5.0` | Installed consumer cell; imports with no DOM present |
| `@full-self-browsing/concierge-realtime` | `^0.5.0` | Installed consumer cell; root, `openai`/`webrtc`/`websocket`, and `elevenlabs/tts`/`elevenlabs/playback`/`elevenlabs/agents`/`elevenlabs/agents-server` subpaths |
| React | `^18.2.0 || ^19.0.0` | 18.2 and 19.2 lines |
| React DOM | `^18.2.0 || ^19.0.0` | Matches React |
| Svelte | `^5.0.0` | 5.0 floor and current 5.56.9 |
| AI SDK core (`ai`) | `^6.0.0 || ^7.0.0` | 6.0.0, current 6.x, 7.0.0, current 7.x |
| TypeScript | Declarations target modern strict TypeScript | Package type tests run with `skipLibCheck: false` |
| Module format | ESM only | Node ESM, bundler, SSR, and exact-tarball checks |

The package engine is deliberately higher than AI SDK 6's own Node floor so
the fixed package family has one runtime contract. Node 22.12 is the consumer
floor; contributing with the pinned pnpm requires Node 22.13 or newer. Trusted
npm publishing requires Node 22.14 or newer and uses Node 24.

## AI SDK stacks in the 0.5.0 release gate

| Cell | `ai` | `@ai-sdk/react` | OpenRouter provider | Purpose |
| --- | ---: | ---: | ---: | --- |
| AI 6 adapter floor | 6.0.0 | — | — | Public adapter peer floor |
| AI 6 full-stack floor | 6.0.3 | 3.0.0 | 2.0.0 | First mutually compatible provider stack |
| AI 6 current | 6.0.253 | 3.0.256 | 2.10.0 | Exact-archive Next compatibility |
| AI 7 floor | 7.0.0 | 4.0.0 | 3.0.0 | Public major floor |
| AI 7 current | 7.0.64 | 4.0.67 | 3.0.0 | Canonical example and exact-archive Next build |

OpenRouter is an example dependency, not part of the adapter's public peer
contract. Other AI SDK providers can consume the same `ToolSet`.

## Framework and runtime boundaries

- The package roots for React and Svelte are server-safe. Import client
  lifecycle bindings from `/client` and `/client.svelte` respectively.
- `@full-self-browsing/concierge/ai-sdk/server` is Node/server code and resolves
  to a fail-closed unavailable module under the browser condition.
- `@full-self-browsing/concierge/ai-sdk/browser` needs WebCrypto. Its IndexedDB
  replay store additionally needs a browser IndexedDB implementation.
- `@full-self-browsing/concierge/openai-realtime` is runtime-neutral and owns no
  WebRTC, audio, credential, transcript, or network capability.
- `@full-self-browsing/concierge-dom` is the framework-neutral visible-element
  registry. It never searches the document; it only returns elements the
  application registered.
- `@full-self-browsing/concierge-realtime` owns the voice session, delivery
  ledger, and optional WebRTC/WebSocket channels. Core's
  `/openai-realtime` entry remains a codec only.
- `@full-self-browsing/concierge-realtime/elevenlabs/tts` and
  `/elevenlabs/agents-server` are server helpers. They resolve to a fail-closed
  unavailable module under the `browser` condition alone, and to the real
  helper when `workerd`, `worker`, or `edge-light` is also active. The release
  gate checks this resolution from the packed archive. It does not run the
  helpers inside an edge runtime.
- Hosted ElevenLabs Agents use the app-installed `@elevenlabs/client` WebRTC
  connection. Live testing with 1.40.1 passed in Chromium and Firefox and
  failed to connect in Playwright's WebKit, where Concierge fails closed. Real
  Safari is unverified. See
  [the hosted Agents guide](./docs/integrations/elevenlabs-agents.md#browser-support).
- The full Next example declares the Node runtime. Edge deployment is not part
  of the 0.5 support matrix.
- CommonJS output and `require()` are not supported. Use ESM imports.

The release gate installs the packed public set into foreign temporary
consumers. Both framework cells carry all five archives and verify that every
public entry can be imported during ESM server rendering, typechecks with
`skipLibCheck: false`, and resolves the same physical core from the consumer
and each adapter. `concierge-dom` and `concierge-realtime` are imported there
with no DOM present, which is what proves neither reaches `document` or a
transport at module scope. The
sealed AI 7 example then exercises the signed bridge in Chromium, Firefox, and
WebKit before the OIDC publish job can start.

## Version mixing

Do not mix contract-v3 and contract-v4 packages. All adapters keep core as a
peer dependency, and every runtime entry checks contract v4 before registration
or dispatch.

Do not mix 0.4 and 0.5 packages either. Both use contract v4, so the runtime
check does not catch that mix, but each 0.5 adapter's `^0.5.0` core peer does.
Upgrade the set and regenerate the lockfile together:

```sh
pnpm up @full-self-browsing/concierge@^0.5 \
  @full-self-browsing/concierge-react@^0.5 \
  @full-self-browsing/concierge-svelte@^0.5 \
  @full-self-browsing/concierge-dom@^0.5 \
  @full-self-browsing/concierge-realtime@^0.5

pnpm why @full-self-browsing/concierge
```

The final command should converge on one physical core version. See the
[0.4-to-0.5 migration guide](./docs/migrations/0.4-to-0.5.md) for realtime
changes. Upgrades from contract v3 should also read the
[0.3-to-0.4 migration guide](./docs/migrations/0.3-to-0.4.md) for API changes
and backward-compatible adoption guidance.
