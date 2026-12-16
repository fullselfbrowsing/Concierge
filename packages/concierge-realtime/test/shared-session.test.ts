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
    fake.emit({ kind: "response.created", responseId: "second", requestId: fake.sent.at(-1)?.event_id });
    complete(fake, "second", ["lookup"], "hidden selection two");
    await vi.waitFor(() => expect(fake.sent.filter((event) => event.type === "response.create")).toHaveLength(2));
    expect(handle.requestContinuationAfterPlayback("Continue the approved walkthrough.")).toBe(true);
    expect(handle.requestContinuationAfterPlayback("Send duplicate")).toBe(false);
    fake.emit({ kind: "response.created", responseId: "selected", requestId: fake.sent.at(-1)?.event_id });
    complete(fake, "selected", [], "model draft");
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

it("invalidates old responses and correlates stop commands to the explicit turn that owned the input", async () => {
  const stopIntent = vi.fn((text: string) => text === "stop");
  const { fake, handle, handler } = await open({ turnSource: "explicit", stopIntent });
  handle.beginTurn("first");
  fake.emit({ kind: "turn.started", turnId: "audio-one" });
  fake.emit({ kind: "response.created", responseId: "old" });
  handle.beginTurn("second");
  complete(fake, "old", ["lookup"]);
  fake.emit({ kind: "turn.transcribed", turnId: "audio-one", text: "stop" });
  expect(stopIntent).not.toHaveBeenCalled();
  response(fake, "current", ["lookup"]);
  await vi.waitFor(() => expect(fake.sent.some((e) => e.type === "response.create")).toBe(true));
  expect(handler).toHaveBeenCalledTimes(1);
  expect(fake.sent.some((e) => e.call_id === "old-0")).toBe(false);
  const before = fake.sent.length;
  fake.emit({ kind: "turn.transcribed", turnId: "audio-two", text: "stop" });
  expect(stopIntent).toHaveBeenCalledExactlyOnceWith("stop");
  expect(fake.sent.slice(before)).toEqual([{ type: "response.cancel" }]);
  await handle.stop();
});

it.each(["completed-first", "drained-first"])("returns to listening after ordinary playback (%s)", async (order) => {
  const { fake, handle } = await open();
  fake.emit({ kind: "response.created", responseId: "r" });
  fake.emit({ kind: "playback", event: { kind: "started", responseId: "r" } });
  if (order === "completed-first") complete(fake, "r", []);
  fake.emit({ kind: "playback", event: { kind: "drained", responseId: "r" } });
  if (order === "drained-first") complete(fake, "r", []);
  expect(handle.status()).toBe("listening");
  await handle.stop();
});

it("keeps host playback running across barge-in until its real drain", async () => {
  const interrupt = vi.fn();
  const onPlayback = vi.fn();
  const { fake, handle } = await open({
    provider: fakeProvider({ playback: "host-signalled" }),
    playbackSource: { deliveryEvidence: "buffer-drain", onPlayback: () => () => {}, interrupt },
    bargeIn: { stopRendition: false }, onPlayback,
  });
  fake.emit({ kind: "response.created", responseId: "audio" });
  fake.emit({ kind: "playback", event: { kind: "started", responseId: "audio" } });
  fake.emit({ kind: "turn.started", turnId: "next" });
  expect(interrupt).not.toHaveBeenCalled();
  expect(onPlayback.mock.calls.map(([e]) => e.kind)).toEqual(["started"]);
  fake.emit({ kind: "playback", event: { kind: "drained", responseId: "audio" } });
  expect(onPlayback.mock.calls.map(([e]) => e.kind)).toEqual(["started", "drained"]);
  await handle.stop();
});

it("withholds a page result when navigation is waiting for its catalog acknowledgement", async () => {
  const onToolResult = vi.fn();
  const result = Promise.withResolvers<{ ok: true; message: string }>();
  const handler = vi.fn(() => result.promise);
  const { fake, handle } = await open({
    concierge: createConcierge({ stages: [{
      id: "active", match: (ctx) => ctx.page === "active",
      actions: [{ ...action("lookup", () => ({ ok: true, message: "" })), handler }],
    }] }),
    provider: fakeProvider({
      encodeToolResults: (outcome) => outcome.rows.map((row) => ({ type: "result", result: row.result })),
    }),
    onToolResult,
  });
  fake.setAutoAck(false);
  response(fake, "old-page", ["lookup"]);
  await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
  handle.session.setContext({ page: "new" });
  result.resolve({ ok: true, message: "old-page data" });
  await vi.waitFor(() => expect(onToolResult).toHaveBeenCalledOnce());
  expect(onToolResult.mock.calls[0]?.[0].result).toMatchObject({ ok: false, reason: "catalog_stale" });
  expect(fake.sent).toContainEqual({ type: "result", result: expect.objectContaining({ reason: "catalog_stale" }) });
  expect(JSON.stringify(fake.sent)).not.toContain("old-page data");
  await handle.stop();
});

