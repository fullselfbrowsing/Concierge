import { describe, expect, it, vi } from "vitest";
import { createElevenLabsTts } from "../src/elevenlabs/tts.js";

const config = { apiKey: "example-key", voiceId: "example-voice", modelId: "eleven_multilingual_v2" };

describe("ElevenLabs TTS synthesis", () => {
  it("streams the configured audio through a response with application-owned headers", async () => {
    const upstream = new Response(new Uint8Array([1, 2, 3]), {
      headers: { "x-provider-request-id": "upstream-only" },
    });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(upstream);
    const synthesize = createElevenLabsTts({ ...config, fetch });
    const { signal } = new AbortController();
    const audio = await synthesize("Your document is ready.", signal);

    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL("https://api.elevenlabs.io/v1/text-to-speech/example-voice/stream?output_format=mp3_44100_128"),
      {
        method: "POST",
        headers: {
          "xi-api-key": config.apiKey,
          "content-type": "application/json",
          accept: "audio/mpeg",
        },
        body: JSON.stringify({ text: "Your document is ready.", model_id: config.modelId }),
        redirect: "error",
        signal,
      },
    );
    expect(audio.body).toBe(upstream.body);
    expect(audio.headers.get("content-type")).toBe("audio/mpeg");
    expect(audio.headers.get("cache-control")).toBe("no-store");
    expect(audio.headers.has("x-provider-request-id")).toBe(false);
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("cancels upstream fetch and rejects before exposing partial delivery", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const controller = new AbortController();
    const synthesize = createElevenLabsTts({ ...config, fetch });
    const failed = expect(synthesize("A reply.", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    controller.abort();
    await failed;

    await expect(synthesize("Already interrupted.", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("discards failed upstream content and emits a bounded error", async () => {
    const cancel = vi.fn();
    const upstream = new Response(new ReadableStream({ cancel }), {
      status: 422,
      statusText: "Private response metadata",
    });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(upstream);
    const synthesize = createElevenLabsTts({ ...config, fetch });

    await expect(synthesize("A reply.", new AbortController().signal)).rejects.toThrow(
      "ElevenLabs speech synthesis failed.",
    );
    expect(cancel).toHaveBeenCalledOnce();
  });
});
