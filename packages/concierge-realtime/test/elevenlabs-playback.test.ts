import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElevenLabsSpeechOutput } from "../src/elevenlabs/playback.js";
import type { RealtimeSpeechReply } from "../src/types.js";

class ControlledAudio extends EventTarget {
  static players: ControlledAudio[] = [];
  src = "";
  ended = false;
  play = vi.fn(async () => {});
  pause = vi.fn();
  load = vi.fn();

  constructor() {
    super();
    ControlledAudio.players.push(this);
  }

  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }

  finish(): void {
    this.ended = true;
    this.dispatchEvent(new Event("ended"));
  }
}

const reply = { responseId: "response-1", userTurnId: "turn-1", text: "Opened the report." };
const audio = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" });

beforeEach(() => {
  ControlledAudio.players = [];
  vi.stubGlobal("Audio", ControlledAudio);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ElevenLabs browser playback", () => {
  it("delivers once the local player drains and releases its object URL", async () => {
    const synthesize = vi.fn(async (_reply: RealtimeSpeechReply, _signal: AbortSignal) => audio);
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL");
    const output = createElevenLabsSpeechOutput({ synthesize });
    const delivered = vi.fn();
    const started = vi.fn();
    const playback = output.speak(reply, new AbortController().signal, started).then(delivered);
    await vi.waitFor(() => expect(ControlledAudio.players).toHaveLength(1));
    const [player] = ControlledAudio.players;
    const url = player.src;
    expect(synthesize).toHaveBeenCalledExactlyOnceWith(reply, expect.any(AbortSignal));
    expect(player.play).toHaveBeenCalledOnce();
    expect(started).not.toHaveBeenCalled();
    player.dispatchEvent(new Event("playing"));
    player.dispatchEvent(new Event("playing"));
    expect(started).toHaveBeenCalledOnce();

    player.dispatchEvent(new Event("ended"));
    await Promise.resolve();
    expect(delivered).not.toHaveBeenCalled();

    player.finish();
    await playback;
    expect(delivered).toHaveBeenCalledOnce();
    expect(player.src).toBe("");
    expect(player.load).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("settles interruption while audio is downloading and ignores a late response", async () => {
    let finishDownload: (value: Blob) => void = () => {};
    const response = new Promise<Blob>((resolve) => { finishDownload = resolve; });
    const synthesize = vi.fn((_reply: RealtimeSpeechReply, _signal: AbortSignal) => response);
    const output = createElevenLabsSpeechOutput({ synthesize });
    const session = new AbortController();
    const interrupted = expect(output.speak(reply, session.signal)).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledOnce());

    session.abort();
    expect(synthesize.mock.calls[0][1].aborted).toBe(true);
    await interrupted;
    finishDownload(audio);
    await Promise.resolve();
    expect(ControlledAudio.players).toHaveLength(0);
  });

  it("stops the player on interruption and ignores a late end event", async () => {
    const output = createElevenLabsSpeechOutput({ synthesize: async () => audio });
    const session = new AbortController();
    const interrupted = expect(output.speak(reply, session.signal)).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(ControlledAudio.players).toHaveLength(1));
    const [player] = ControlledAudio.players;

    session.abort();
    expect(player.pause).toHaveBeenCalled();
    player.finish();
    await interrupted;
    expect(player.src).toBe("");
  });

  it("supersedes an ongoing rendition before starting the next one", async () => {
    const output = createElevenLabsSpeechOutput({ synthesize: async () => audio });
    const { signal } = new AbortController();
    const interrupted = expect(output.speak(reply, signal)).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(ControlledAudio.players).toHaveLength(1));

    const next = output.speak({ ...reply, responseId: "response-2" }, signal);
    await interrupted;
    expect(ControlledAudio.players[0].src).toBe("");
    await vi.waitFor(() => expect(ControlledAudio.players).toHaveLength(2));
    ControlledAudio.players[1].finish();
    await next;
  });

  it("fails closed when the local player reports a decode failure", async () => {
    const output = createElevenLabsSpeechOutput({ synthesize: async () => audio });
    const playback = output.speak(reply, new AbortController().signal);
    const failed = expect(playback).rejects.toThrow("Browser speech playback failed.");
    await vi.waitFor(() => expect(ControlledAudio.players).toHaveLength(1));
    const [player] = ControlledAudio.players;
    player.dispatchEvent(new Event("error"));
    await failed;
    expect(player.src).toBe("");
  });
});
