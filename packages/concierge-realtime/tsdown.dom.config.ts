import { defineConfig } from "tsdown";

export default defineConfig({
  entry: [
    "src/webrtc/index.ts",
    "src/websocket/index.ts",
    "src/elevenlabs/tts.ts",
    "src/elevenlabs/playback.ts",
    "src/elevenlabs/agents.ts",
    "src/elevenlabs/agents-server.ts",
    "src/elevenlabs/server-unavailable.ts",
  ],
  format: ["esm"],
  platform: "browser",
  dts: true,
  clean: false,
  outDir: "dist",
  tsconfig: "tsconfig.dom.json",
  deps: {
    neverBundle: ["@full-self-browsing/concierge"],
  },
  publint: { level: "error" },
  attw: { level: "error", profile: "esm-only" },
});
