import { createConcierge } from "@full-self-browsing/concierge";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenAIRealtimeProvider } from "../src/openai/index.js";
import { createRealtimeSession } from "../src/session.js";
import type { RealtimeProvider, RealtimeSessionOptions, RealtimeSignal } from "../src/types.js";
import { action, createFakeChannel, createTestProvider, presentOutcome, resetContract } from "./fixtures.js";

const ACTIVE = { page: "active" };

function fakeProvider(overrides: Partial<RealtimeProvider> = {}): RealtimeProvider {
  return {
    ...createTestProvider(),
    decode: (value): RealtimeSignal => value as RealtimeSignal,
    encodeForeignToolResult: (call, result) => ({ type: "host.result", callId: call.callId, result }),
    ...overrides,
  };
}

function complete(fake: ReturnType<typeof createFakeChannel>, id: string, names: string[], text = ""): void {
  fake.emit({
    kind: "response.completed",
    responseId: id,
    raw: {
      responseId: id, text,
      calls: names.map((name, outputIndex) => ({ name, outputIndex, callId: id + "-" + outputIndex, arguments: "{}" })),
    },
  });
}

function response(fake: ReturnType<typeof createFakeChannel>, id: string, names: string[], text?: string): void {
  fake.emit({ kind: "response.created", responseId: id });
  complete(fake, id, names, text);
}

async function open(overrides: Partial<RealtimeSessionOptions> = {}, handler = vi.fn(() => ({ ok: true, message: "Done." }))) {
  const fake = createFakeChannel();
  const handle = await createRealtimeSession({
    channel: fake.channel,
    provider: fakeProvider(),
    concierge: createConcierge({
      stages: [{
        id: "active", match: (ctx) => ctx.page === "active",
        actions: [action("lookup", handler)],
      }],
    }),
    initialContext: ACTIVE,
    presentOutcome,
    sessionId: "session",
    turnSource: "detected",
    ...overrides,
  });
  fake.emit({ kind: "turn.started", turnId: "turn" });
  return { fake, handle, handler };
}

beforeEach(resetContract);

describe("Realtime session admission and recovery", () => {
  it("requires the response's acknowledged catalog even if the first ack arrives before completion", async () => {
    const fake = createFakeChannel(false);
    const handler = vi.fn(() => ({ ok: true, message: "Done." }));
    const starting = createRealtimeSession({
      concierge: createConcierge({ stages: [{ id: "active", match: () => true, actions: [action("lookup", handler)] }] }),
      channel: fake.channel, provider: fakeProvider(), presentOutcome,
      initialContext: ACTIVE, sessionId: "session", turnSource: "detected",
    });
    await vi.waitFor(() => expect(fake.sent[0]?.type).toBe("session.update"));
    fake.emit({ kind: "turn.started", turnId: "turn" });
    fake.emit({ kind: "response.created", responseId: "too-early" });
    fake.emit({ kind: "session.configured", correlationId: fake.sent[0]?.event_id });
    const handle = await starting;
    complete(fake, "too-early", ["lookup"]);
    response(fake, "after-ack", ["lookup"]);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    await handle.stop();
  });

  it("does not execute an acknowledged old action after a rejected navigation update", async () => {
    const { fake, handle, handler } = await open();
    fake.setAutoAck(false);
    fake.emit({ kind: "response.created", responseId: "old-page" });
    handle.session.setContext({ page: "new" });
    const update = fake.sent.findLast((event) => event.type === "session.update");
    fake.emit({ kind: "session.rejected", correlationId: update?.event_id, recoverable: true });
    complete(fake, "old-page", ["lookup"]);
    await vi.waitFor(() => expect(fake.sent.some((event) => event.type === "conversation.item.create")).toBe(true));
    expect(handler).not.toHaveBeenCalled();
    await handle.stop();
  });

  it("recovers from OpenAI request races and closes on session expiry", async () => {
    const openAI = createOpenAIRealtimeProvider({ sessionType: "realtime" });
    const provider = fakeProvider({
      decode: (event) => (event as { type: unknown }).type === "error"
        ? openAI.decode(event)
        : event as RealtimeSignal,
    });
    const { fake, handle, handler } = await open({ provider });
    for (const code of ["response_cancel_not_active", "conversation_already_has_active_response"]) {
      fake.emit({ type: "error", error: { code, event_id: "failed-request" } });
      expect(fake.channel.state).toBe("open");
    }
    response(fake, "new-response", ["lookup"]);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    fake.emit({ type: "error", error: { code: "session_expired" } });
    await vi.waitFor(() => expect(handle.status()).toBe("failed"));
    expect(fake.channel.state).toBe("closed");
  });
});

