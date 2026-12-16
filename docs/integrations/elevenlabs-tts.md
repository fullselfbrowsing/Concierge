# OpenAI Realtime with ElevenLabs speech

Use OpenAI for voice input, reasoning, and tool calls. Set the provider's
`replyMode` to `"act-then-speak"` and give the Concierge session an ElevenLabs
speech output. The browser sends the finished reply to your authenticated
synthesis route and plays the response. Keep the ElevenLabs API key and the
selected voice and model on the server. [ElevenLabs streaming API](https://elevenlabs.io/docs/api-reference/text-to-speech/stream)

## Run the status panel example

Add matching versions of `@full-self-browsing/concierge` and
`@full-self-browsing/concierge-realtime` and install `zod` in a Next.js App
Router app. Put the following settings in its server environment. Use an
ElevenLabs voice provisioned for your account and an OpenAI Realtime model.
Generate a separate random token to access the demo routes on localhost.

```dotenv
DEMO_ACCESS_TOKEN=<random-local-demo-token>
OPENAI_API_KEY=<server-key>
OPENAI_REALTIME_MODEL=<realtime-model>
ELEVENLABS_API_KEY=<server-key>
ELEVENLABS_VOICE_ID=<voice-id>
ELEVENLABS_MODEL_ID=eleven_multilingual_v2
```

Add `app/api/status-voice/route.ts`. In an application, use its existing
authentication for the session, host tool, and synthesis requests.

```ts
import { createElevenLabsTts } from
  "@full-self-browsing/concierge-realtime/elevenlabs/tts";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const token = process.env.DEMO_ACCESS_TOKEN;
  if (!token || request.headers.get("Authorization") !== `Bearer ${token}`) {
    return new Response(null, { status: 401 });
  }

  const op = new URL(request.url).searchParams.get("op");
  try {
    if (op === "lookup") {
      return Response.json({ ok: true, message: "All services are operational." });
    }
    if (op === "speech") {
      const text = await request.text();
      if (!text.trim() || text.length > 2000) {
        return new Response(null, { status: 400 });
      }
      const synthesize = createElevenLabsTts({
        apiKey: process.env.ELEVENLABS_API_KEY ?? "",
        voiceId: process.env.ELEVENLABS_VOICE_ID ?? "",
        modelId: process.env.ELEVENLABS_MODEL_ID ?? "",
      });
      return await synthesize(text, request.signal);
    }
    if (op !== "session") return new Response(null, { status: 404 });

    const form = new FormData();
    form.set("sdp", await request.text());
    form.set("session", JSON.stringify({
      type: "realtime",
      model: process.env.OPENAI_REALTIME_MODEL,
      output_modalities: ["text"],
      instructions: "Open the status panel and check service health when asked. "
        + "Use the tools before describing the result. Keep your final reply brief.",
      audio: { input: { turn_detection: { type: "semantic_vad" } } },
    }));
    const call = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: form,
      signal: request.signal,
    });
    if (!call.ok) return new Response(null, { status: 502 });
    return new Response(call.body, { headers: { "Content-Type": "application/sdp" } });
  } catch {
    return new Response(null, { status: request.signal.aborted ? 499 : 502 });
  }
}
```

Add the client code below to `app/status-voice.ts`. The page action opens a
local panel through Concierge. The host tool reads service health through the
authenticated server route.

```ts
import { createConcierge, defineAction } from "@full-self-browsing/concierge";
import type { AbortSignalLike } from "@full-self-browsing/concierge";
import { createRealtimeSession } from "@full-self-browsing/concierge-realtime";
import { createElevenLabsSpeechOutput } from
  "@full-self-browsing/concierge-realtime/elevenlabs/playback";
import { createOpenAIRealtimeProvider } from
  "@full-self-browsing/concierge-realtime/openai";
import { createWebRTCRealtimeChannel } from
  "@full-self-browsing/concierge-realtime/webrtc";
import { z } from "zod";

export async function connectStatusVoice(
  token: string,
  panel: HTMLElement,
  caption: HTMLElement,
) {
  async function post<T>(
    op: "session" | "speech" | "lookup",
    body: string,
    signal: AbortSignalLike,
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);
    try {
      if (signal.aborted) abort();
      const response = await fetch(`/api/status-voice?op=${op}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("The status assistant request failed.");
      return await read(response);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  const openStatus = defineAction({
    name: "open_status",
    description: "Open the service status panel.",
    schema: z.object({}).strict(),
    jsonSchema: { type: "object", additionalProperties: false },
    redact: "drop",
    effects: { readOnly: false, destructive: false, idempotent: true },
    handler: () => {
      panel.hidden = false;
      return { ok: true, message: "The status panel is open." };
    },
  });
  const concierge = createConcierge({
    stages: [{ id: "status", match: () => true, actions: [openStatus] }],
  });

  return createRealtimeSession({
    concierge,
    initialContext: { pathname: "/status" },
    sessionId: crypto.randomUUID(),
    turnSource: "detected",
    provider: createOpenAIRealtimeProvider({
      sessionType: "realtime",
      replyMode: "act-then-speak",
    }),
    channel: createWebRTCRealtimeChannel({
      negotiate: async ({ sdp, signal }) => ({
        sdp: await post("session", sdp, signal, (response) => response.text()),
      }),
    }),
    foreignTools: () => [{
      type: "function",
      name: "lookup_service_health",
      description: "Look up the current service health on the server.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    }],
    executeForeignTool: ({ name, arguments: args }, signal) => {
      if (name !== "lookup_service_health") throw new Error("Unknown host tool.");
      return post("lookup", args, signal, (response) => response.json());
    },
    speechOutput: createElevenLabsSpeechOutput({
      synthesize: (reply, signal) =>
        post("speech", reply.text, signal, (response) => response.blob()),
    }),
    onTranscript: (event) => {
      if (event.role === "agent" && event.status !== "discarded") {
        caption.textContent = event.text;
      }
      if (event.role === "agent" && event.status === "discarded") {
        caption.textContent = "";
      }
    },
    presentOutcome: async ({ failures }) => {
      caption.textContent = failures.map((failure) => failure.message).join(" ");
      return { outcome: "completed" };
    },
  });
}
```

Call `connectStatusVoice(token, panel, caption)` from a Start button so the
browser can request microphone access. Pass the runtime demo token and the
page's status panel and caption elements. Ask, “Open the status panel and tell
me whether services are operational.” The panel opens, the host lookup returns
its result, and the finished reply plays in the configured ElevenLabs voice.
Wire an Interrupt button to `handle.interrupt()` and a Stop button and page
cleanup to `handle.stop()`.

## Delivery

Synthesis can stream from ElevenLabs to your server while the browser adapter
collects the MP3 into a blob for the local player. Its promise resolves only
after that player ends. Cancelling a rendition aborts the request or stops the
player and releases the audio URL. The session correlates the delivery result
with its originating reply and turn.

Playback supplies delivery evidence. Keep the consequential action's review
surface and explicit human confirmation in your app.
