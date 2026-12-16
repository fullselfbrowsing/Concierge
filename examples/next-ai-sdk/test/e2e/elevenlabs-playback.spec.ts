import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const ORIGIN = "http://concierge-speech.test";

function wave(seconds: number): Buffer {
  const rate = 16_000;
  const bytes = rate * seconds * 2;
  const buffer = Buffer.alloc(44 + bytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(bytes, 40);
  return buffer;
}

async function openPlayer(page: Page, seconds: number): Promise<void> {
  const resolve = createRequire(import.meta.url).resolve;
  const playerModule = resolve("@full-self-browsing/concierge-realtime/elevenlabs/playback");
  await page.route(`${ORIGIN}/playback.js`, (route) =>
    route.fulfill({ path: playerModule, contentType: "text/javascript" })
  );
  await page.route(`${ORIGIN}/speech`, (route) =>
    route.fulfill({ body: wave(seconds), contentType: "audio/wav" })
  );
  await page.route(`${ORIGIN}/`, (route) => route.fulfill({
    contentType: "text/html",
    body: `
      <button id="speak" disabled>Speak</button>
      <button id="interrupt">Interrupt</button>
      <output id="events"></output>
      <output id="released"></output>
      <script type="module">
        import { createElevenLabsSpeechOutput } from "./playback.js";
        const events = [];
        const record = (event) => {
          events.push(event);
          document.querySelector("#events").textContent = events.join(" ");
        };
        let player;
        window.Audio = new Proxy(window.Audio, {
          construct(target, args) {
            player = Reflect.construct(target, args);
            player.addEventListener("playing", () => record("playing"), { once: true });
            player.addEventListener("ended", () => record("ended"), { once: true });
            return player;
          },
        });

        const output = createElevenLabsSpeechOutput({
          async synthesize(_reply, signal) {
            return (await fetch("/speech", { signal })).blob();
          },
        });
        const controller = new AbortController();
        const speak = document.querySelector("#speak");
        speak.disabled = false;
        speak.addEventListener("click", async () => {
          speak.disabled = true;
          try {
            await output.speak(
              { responseId: "reply", userTurnId: "turn", text: "The report is open." },
              controller.signal,
              () => record("started"),
            );
            record("delivered");
          } catch (error) {
            record(error.name === "AbortError" ? "interrupted" : "failed");
          }
          document.querySelector("#released").textContent =
            player?.paused && !player.hasAttribute("src") ? "yes" : "no";
        }, { once: true });
        document.querySelector("#interrupt").addEventListener("click", () => controller.abort());
      </script>
    `,
  }));
  await page.goto(ORIGIN);
}

test("reports delivery after the actual browser audio ends", async ({ page }) => {
  await openPlayer(page, 0.5);
  await page.getByRole("button", { name: "Speak" }).click();
  await expect(page.locator("#events")).toHaveText("playing started ended delivered");
  await expect(page.locator("#released")).toHaveText("yes");
});

test("stops actual browser audio without reporting delivery", async ({ page }) => {
  await openPlayer(page, 4);
  await page.getByRole("button", { name: "Speak" }).click();
  await expect(page.locator("#events")).toHaveText("playing started");
  await page.getByRole("button", { name: "Interrupt" }).click();
  await expect(page.locator("#events")).toHaveText("playing started interrupted");
  await expect(page.locator("#released")).toHaveText("yes");
});