describe("Mixed tool response", () => {
  it("dispatches page, host, page and correlates exactly one follow-up on duplicate completion", async () => {
    const order: string[] = [];
    const { fake, handle } = await open({
      foreignTools: () => [{ name: "inventory" }, { name: "lookup" }],
      executeForeignTool: async (call, signal) => {
        expect(signal.aborted).toBe(false);
        expect(call).toMatchObject({ name: "inventory", userTurnId: "turn", sessionId: "session", callId: "mixed-1" });
        order.push("host");
        return { inventory: 3 };
      },
    }, vi.fn(() => { order.push("page"); return { ok: true, message: "Done." }; }));
    response(fake, "mixed", ["lookup", "inventory", "lookup"]);
    response(fake, "mixed", ["lookup", "inventory", "lookup"]);
    await vi.waitFor(() => expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(1));
    expect(order).toEqual(["page", "host", "page"]);
    expect(fake.sent.filter((event) => event.type === "host.result")).toEqual([
      { type: "host.result", callId: "mixed-1", result: { inventory: 3 } },
    ]);
    await handle.stop();
  });

  it("aborts an uncooperative host and drops the remaining calls and stale output", async () => {
    let aborted = false;
    const executor = vi.fn((_call, signal) => {
      signal.addEventListener("abort", () => { aborted = true; });
      return new Promise(() => {});
    });
    const { fake, handle, handler } = await open({
      foreignTools: () => [{ name: "inventory" }],
      executeForeignTool: executor,
    });
    response(fake, "blocked", ["inventory", "lookup"]);
    await vi.waitFor(() => expect(executor).toHaveBeenCalledOnce());
    fake.emit({ kind: "turn.started", turnId: "next" });
    response(fake, "new", ["lookup"]);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    expect(aborted).toBe(true);
    expect(fake.sent.some((event) => event.type === "host.result")).toBe(false);
    await handle.stop();
  });
});

