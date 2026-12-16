import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

const EXPORT_BLOCK = /^export\s*\{([^}]*)\}\s*;?\s*$/gm;

interface Surface {
  readonly names: readonly string[];
  readonly values: readonly string[];
  readonly types: readonly string[];
}

function readSurface(relative: string): Surface {
  const url = new URL(relative, import.meta.url);
  const path = fileURLToPath(url);
  if (!existsSync(path)) {
    throw new Error(
      `${path} is missing. This guard reads the BUILT declaration file. Run \`pnpm build\` first.`,
    );
  }
  const source = readFileSync(path, "utf8");
  const blocks = [...source.matchAll(EXPORT_BLOCK)];
  if (blocks.length === 0) {
    throw new Error(
      `no trailing \`export { … };\` statement found in ${relative}`,
    );
  }
  const entries = blocks
    .flatMap((block) => (block[1] ?? "").split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replace(/\s+as\s+\w+$/u, ""));
  return {
    names: entries.map((entry) => entry.replace(/^type\s+/, "")),
    values: entries.filter((entry) => !/^type\s/.test(entry)),
    types: entries
      .filter((entry) => /^type\s/.test(entry))
      .map((entry) => entry.replace(/^type\s+/, "")),
  };
}

const ROOT_VALUES = [
  "createRealtimeDeliveryLedger",
  "createRealtimeTurnLedger",
  "createStopIntentClassifier",
  "createRealtimeSession",
] as const;

const ROOT_TYPES = [
  "RealtimeBatchSource",
  "RealtimeBargeInPolicy",
  "RealtimeCatalogPublication",
  "RealtimeChannel",
  "RealtimeChannelFault",
  "RealtimeChannelState",
  "RealtimeDeliveryEvidence",
  "RealtimeDeliveryLedger",
  "RealtimeDeliveryLedgerConfig",
  "RealtimeDiagnostic",
  "RealtimeDiagnosticCode",
  "RealtimeForeignTool",
  "RealtimeForeignToolCall",
  "RealtimePlaybackEvent",
  "RealtimePlaybackSource",
  "RealtimeProvider",
  "RealtimeRuntimeStatus",
  "RealtimeResponseRequest",
  "RealtimeSessionHandle",
  "RealtimeSessionOptions",
  "RealtimeSignal",
  "RealtimeSpeechOutput",
  "RealtimeSpeechReply",
  "RealtimeStopIntentClassifier",
  "RealtimeTranscriptEvent",
  "RealtimeToolResultEvent",
  "RealtimeTurnLedger",
  "RealtimeTurnLedgerConfig",
  "RealtimeWireEvent",
  "StopIntentOptions",
] as const;

beforeAll(() => {
  for (const relative of [
    "../dist/index.d.ts",
    "../dist/openai/index.d.ts",
    "../dist/webrtc/index.d.ts",
    "../dist/websocket/index.d.ts",
    "../dist/elevenlabs/tts.d.ts",
    "../dist/elevenlabs/playback.d.ts",
    "../dist/elevenlabs/agents.d.ts",
    "../dist/elevenlabs/agents-server.d.ts",
    "../dist/elevenlabs/server-unavailable.js",
  ]) {
    if (!existsSync(fileURLToPath(new URL(relative, import.meta.url)))) {
      throw new Error(
        `packages/concierge-realtime/${relative.slice(3)} is missing. Run \`pnpm build\` first.`,
      );
    }
  }
});

describe("the published export surface of concierge-realtime", () => {
  it("pins the vendor-neutral root independently of provider entry points", () => {
    const surface = readSurface("../dist/index.d.ts");
    expect([...surface.values].sort()).toEqual([...ROOT_VALUES].sort());
    expect([...surface.types].sort()).toEqual([...ROOT_TYPES].sort());
  });

  it("pins ./openai at createOpenAIRealtimeProvider and OpenAIRealtimeProviderOptions", () => {
    const surface = readSurface("../dist/openai/index.d.ts");
    expect(surface.names).toHaveLength(2);
    expect(surface.names).toEqual(
      expect.arrayContaining([
        "createOpenAIRealtimeProvider",
        "OpenAIRealtimeProviderOptions",
      ]),
    );
    expect(surface.values).toContain("createOpenAIRealtimeProvider");
  });

  it("pins ./webrtc at the channel factory and five negotiation types", () => {
    const surface = readSurface("../dist/webrtc/index.d.ts");
    expect(surface.names).toHaveLength(6);
    expect(surface.names).toEqual(
      expect.arrayContaining([
        "createWebRTCRealtimeChannel",
        "WebRTCNegotiationRequest",
        "WebRTCNegotiationAnswer",
        "WebRTCRealtimeChannelOptions",
        "WebRTCMediaControls",
        "WebRTCRealtimeChannel",
      ]),
    );
    expect(surface.values).toContain("createWebRTCRealtimeChannel");
  });

  it("pins ./websocket at createWebSocketRealtimeChannel and its options type", () => {
    const surface = readSurface("../dist/websocket/index.d.ts");
    expect(surface.names).toHaveLength(2);
    expect(surface.names).toEqual(
      expect.arrayContaining([
        "createWebSocketRealtimeChannel",
        "WebSocketRealtimeChannelOptions",
      ]),
    );
    expect(surface.values).toContain("createWebSocketRealtimeChannel");
  });

  it("keeps synthesis, playback, and hosted Agents on separate subpaths", async () => {
    const [tts, playback, agents, server] = await Promise.all([
      import("../dist/elevenlabs/tts.js"),
      import("../dist/elevenlabs/playback.js"),
      import("../dist/elevenlabs/agents.js"),
      import("../dist/elevenlabs/agents-server.js"),
    ]);
    expect(Object.keys(tts)).toEqual(["createElevenLabsTts"]);
    expect(Object.keys(playback)).toEqual(["createElevenLabsSpeechOutput"]);
    expect(Object.keys(agents).sort()).toEqual([
      "createElevenLabsAgentsChannel",
      "createElevenLabsAgentsProvider",
      "verifyElevenLabsClientTools",
    ]);
    expect(Object.keys(server)).toEqual(["createElevenLabsConversationToken"]);
  });
});