it.each(["drain", "interrupt", "failure"])("records external speech in OpenAI history only after delivery (%s)", async (ending) => {
  const provider = createOpenAIRealtimeProvider({ sessionType: "realtime", replyMode: "act-then-speak" });
  const playback = Promise.withResolvers<void>();
  const speak = vi.fn(() => playback.promise);
  const { fake, handle } = await open({
    provider: { ...provider, decode: (event) => (event as RealtimeSignal).kind ? event as RealtimeSignal : provider.decode(event) },
    speechOutput: { speak }, replyText: () => "Would you like a receipt?",
  });
  fake.emit({ type: "response.created", response: { id: "r" } });
  fake.emit({ type: "response.done", response: { id: "r", status: "completed", output: [{
    id: "draft", type: "message", role: "assistant", content: [{ type: "output_text", text: "Draft question." }],
  }] } });
  await vi.waitFor(() => expect(speak).toHaveBeenCalledOnce());
  expect(fake.sent).toContainEqual({ type: "conversation.item.delete", item_id: "draft" });
  const history = () => fake.sent.filter((event) => event.type === "conversation.item.create");
  expect(history()).toEqual([]);
  if (ending === "interrupt") handle.interrupt();
  if (ending === "failure") playback.reject(new Error("playback failed"));
  else playback.resolve();
  await vi.waitFor(() => expect(handle.status()).toBe("listening"));
  expect(history()).toEqual(ending === "drain" ? [{
    type: "conversation.item.create",
    item: { role: "assistant", type: "message", content: [{ type: "output_text", text: "Would you like a receipt?" }] },
  }] : []);
  await handle.stop();
});

it("replaces buffered page output if a later host call is overtaken by navigation", async () => {
  const host = Promise.withResolvers<string>();
  const executor = vi.fn(() => host.promise);
  const { fake, handle } = await open({
    provider: fakeProvider({ encodeToolResults: (outcome) => outcome.rows.map((row) => ({ type: "page.result", result: row.result })) }),
    foreignTools: () => [{ name: "inventory" }], executeForeignTool: executor,
  });
  response(fake, "mixed", ["lookup", "inventory"]);
  await vi.waitFor(() => expect(executor).toHaveBeenCalledOnce());
  handle.session.setContext({ page: "new" });
  host.resolve("old inventory");
  await vi.waitFor(() => expect(fake.sent.some((event) => event.type === "response.create")).toBe(true));
  expect(fake.sent.filter((event) => event.type === "page.result")).toEqual([{
    type: "page.result", result: expect.objectContaining({ ok: false, reason: "catalog_stale" }),
  }]);
  expect(JSON.stringify(fake.sent)).not.toContain("old inventory");
  await handle.stop();
});

it("plays the next turn after retained external speech finishes", async () => {
  const first = Promise.withResolvers<void>();
  const speak = vi.fn().mockImplementationOnce(() => first.promise).mockResolvedValue(undefined);
  const { fake, handle } = await open({
    provider: fakeProvider({ extractReply: (raw) => ({ text: (raw as { text: string }).text, discardEvents: [] }) }),
    speechOutput: { speak }, bargeIn: { stopRendition: false },
  });
  response(fake, "old", [], "First reply");
  await vi.waitFor(() => expect(speak).toHaveBeenCalledOnce());
  fake.emit({ kind: "turn.started", turnId: "second" });
  response(fake, "new", [], "Second reply");
  expect(speak.mock.calls[0]?.[1].aborted).toBe(false);
  first.resolve();
  await vi.waitFor(() => expect(speak).toHaveBeenCalledTimes(2));
  expect(speak.mock.calls[1]?.[0].text).toBe("Second reply");
  await handle.stop();
});

it("stops the remaining page calls when navigation precedes acknowledgement", async () => {
  const pending = Promise.withResolvers<{ ok: true; message: string }>();
  const first = vi.fn(() => pending.promise);
  const second = vi.fn(() => ({ ok: true, message: "Second action ran." }));
  const { fake, handle } = await open({
    concierge: createConcierge({ stages: [{
      id: "page", match: (ctx) => ctx.page === "active",
      actions: [{ ...action("first", second), handler: first }, action("second", second)],
    }] }),
  });
  fake.setAutoAck(false);
  response(fake, "batch", ["first", "second"]);
  await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
  handle.session.setContext({ page: "away" });
  pending.resolve({ ok: true, message: "First action finished." });
  await vi.waitFor(() => expect(fake.sent.some((e) => e.type === "response.create")).toBe(true));
  expect(second).not.toHaveBeenCalled();
  await handle.stop();
});

