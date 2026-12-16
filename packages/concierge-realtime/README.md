# `@full-self-browsing/concierge-realtime`

Realtime session runtime for
[`@full-self-browsing/concierge`](https://github.com/fullselfbrowsing/Concierge).
It opens a bidirectional event channel and owns delivery evidence, turn
identity, and interruption. Core admits and dispatches app-declared actions.

A realtime session is a **client-authority** path. This package signs nothing
and is not server authorization. Irreversible work still needs a server-side
check.

```ts
import { createRealtimeSession } from "@full-self-browsing/concierge-realtime";
import { createOpenAIRealtimeProvider } from "@full-self-browsing/concierge-realtime/openai";
import { createWebRTCRealtimeChannel } from "@full-self-browsing/concierge-realtime/webrtc";

// Example: a CRM posts SDP from `negotiate` and calls `beginTurn` from a keypress.
const channel = createWebRTCRealtimeChannel({ negotiate });
const provider = createOpenAIRealtimeProvider({ sessionType: "realtime" });
const handle = await createRealtimeSession({
  concierge,
  channel,
  provider,
  presentOutcome,
  initialContext,
  sessionId: "session-1",
  turnSource: "explicit",
});
```

Subpaths:

- `.` — vendor-neutral runtime, ledgers, and stop-intent classifier (DOM-free)
- `./openai` — provider that consumes core's `openai-realtime` codec
- `./webrtc` — browser peer-connection channel (mic, peer, audio element only)
- `./websocket` — browser WebSocket channel
- `./elevenlabs/tts` — server-side ElevenLabs speech synthesis
- `./elevenlabs/playback` — cancellable browser playback for a speech sink
- `./elevenlabs/agents` — private hosted-agent channel and tool configuration
- `./elevenlabs/agents-server` — server-side conversation-token factory

See the [Realtime integration guide](https://github.com/fullselfbrowsing/Concierge/blob/main/docs/integrations/realtime.md)
for ordered host tools, act-then-speak mode, and the two ElevenLabs examples.

Install the same version as `@full-self-browsing/concierge`. Upgrading from
0.4? See the [0.4 to 0.5 migration guide](https://github.com/fullselfbrowsing/Concierge/blob/main/docs/migrations/0.4-to-0.5.md).

Requires Node 22.12 or newer and core contract v4.