const PACKAGE_DIRECTORY = fileURLToPath(new URL("..", import.meta.url));

const REAL_MESSAGES = [
  "ElevenLabs synthesis requires an API key, voice ID, and model ID.",
  "Configure an ElevenLabs agent and server API key.",
] as const;

const STUB_MESSAGES = [
  "Create the ElevenLabs synthesizer on the server.",
  "Mint the ElevenLabs conversation token on the server.",
] as const;

// Every row is a real bundler condition SET. Node activates only the
// conditions it is given, so a lone `worker`, `workerd`, or `edge-light`
// resolves the real helper even with `browser` ordered first. Only a set that
// also carries `browser` reproduces what edge bundlers actually do.
const RESOLUTION_CASES = Object.freeze([
  Object.freeze({
    label: "Cloudflare Workers (Wrangler)",
    conditions: Object.freeze(["workerd", "worker", "browser"]),
    expected: REAL_MESSAGES,
  }),
  Object.freeze({
    label: "SvelteKit Cloudflare adapter",
    conditions: Object.freeze(["worker", "browser"]),
    expected: REAL_MESSAGES,
  }),
  Object.freeze({
    label: "Next.js edge runtime",
    conditions: Object.freeze(["edge-light", "worker", "browser"]),
    expected: REAL_MESSAGES,
  }),
  Object.freeze({
    label: "client bundle",
    conditions: Object.freeze(["browser"]),
    expected: STUB_MESSAGES,
  }),
]);

const PROBE = `
const { createElevenLabsTts } = await import(
  "@full-self-browsing/concierge-realtime/elevenlabs/tts"
);
const { createElevenLabsConversationToken } = await import(
  "@full-self-browsing/concierge-realtime/elevenlabs/agents-server"
);
const capture = (call) => {
  try {
    call();
    return "did not throw";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
process.stdout.write(
  JSON.stringify([
    capture(() => createElevenLabsTts({ apiKey: "", voiceId: "", modelId: "" })),
    capture(() => createElevenLabsConversationToken({ agentId: "", apiKey: "" })),
  ]),
);
`;

function probe(conditions: readonly string[]): unknown {
  const environment = { ...process.env };
  delete environment.NODE_OPTIONS;
  const stdout = execFileSync(
    process.execPath,
    [
      ...conditions.map((condition) => `--conditions=${condition}`),
      "--input-type=module",
      "--eval",
      PROBE,
    ],
    { cwd: PACKAGE_DIRECTORY, encoding: "utf8", env: environment },
  );
  return JSON.parse(stdout);
}

describe("server-only ElevenLabs subpaths under edge-runtime resolution", () => {
  it("orders every server-runtime condition ahead of the browser guard", () => {
    const manifest = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../package.json", import.meta.url)),
        "utf8",
      ),
    ) as { exports: Record<string, Record<string, string>> };
    for (const name of ["tts", "agents-server"] as const) {
      const entry = manifest.exports[`./elevenlabs/${name}`];
      expect(entry).toBeDefined();
      // Node and bundlers pick the FIRST key matching any active condition,
      // so `browser` must follow every server-runtime condition.
      expect(Object.keys(entry ?? {})).toEqual([
        "types",
        "workerd",
        "worker",
        "edge-light",
        "browser",
        "default",
      ]);
      expect(entry).toEqual({
        types: `./dist/elevenlabs/${name}.d.ts`,
        workerd: `./dist/elevenlabs/${name}.js`,
        worker: `./dist/elevenlabs/${name}.js`,
        "edge-light": `./dist/elevenlabs/${name}.js`,
        browser: "./dist/elevenlabs/server-unavailable.js",
        default: `./dist/elevenlabs/${name}.js`,
      });
    }
  });

  it.each(RESOLUTION_CASES)(
    "resolves the $label condition set to the expected implementation",
    ({ conditions, expected }) => {
      expect(probe(conditions)).toEqual([...expected]);
    },
  );
});