it.each(["completed", "interrupted"] as const)("waits for %s presentation of synthesized stale failures", async (outcome) => {
  const presentation = Promise.withResolvers<{ outcome: "completed" | "interrupted" }>();
  const present = vi.fn(() => presentation.promise);
  const { fake, handle } = await open({ presentOutcome: present });
  fake.setAutoAck(false);
  fake.emit({ kind: "response.created", responseId: "stale" });
  handle.session.setContext({ page: "away" });
  complete(fake, "stale", ["lookup"]);
  await vi.waitFor(() => expect(present).toHaveBeenCalledExactlyOnceWith({
    failures: [{ callId: "stale-0", reason: "catalog_stale", message: expect.any(String) }],
  }));
  expect(fake.sent.some((e) => e.call_id === "stale-0")).toBe(false);
  presentation.resolve({ outcome });
  await vi.waitFor(() => expect(handle.status()).toBe("listening"));
  expect(fake.sent.some((e) => e.call_id === "stale-0")).toBe(outcome === "completed");
  expect(fake.sent.some((e) => e.type === "response.create")).toBe(outcome === "completed");
  await handle.stop();
});

it("revokes delivery for a rejected follow-up while an unrelated reply plays", async () => {
  const report = vi.fn();
  const playback = Promise.withResolvers<void>();
  const speak = vi.fn(() => playback.promise);
  const { fake, handle } = await open({
    provider: fakeProvider({
      correlatesResponseRequests: true,
      encodeFollowUp: (_request, id) => ({ type: "response.create", event_id: id }),
      extractReply: (raw) => ({ text: (raw as { text: string }).text, discardEvents: [] }),
    }),
    speechOutput: { speak },
    concierge: createConcierge({ stages: [{ id: "page", match: () => true, actions: [{
      ...action("review", () => ({ ok: true, message: "Review." })),
      handler: ({ meta }) => {
        meta.deferUntilDelivered?.(report);
        return { ok: true, message: "Review." };
      },
    }] }] }),
  });
  response(fake, "review", ["review"]);
  await vi.waitFor(() => expect(fake.sent.at(-1)?.type).toBe("response.create"));
  const requestId = fake.sent.at(-1)?.event_id;
  response(fake, "unrelated", [], "Welcome.");
  await vi.waitFor(() => expect(speak).toHaveBeenCalledOnce());
  fake.emit({ kind: "error", recoverable: true, message: "Already active.", requestId });
  expect(report).toHaveBeenCalledExactlyOnceWith({ responseId: "review", outcome: "interrupted" });
  playback.resolve();
  await vi.waitFor(() => expect(handle.status()).toBe("listening"));
  expect(report).toHaveBeenCalledOnce();
  await handle.stop();
});

it("interrupts host audio queued before the first playback event", async () => {
  const interrupt = vi.fn();
  const { fake, handle } = await open({
    provider: fakeProvider({ playback: "host-signalled" }),
    playbackSource: { deliveryEvidence: "buffer-drain", onPlayback: () => () => {}, interrupt },
  });
  fake.emit({ kind: "response.created", responseId: "buffered" });
  fake.emit({ kind: "response.transcript", responseId: "buffered", text: "Buffered reply" });
  complete(fake, "buffered", []);
  handle.interrupt();
  expect(interrupt).toHaveBeenCalledExactlyOnceWith("buffered");
  await handle.stop();
});

it.each(["drained", "cleared"])("resumes native speech after retained audio is %s", async (kind) => {
  const provider = fakeProvider({
    encodeSpeech: (text, requestId) => ({ type: "speak", text, requestId }),
    extractReply: (raw) => ({ text: (raw as { text: string }).text, discardEvents: [] }),
  });
  const { fake, handle } = await open({ provider, bargeIn: { stopRendition: false } });
  response(fake, "first", [], "First");
  fake.emit({ kind: "response.created", responseId: "audio", requestId: fake.sent.at(-1)?.requestId });
  fake.emit({ kind: "playback", event: { kind: "started", responseId: "audio" } });
  fake.emit({ kind: "turn.started", turnId: "second" });
  response(fake, "second", [], "Second");
  expect(fake.sent.filter((e) => e.type === "speak")).toHaveLength(1);
  fake.emit({ kind: "playback", event: { kind, responseId: "audio" } });
  expect(fake.sent.filter((e) => e.type === "speak").map((e) => e.text)).toEqual(["First", "Second"]);
  await handle.stop();
});

