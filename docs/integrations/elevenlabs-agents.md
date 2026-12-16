# Hosted ElevenLabs Agents

Use a private ElevenLabs Agent for input, conversation, and playback. The
browser uses the public `WebRTCConnection` from `@elevenlabs/client` and a
conversation token issued by your server. Concierge receives native tool-call
IDs and checks page actions against the current catalog. This mode needs
ElevenLabs credentials only. [Conversation token API](https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get-webrtc-token)

## Configure the agent

Enable authentication on a test agent and select its voice in ElevenLabs.
Enable the `user_transcript`, `agent_response`, `agent_response_correction`,
`client_tool_call`, and `interruption` client events. Allow interruptions
during tool execution. For this example, give the agent the instruction
“When asked, open the service status panel and look up current service
health. Use both results to answer briefly.” [Client events](https://elevenlabs.io/docs/eleven-agents/customization/events/client-events)

Register these two tools as **Client** tools for the agent. Both use an
empty object parameter schema and **Wait for response**. ElevenLabs tool
config exports store this setting as `expects_response`.

| Name | Description |
|------|-------------|
| `open_status` | Open the local service status panel |
| `lookup_service_health` | Read current service health from the server |

Use `{ "type": "object", "properties": {}, "required": [] }` for each tool's
`parameters`. Attach both tools to the deployed agent version. The documented
conversation API has no operation to replace those tool schemas during a
call. When a user navigates, update the Concierge stage. A call to a tool
unavailable on the new page receives an error under its original call ID.
[Client tools](https://elevenlabs.io/docs/eleven-agents/customization/tools/client-tools) · [Client-to-server events](https://elevenlabs.io/docs/eleven-agents/customization/events/client-to-server-events)

## Run the status panel example

Install matching versions of `@full-self-browsing/concierge` and
`@full-self-browsing/concierge-realtime` in a Next.js App Router app. Also
install `@elevenlabs/client@1.40.1` and `zod`. Configure the server environment
for a local demo and generate a separate random demo access token.

```dotenv
DEMO_ACCESS_TOKEN=<random-local-demo-token>
ELEVENLABS_API_KEY=<server-key>
ELEVENLABS_AGENT_ID=<private-agent-id>
```

Add `app/api/hosted-status/route.ts`. Use your app's authentication and
tool authorization when deploying this outside the localhost demo.

```ts
import { createElevenLabsConversationToken } from
  "@full-self-browsing/concierge-realtime/elevenlabs/agents-server";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const token = process.env.DEMO_ACCESS_TOKEN;
  if (!token || request.headers.get("Authorization") !== `Bearer ${token}`) {
    return new Response(null, { status: 401 });
  }
  const op = new URL(request.url).searchParams.get("op");
  if (op === "lookup") {
    if ((await request.text()).trim() !== "{}") {
      return new Response(null, { status: 400 });
    }
    return Response.json({ ok: true, message: "All services are operational." });
  }
  if (op !== "token") return new Response(null, { status: 404 });
  try {
    const mint = createElevenLabsConversationToken({
      apiKey: process.env.ELEVENLABS_API_KEY ?? "",
      agentId: process.env.ELEVENLABS_AGENT_ID ?? "",
    });
    return Response.json({ conversationToken: await mint(request.signal) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return new Response(null, { status: request.signal.aborted ? 499 : 502 });
  }
}
```

Add this browser module as `app/hosted-status.ts`.

```ts
"use client";

import { WebRTCConnection } from "@elevenlabs/client";
import { createConcierge, defineAction } from "@full-self-browsing/concierge";
import type { AbortSignalLike } from "@full-self-browsing/concierge";
import { createRealtimeSession } from "@full-self-browsing/concierge-realtime";
import {
  createElevenLabsAgentsChannel,
  createElevenLabsAgentsProvider,
  verifyElevenLabsClientTools,
} from "@full-self-browsing/concierge-realtime/elevenlabs/agents";
import { z } from "zod";

export async function connectHostedStatus(
  demoToken: string,
  panel: HTMLElement,
  caption: HTMLElement,
  deployedTools: readonly unknown[],
) {
  const headers = { Authorization: `Bearer ${demoToken}` };
  const parameters = { type: "object" as const, properties: {}, required: [] };
  const openStatus = defineAction({
    name: "open_status",
    description: "Open the local service status panel.",
    schema: z.object({}).strict(),
    jsonSchema: parameters,
    redact: "drop",
    effects: { readOnly: false, destructive: false, idempotent: true },
    handler: () => {
      panel.hidden = false;
      return { ok: true, message: "The status panel is open." };
    },
  });
  const concierge = createConcierge({
    stages: [{
      id: "status",
      match: (context) => context.pathname === "/status",
      actions: [openStatus],
    }, {
      id: "elsewhere",
      match: (context) => context.pathname !== "/status",
      actions: [],
    }],
  });
  const initialContext = { pathname: "/status" };
  const hostTools = [{
    type: "function",
    name: "lookup_service_health",
    description: "Look up current service health.",
    parameters,
  }];
  const tools = [...concierge.resolveCatalog(initialContext).tools, ...hostTools];
  if (verifyElevenLabsClientTools(tools, deployedTools).length > 0) {
    throw new Error("The deployed ElevenLabs client tools do not match the app.");
  }

  async function lookup(args: string, signal: AbortSignalLike) {
    const request = new AbortController();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort);
    try {
      if (signal.aborted) abort();
      const response = await fetch("/api/hosted-status?op=lookup", {
        method: "POST", headers, body: args, signal: request.signal,
      });
      if (!response.ok) throw new Error("The lookup failed.");
      return await response.json();
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  const channel = createElevenLabsAgentsChannel({
    getConversationToken: async (signal) => {
      const response = await fetch("/api/hosted-status?op=token", {
        method: "POST", headers, signal,
      });
      if (!response.ok) throw new Error("The conversation could not start.");
      const { conversationToken } = await response.json();
      return conversationToken;
    },
    connect: (config) => WebRTCConnection.create(config),
  });
  return createRealtimeSession({
    concierge,
    channel,
    provider: createElevenLabsAgentsProvider(),
    sessionId: crypto.randomUUID(),
    initialContext,
    turnSource: "detected",
    consentGrade: "none",
    foreignTools: () => hostTools,
    executeForeignTool: (call, signal) => {
      if (call.name !== "lookup_service_health") throw new Error("Unknown host tool.");
      return lookup(call.arguments, signal);
    },
    onTranscript: (event) => {
      if (event.role === "agent" && event.status === "final") {
        caption.textContent = event.text;
      }
    },
    presentOutcome: async ({ failures }) => {
      caption.textContent = failures.map((failure) => failure.message).join(" ");
      return { outcome: "completed" };
    },
  });
}
```

Pass the deployed tool export and the runtime demo token to
`connectHostedStatus` from a Start button. Compare the actual exported client
tools during deployment or CI. For a larger app, collect the tool contracts
from every supported stage and the authenticated host tool registry.

The check accepts the defaults ElevenLabs stores on each parameter and ignores
keywords it does not store, such as `minLength`, `pattern`, `format`,
`minimum`, `default`, and `const`; Concierge still validates page-action
arguments against the action's schema before the handler runs. It still
reports a parameter that uses a dynamic variable, a constant value, or allowed
values, or that ElevenLabs omits or fills in on the server. ElevenLabs
requires a description on every parameter and rejects `$schema`,
`additionalProperties`, `minItems`, `maxItems`, `uniqueItems`, and
nullable `anyOf`, so register an ElevenLabs-compatible schema.

Ask the agent to open the status panel and check service health. Watch the
panel, listen to the agent's result, and check the caption. Use
`handle.session.setContext({ pathname: "/other" })` and check that a later
`open_status` call gets an unavailable result. Interrupt with a new spoken
turn or `handle.interrupt()`. Stop with `await handle.stop()` before starting
another connection.

## Browser support

- In live testing with `@elevenlabs/client` 1.40.1, the hosted Agents WebRTC
  connection worked in Chromium and Firefox: page action, host lookup,
  captions, typed turn, stale-call rejection, interruption, and teardown.
- In Playwright's WebKit, the SDK's LiveKit signalling WebSocket closed right
  after connecting, so `WebRTCConnection.create` never produced a connection.
- Concierge fails closed. The session reports a `channel_fault` diagnostic and
  status `failed`, and startup rejects with the generic start error.
- Real Safari has not been verified. Test it before offering hosted Agents to
  Safari users, or offer another mode there.
- The ElevenLabs speech path used by the text-to-speech mode (server synthesis
  and local playback) passed in Chromium, Firefox, and WebKit. See
  [the guide](./elevenlabs-tts.md).

## Correlation and delivery

- ElevenLabs supplies the client-tool call IDs. Each delivery is handled at
  most once per connection, and the result uses the same ID. Client tool
  results drive continuation at ElevenLabs. A new connection uses a fresh
  token and tool history.
- The WebRTC SDK owns media and reports provider conversation events. Manual
  interruption mutes the old rendition locally and waits for a fresh
  user turn and response before unmuting. After an ElevenLabs interruption
  event confirms the old turn's cutoff, one new typed input can also resume
  the session. Until that event arrives, resume with a spoken turn.
  Apps with an authorized
  provider-side stop endpoint can supply it as `stopTurn`. Authorize the
  actual conversation against the logged-in user on the server before
  issuing a stop request. [Stop turn API](https://elevenlabs.io/docs/api-reference/conversations/stop-turn)
- Captions and speaking status are conversation events. The adapter exposes
  consent grade `none` and supplies no playback completion evidence. Put
  sensitive checkout review and explicit human confirmation on screen.
- Use synthetic data for live smoke testing. Record the test agent and voice,
  the page action, lookup, interruption, caption, and teardown result.
  Keep the API key, token, and private transcript out of logs.
