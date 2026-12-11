# Realtime session package

`@full-self-browsing/concierge-realtime` runs a provider channel and owns turn
identity, interruption, and delivery evidence. Each response binds the catalog
that the provider acknowledged when the response started. Hosted providers
with statically configured tools use the live local catalog on each call.

The core `@full-self-browsing/concierge/openai-realtime` entry remains a
protocol codec only. The realtime package consumes that codec; it does not fork
it.

```ts
import { createRealtimeSession } from "@full-self-browsing/concierge-realtime";
import { createOpenAIRealtimeProvider } from "@full-self-browsing/concierge-realtime/openai";
import { createWebRTCRealtimeChannel } from "@full-self-browsing/concierge-realtime/webrtc";

const channel = createWebRTCRealtimeChannel({ negotiate });
const provider = createOpenAIRealtimeProvider({
  sessionType: "realtime",
  replyMode: "act-then-speak",
});
const handle = await createRealtimeSession({
  concierge,
  channel,
  provider,
  presentOutcome,
  initialContext,
  sessionId: "session-1",
  turnSource: "explicit",
  foreignTools: () => appToolDefinitions,
  executeForeignTool: (call, signal) => runAuthenticatedHostTool(call, signal),
});
```

A WebRTC app supplies `negotiate` to post SDP and return the remote answer.
Call `handle.session.setContext(ctx)` on navigation and `handle.stop()` on
teardown. Pass an abort signal to cancel startup. Call `beginTurn` from a
human input event in explicit mode. With detected turns, speech and typed
input open a new turn under the transport's weaker provenance.

The optional host executor receives raw arguments, call and turn IDs, and a
cancellation signal. Register only tools that the app authenticates and
validates on its server. Page actions go through Concierge core. A caller can
publish `foreignTools` alone when it owns execution elsewhere.

In act-then-speak mode, tool selection is silent and the session renders one
finished reply. Supply `replyText` for app-authored wording, `transcriptPolicy`
to withhold private replies, and `onPlayback` for the player lifecycle. An app
may schedule one continuation through `requestContinuationAfterPlayback`
when its action policy permits. Delivery-dependent effects require the
correlated playback result.

- [OpenAI Realtime codec](./openai-realtime.md)
- [OpenAI with ElevenLabs text-to-speech](./elevenlabs-tts.md)
- [Hosted ElevenLabs Agents](./elevenlabs-agents.md)