it("waits for the speech sink's start notification and withholds it on synthesis failure", async () => {
  const synthesis = Promise.withResolvers<void>();
  const speak = vi.fn(() => synthesis.promise);
  const onPlayback = vi.fn();
  const { fake, handle } = await open({
    provider: fakeProvider({ extractReply: () => ({ text: "Reply", discardEvents: [] }) }),
    speechOutput: { speak }, onPlayback,
  });
  response(fake, "synthesizing", []);
  await vi.waitFor(() => expect(speak).toHaveBeenCalledOnce());
  expect(handle.status()).toBe("responding");
  expect(onPlayback).not.toHaveBeenCalled();
  synthesis.reject(new Error("Synthesis failed."));
  await vi.waitFor(() => expect(handle.status()).toBe("listening"));
  expect(onPlayback).toHaveBeenCalledExactlyOnceWith({ kind: "cleared", responseId: "synthesizing" });
  await handle.stop();
});

it.each(["beginTurn", "interrupt"] as const)("keeps a drained readback for attestation only across a human turn start (%s)", async (boundary) => {
  const reports: unknown[] = [];
  const extractBatch: RealtimeProvider["extractBatch"] = (source) => {
    // Only the review response defers; the voicing response opens no group of its own.
    if ((source.raw as { responseId?: string }).responseId === "review") {
      source.deferUntilDelivered?.((report) => reports.push(report));
    }
    return null;
  };
  const { fake, handle } = await open({
    turnSource: "explicit", attestationWindowMs: 1_000,
    scheduler: () => () => {},
    provider: fakeProvider({ extractBatch }),
  });
  handle.beginTurn("t1");
  response(fake, "review", []);
  handle.attachReadbackHash("review", "hash-1");
  fake.emit({ kind: "response.created", responseId: "voice" });
  fake.emit({ kind: "playback", event: { kind: "started", responseId: "voice" } });
  complete(fake, "voice", []);
  fake.emit({ kind: "playback", event: { kind: "drained", responseId: "voice" } });
  expect(reports).toEqual([]);
  if (boundary === "beginTurn") handle.beginTurn("t2");
  else handle.interrupt();
  handle.attest({ act: "confirmed", actId: "act-1", readbackHash: "hash-1", userTurnId: "t2" });
  expect(reports).toEqual(boundary === "beginTurn"
    ? [expect.objectContaining({
      responseId: "review", outcome: "completed", readbackHash: "hash-1",
      attestation: expect.objectContaining({ actId: "act-1", userTurnId: "t2" }),
    })]
    : [expect.objectContaining({ responseId: "review", outcome: "interrupted" })]);
  await handle.stop();
});

it("runs a new turn's page tool while host work from an abandoned turn is still pending", async () => {
  const executor = vi.fn(() => new Promise(() => {}));
  const { fake, handle, handler } = await open({
    bargeIn: { abortWork: false },
    foreignTools: () => [{ name: "inventory" }],
    executeForeignTool: executor,
  });
  response(fake, "old", ["inventory"]);
  await vi.waitFor(() => expect(executor).toHaveBeenCalledOnce());
  fake.emit({ kind: "turn.started", turnId: "t2" });
  response(fake, "new", ["lookup"]);
  await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
  await handle.stop();
});

it("does not let a reply already in progress settle a running tool batch's deferral", async () => {
  const reports: Array<{ responseId: string; outcome: string }> = [];
  const pending = Promise.withResolvers<{ ok: true; message: string }>();
  const handler = vi.fn(({ meta }) => {
    meta.deferUntilDelivered?.((report: { responseId: string; outcome: string }) => reports.push(report));
    return pending.promise;
  });
  const onPlayback = vi.fn();
  const { fake, handle } = await open({
    provider: fakeProvider({ extractReply: (raw) => ({ text: (raw as { text: string }).text, discardEvents: [] }) }),
    speechOutput: { speak: vi.fn(async () => {}) },
    onPlayback,
    concierge: createConcierge({ stages: [{
      id: "active", match: () => true,
      actions: [{ ...action("lookup", () => ({ ok: true, message: "" })), handler }],
    }] }),
  });
  fake.emit({ kind: "response.created", responseId: "greeting" });
  fake.emit({ kind: "response.created", responseId: "tools" });
  complete(fake, "tools", ["lookup"]);
  await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
  complete(fake, "greeting", [], "Hello.");
  await vi.waitFor(() => expect(onPlayback).toHaveBeenCalledWith({ kind: "drained", responseId: "greeting" }));
  expect(reports).toEqual([]);
  pending.resolve({ ok: true, message: "Done." });
  await vi.waitFor(() => expect(fake.sent.some((event) => event.type === "response.create")).toBe(true));
  fake.emit({ kind: "response.created", responseId: "answer" });
  complete(fake, "answer", [], "Here it is.");
  await vi.waitFor(() => expect(reports).toEqual([
    expect.objectContaining({ responseId: "tools", outcome: "completed" }),
  ]));
  await handle.stop();
});