describe("Silent selection and correlated playback", () => {
  const native = createOpenAIRealtimeProvider({ sessionType: "realtime", replyMode: "act-then-speak" });
  const provider = fakeProvider({
    id: "openai",
    correlatesResponseRequests: true,
    encodeSpeech: native.encodeSpeech,
    encodeFollowUp: native.encodeFollowUp,
    extractReply: (raw) => ({ text: (raw as { text?: string }).text ?? "", discardEvents: [] }),
  });

  function deferredConcierge(reports: Array<{ responseId: string; outcome: string }>) {
    return createConcierge({
      stages: [{
        id: "active", match: () => true,
        actions: [{
          ...action("lookup", () => ({ ok: true, message: "Done." })),
          handler: ({ meta }) => {
            meta.deferUntilDelivered?.((report) => reports.push(report));
            return { ok: true, message: "Done." };
          },
        }],
      }],
    });
  }

  it("arms each tool origin only after one private rendition drains and issues one continuation", async () => {
    const reports: Array<{ responseId: string; outcome: string }> = [];
    const onTranscript = vi.fn();
    const { fake, handle } = await open({
      concierge: deferredConcierge(reports), provider, onTranscript,
      transcriptPolicy: () => "private",
      replyText: () => "Use the app-authored reply.",
    });
    response(fake, "first", ["lookup"], "hidden selection one");
    await vi.waitFor(() => expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(1));
    response(fake, "second", ["lookup"], "hidden selection two");
    await vi.waitFor(() => expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(2));
    expect(handle.requestContinuationAfterPlayback("Continue the approved walkthrough.")).toBe(true);
    expect(handle.requestContinuationAfterPlayback("Send duplicate")).toBe(false);
    response(fake, "selected", [], "model draft");
    const request = fake.sent.findLast((event) => event.type === "response.create");
    expect(JSON.stringify(request)).toContain("Use the app-authored reply.");
    expect(reports).toEqual([]);
    fake.emit({ kind: "response.created", responseId: "native-audio", requestId: request?.event_id });
    fake.emit({ kind: "response.transcript", responseId: "native-audio", text: "private audio" });
    fake.emit({ kind: "playback", event: { kind: "started", responseId: "native-audio" } });
    fake.emit({ kind: "playback", event: { kind: "drained", responseId: "native-audio" } });
    fake.emit({ kind: "playback", event: { kind: "drained", responseId: "native-audio" } });
    expect(reports.map(({ responseId, outcome }) => [responseId, outcome])).toEqual([
      ["first", "completed"], ["second", "completed"],
    ]);
    expect(onTranscript.mock.calls.filter(([event]) => event.role === "agent")).toEqual([]);
    expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(4);
    await handle.stop();
  });

  it("cancels custom speech and never acknowledges the old turn after an interruption", async () => {
    const reports: Array<{ responseId: string; outcome: string }> = [];
    let finish: () => void = () => {};
    let aborted = false;
    const speak = vi.fn((_reply, signal) => {
      signal.addEventListener("abort", () => { aborted = true; });
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    const { fake, handle } = await open({
      concierge: deferredConcierge(reports), provider, speechOutput: { speak },
    });
    response(fake, "review", ["lookup"]);
    await vi.waitFor(() => expect(fake.sent.some((event) => event.type === "response.create")).toBe(true));
    expect(handle.requestContinuationAfterPlayback("Continue only when heard.")).toBe(true);
    response(fake, "selection", [], "Read the summary.");
    await vi.waitFor(() => expect(speak).toHaveBeenCalledOnce());
    expect(speak.mock.calls[0]?.[0]).toEqual({ responseId: "selection", userTurnId: "turn", text: "Read the summary." });
    expect(reports).toEqual([]);
    fake.emit({ kind: "turn.started", turnId: "new" });
    finish();
    expect(aborted).toBe(true);
    expect(reports.map(({ outcome }) => outcome)).toEqual(["interrupted"]);
    expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(1);
    await handle.stop();
  });
});

it("opens a fresh typed turn without waiting for ASR", async () => {
  const onTranscript = vi.fn();
  const executor = vi.fn(() => ({ count: 1 }));
  const { fake, handle } = await open({
    onTranscript,
    foreignTools: () => [{ name: "inventory" }],
    executeForeignTool: executor,
  });
  expect(handle.sendUserText("Find inventory.")).toBe(true);
  response(fake, "typed-response", ["inventory"]);
  await vi.waitFor(() => expect(executor).toHaveBeenCalledOnce());
  const typedTurnId = executor.mock.calls[0]?.[0].userTurnId;
  expect(typedTurnId).not.toBe("turn");
  expect(onTranscript).toHaveBeenCalledWith(expect.objectContaining({
    turnId: typedTurnId, role: "human", status: "final", text: "Find inventory.",
  }));
  await handle.stop();
});

it("stops the session after a terminal page action and withholds later host work", async () => {
  const handler = vi.fn(() => ({ ok: true, message: "Finished." }));
  const executor = vi.fn(() => ({ count: 1 }));
  const { fake, handle } = await open({
    concierge: createConcierge({ stages: [{
      id: "active", match: () => true,
      actions: [{ ...action("finish", handler), terminal: true }],
    }] }),
    foreignTools: () => [{ name: "inventory" }],
    executeForeignTool: executor,
  });
  response(fake, "terminal", ["finish", "inventory"]);
  await vi.waitFor(() => expect(handle.status()).toBe("closed"));
  expect(handler).toHaveBeenCalledOnce();
  expect(executor).not.toHaveBeenCalled();
  expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(0);
});

it("revokes deferred effects when a result cannot be sent", async () => {
  const report = vi.fn();
  const { fake, handle } = await open({
    concierge: createConcierge({ stages: [{
      id: "active", match: () => true,
      actions: [{
        ...action("lookup", () => ({ ok: true, message: "Done." })),
        handler: ({ meta }) => {
          meta.deferUntilDelivered?.(report);
          return { ok: true, message: "Done." };
        },
      }],
    }] }),
  });
  fake.setSendResult(false);
  response(fake, "send-failure", ["lookup"]);
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(expect.objectContaining({
    responseId: "send-failure", outcome: "interrupted",
  })));
  expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(0);
  await handle.stop();
});

it("settles a host result as unavailable when navigation supersedes its catalog", async () => {
  let finish: (result: unknown) => void = () => {};
  const executor = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
  const { fake, handle, handler } = await open({
    foreignTools: () => [{ name: "inventory" }],
    executeForeignTool: executor,
  });
  response(fake, "old-stage", ["inventory", "lookup"]);
  await vi.waitFor(() => expect(executor).toHaveBeenCalledOnce());
  handle.session.setContext({ page: "new" });
  finish({ confidential: "old stage" });
  await vi.waitFor(() => expect(fake.sent).toContainEqual({
    type: "host.result", callId: "old-stage-0",
    result: expect.objectContaining({ code: "tool_unavailable" }),
  }));
  expect(handler).not.toHaveBeenCalled();
  expect(JSON.stringify(fake.sent)).not.toContain("old stage");
  expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(1);
  await handle.stop();
});
