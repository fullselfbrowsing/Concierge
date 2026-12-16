import { asRecord, ownData } from "../host.js";

export interface ElevenLabsConversationTokenOptions {
  readonly apiKey: string;
  readonly agentId: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

const TOKEN_URL = "https://api.elevenlabs.io/v1/convai/conversation/token";
const TOKEN_ERROR = "ElevenLabs did not issue a conversation token.";

/** Create a server-only token minter for one configured private agent. */
export function createElevenLabsConversationToken(
  options: ElevenLabsConversationTokenOptions,
): (signal?: AbortSignal) => Promise<string> {
  const { agentId, apiKey } = options;
  if (agentId.trim() === "" || apiKey.trim() === "") {
    throw new Error("Configure an ElevenLabs agent and server API key.");
  }
  const url = new URL(TOKEN_URL);
  url.searchParams.set("agent_id", agentId);
  return async (signal?: AbortSignal): Promise<string> => {
    try {
      const request = options.fetch ?? globalThis.fetch;
      const response = await request(url.href, {
        method: "GET",
        headers: { "xi-api-key": apiKey, accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: signal ?? null,
      });
      if (!response.ok) throw new Error(TOKEN_ERROR);
      const payload: unknown = await response.json();
      const object = asRecord(payload);
      const token = object === null ? undefined : ownData(object, "token");
      if (typeof token !== "string" || token.trim() === "") throw new Error(TOKEN_ERROR);
      return token;
    } catch {
      // The upstream response may contain credentials or private configuration.
      throw new Error(TOKEN_ERROR);
    }
  };
}
