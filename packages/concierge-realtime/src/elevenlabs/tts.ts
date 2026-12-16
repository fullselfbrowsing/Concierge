export interface ElevenLabsTtsOptions {
  readonly apiKey: string;
  readonly voiceId: string;
  readonly modelId: string;
  readonly fetch?: typeof globalThis.fetch;
}

export type ElevenLabsTts = (text: string, signal: AbortSignal) => Promise<Response>;

/** Creates a server-side synthesizer that returns a streaming MP3 response. */
export function createElevenLabsTts(options: ElevenLabsTtsOptions): ElevenLabsTts {
  const apiKey = options.apiKey.trim();
  const voiceId = options.voiceId.trim();
  const modelId = options.modelId.trim();
  if (!apiKey || !voiceId || !modelId || voiceId === "." || voiceId === "..") {
    throw new Error("ElevenLabs synthesis requires an API key, voice ID, and model ID.");
  }

  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`);
  url.searchParams.set("output_format", "mp3_44100_128");

  return async (text, signal): Promise<Response> => {
    signal.throwIfAborted();
    if (!text.trim()) throw new Error("ElevenLabs synthesis requires text.");

    const fetchSpeech = options.fetch ?? globalThis.fetch;
    let response: Response;
    try {
      response = await fetchSpeech(url, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "content-type": "application/json",
          accept: "audio/mpeg",
        },
        body: JSON.stringify({ text, model_id: modelId }),
        redirect: "error",
        signal,
      });
    } catch {
      signal.throwIfAborted();
      throw new Error("ElevenLabs speech synthesis failed.");
    }

    const body = response.body;
    if (signal.aborted || !response.ok || body === null) {
      void body?.cancel().catch(() => {});
      signal.throwIfAborted();
      throw new Error("ElevenLabs speech synthesis failed.");
    }

    return new Response(body, {
      headers: { "content-type": "audio/mpeg", "cache-control": "no-store" },
    });
  };
}
