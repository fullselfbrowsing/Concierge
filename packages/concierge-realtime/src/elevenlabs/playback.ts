import type { AbortSignalLike } from "@full-self-browsing/concierge";
import type { RealtimeSpeechOutput, RealtimeSpeechReply } from "../types.js";

export interface ElevenLabsSpeechOutputOptions {
  /** Fetch audio from the app's authenticated synthesis route. */
  readonly synthesize: (reply: RealtimeSpeechReply, signal: AbortSignal) => Promise<Blob>;
}

async function playAudio(blob: Blob, signal: AbortSignal, onStarted?: () => void): Promise<void> {
  if (blob.size === 0) throw new Error("The speech response was empty.");

  const player = new Audio();
  const url = URL.createObjectURL(blob);
  let unsubscribe: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const onEnded = (): void => {
        if (player.ended) resolve();
      };
      const onError = (): void => {
        reject(new Error("Browser speech playback failed."));
      };
      const onAbort = (): void => {
        player.pause();
        reject(signal.reason);
      };
      if (onStarted) player.addEventListener("playing", onStarted, { once: true });
      player.addEventListener("ended", onEnded);
      player.addEventListener("error", onError);
      signal.addEventListener("abort", onAbort, { once: true });
      unsubscribe = () => {
        if (onStarted) player.removeEventListener("playing", onStarted);
        player.removeEventListener("ended", onEnded);
        player.removeEventListener("error", onError);
        signal.removeEventListener("abort", onAbort);
      };

      signal.throwIfAborted();
      player.src = url;
      void player.play().catch(onError);
    });
    signal.throwIfAborted();
  } finally {
    unsubscribe?.();
    try {
      player.pause();
      player.removeAttribute("src");
      player.load();
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Plays one reply at a time and resolves after the local audio ends. */
export function createElevenLabsSpeechOutput(
  options: ElevenLabsSpeechOutputOptions,
): RealtimeSpeechOutput {
  let active: AbortController | undefined;

  return {
    async speak(reply: RealtimeSpeechReply, signal: AbortSignalLike, onStarted?: () => void): Promise<void> {
      if (signal.aborted) throw new DOMException("Speech was interrupted.", "AbortError");

      active?.abort();
      const controller = new AbortController();
      active = controller;
      const relayAbort = (): void => controller.abort();
      let unsubscribeAbort: (() => void) | undefined;
      try {
        signal.addEventListener("abort", relayAbort);
        if (signal.aborted) controller.abort();

        const synthesis = Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          return options.synthesize(reply, controller.signal);
        });
        const interrupted = new Promise<never>((_resolve, reject) => {
          controller.signal.throwIfAborted();
          const onAbort = (): void => reject(controller.signal.reason);
          controller.signal.addEventListener("abort", onAbort, { once: true });
          unsubscribeAbort = () => controller.signal.removeEventListener("abort", onAbort);
        });
        const blob = await Promise.race([synthesis, interrupted]);
        controller.signal.throwIfAborted();
        await playAudio(blob, controller.signal, onStarted);
      } finally {
        unsubscribeAbort?.();
        signal.removeEventListener("abort", relayAbort);
        if (active === controller) active = undefined;
      }
    },
  };
}
