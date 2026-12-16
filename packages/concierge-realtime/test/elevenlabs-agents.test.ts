import { createConcierge } from "@full-self-browsing/concierge";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElevenLabsConversationToken } from "../src/elevenlabs/agents-server.js";
import {
  createElevenLabsAgentsChannel,
  createElevenLabsAgentsProvider,
  verifyElevenLabsClientTools,
} from "../src/elevenlabs/agents.js";
import type { ElevenLabsAgentsConnection } from "../src/elevenlabs/agents.js";
import { createRealtimeSession } from "../src/session.js";
import type { RealtimeSessionOptions, RealtimeTranscriptEvent } from "../src/types.js";
import { action, presentOutcome, resetContract } from "./fixtures.js";

function fixture(conversationId = "conv_fixture") {
  let message: ((event: unknown) => void) | undefined;
  let disconnect: ((event: unknown) => void) | undefined;
  let mode: ((value: "speaking" | "listening") => void) | undefined;
  const sendMessage = vi.fn<ElevenLabsAgentsConnection["sendMessage"]>();
  const close = vi.fn();
  const setVolume = vi.fn();
  const onMessage = vi.fn((listener: (event: unknown) => void) => { message = listener; });
  const connection: ElevenLabsAgentsConnection = {
    conversationId,
    output: { setVolume },
    onMessage,
    onDisconnect(listener) { disconnect = listener; },
    onModeChange(listener) { mode = listener; },
    sendMessage,
    close,
  };
  return {
    connection,
    onMessage,
    sendMessage,
    close,
    setVolume,
    emit: (event: unknown) => message?.(event),
    disconnect: (reason = "error") => disconnect?.({ reason }),
    mode: (value: "speaking" | "listening") => mode?.(value),
  };
}

function tool(callId: string, name: string, eventId: number, parameters = {}) {
  return {
    type: "client_tool_call",
    client_tool_call: { tool_name: name, tool_call_id: callId, parameters, event_id: eventId },
  };
}

function transcript(eventId: number, text: string) {
  return {
    type: "user_transcript",
    user_transcription_event: { user_transcript: text, event_id: eventId },
  };
}

function reply(eventId: number, text: string) {
  return {
    type: "agent_response",
    agent_response_event: { event_id: eventId, response_id: `response-${eventId}`, agent_response: text },
  };
}

async function openChannel(live = fixture()) {
  const connect = vi.fn(async () => live.connection);
  const getConversationToken = vi.fn(async () => "scoped-test-token");
  const channel = createElevenLabsAgentsChannel({ connect, getConversationToken });
  await channel.open(new AbortController().signal);
  await vi.waitFor(() => expect(live.onMessage).toHaveBeenCalledTimes(1));
  return { live, channel, connect, getConversationToken };
}

describe("ElevenLabs hosted connection", () => {
  it("uses a scoped token, relays modes and ping, and releases the connection on failure", async () => {
    const { live, channel, connect, getConversationToken } = await openChannel();
    expect(connect).toHaveBeenCalledWith({ conversationToken: "scoped-test-token", connectionType: "webrtc" });
    expect(channel.conversationId).toBe("conv_fixture");
    expect(getConversationToken).toHaveBeenCalledTimes(1);
    const observe = vi.fn();
    const observeState = vi.fn();
    channel.onEvent(observe);
    channel.onStateChange(observeState);
    live.mode("speaking");
    expect(observe).toHaveBeenCalledWith({ type: "concierge.mode", mode: "speaking" });
    live.emit({ type: "ping", ping_event: { event_id: 4 } });
    expect(live.sendMessage).toHaveBeenCalledWith({ type: "pong", event_id: 4 });
    live.sendMessage.mockRejectedValueOnce(new Error("closed"));
    expect(channel.send({ type: "user_message", text: "Next turn" })).toBe(true);
    await vi.waitFor(() => expect(channel.state).toBe("closed"));
    expect(live.close).toHaveBeenCalledTimes(1);
    expect(observeState).toHaveBeenLastCalledWith("closed", expect.objectContaining({ code: "dropped" }));
    live.emit(reply(5, "late"));
    live.disconnect();
    channel.close();
    expect(observe).toHaveBeenCalledTimes(1);
    expect(live.close).toHaveBeenCalledTimes(1);
  });

  it("waits for a cancelled setup to release its sole media owner before reopening", async () => {
    const attempt = new AbortController();
    const old = fixture("conv_old");
    const replacement = fixture("conv_new");
    let finish: ((connection: ElevenLabsAgentsConnection) => void) | undefined;
    const connect = vi.fn()
      .mockImplementationOnce(() => new Promise<ElevenLabsAgentsConnection>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(replacement.connection);
    const channel = createElevenLabsAgentsChannel({ getConversationToken: async () => "scoped", connect });
    const ready = channel.open(attempt.signal);
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    attempt.abort();
    const cancelled = expect(ready).rejects.toThrow("could not start");
    await expect(channel.open(new AbortController().signal)).rejects.toThrow("could not start");
    finish?.(old.connection);
    await cancelled;
    expect(old.close).toHaveBeenCalledTimes(1);
    expect(channel.state).toBe("closed");
    await channel.open(new AbortController().signal);
    expect(channel.conversationId).toBe("conv_new");
    expect(replacement.close).not.toHaveBeenCalled();
    replacement.disconnect();
    expect(channel.state).toBe("closed");
    expect(replacement.close).toHaveBeenCalledTimes(1);
  });

  it("mutes an interrupted rendition and settles each abandoned call exactly once", async () => {
    const { live, channel } = await openChannel();
    const observe = vi.fn();
    channel.onEvent(observe);
    live.emit(transcript(1, "First"));
    live.emit(tool("old", "local_tool", 2));
    live.emit(tool("old", "local_tool", 2));
    const interrupt = createElevenLabsAgentsProvider().encodeInterrupt();
    expect(interrupt).not.toBeNull();
    expect(channel.send(interrupt!)).toBe(true);
    expect(live.setVolume).toHaveBeenLastCalledWith(0);
    expect(live.sendMessage).toHaveBeenCalledTimes(1);
    expect(live.sendMessage).toHaveBeenCalledWith({
      type: "client_tool_result",
      tool_call_id: "old",
      result: expect.stringContaining('"reason":"aborted"'),
      is_error: true,
    });
    live.emit(transcript(1, "Duplicate"));
    live.emit(reply(3, "Stale"));
    expect(observe).toHaveBeenCalledTimes(2);
    live.emit(transcript(4, "Fresh"));
    live.emit(reply(5, "New reply"));
    expect(live.setVolume).toHaveBeenLastCalledWith(1);
    expect(observe).toHaveBeenLastCalledWith(reply(5, "New reply"));
    channel.close();
  });

  it("resumes typed input after a provider interruption cutoff and rejects older events", async () => {
    const { live, channel } = await openChannel();
    const observe = vi.fn();
    channel.onEvent(observe);
    const interrupt = createElevenLabsAgentsProvider().encodeInterrupt();
    const message = { type: "user_message", text: "Find another option." };
    live.emit(reply(8, "Current reply"));
    expect(channel.send(interrupt!)).toBe(true);
    live.mode("listening");
    expect(channel.send(message)).toBe(false);
    live.emit({ type: "interruption", interruption_event: { event_id: 7 } });
    expect(channel.send(message)).toBe(false);
    expect(live.sendMessage).not.toHaveBeenCalled();

    live.emit({ type: "interruption", interruption_event: { event_id: 10 } });
    expect(channel.send(message)).toBe(true);
    expect(live.sendMessage).toHaveBeenCalledWith(message);
    expect(channel.send({ ...message, text: "Immediately replace it." })).toBe(false);

    live.emit(reply(10, "Stale reply"));
    live.emit(tool("old-tool", "lookup", 10));
    expect(observe).not.toHaveBeenCalledWith(reply(10, "Stale reply"));
    expect(observe).not.toHaveBeenCalledWith(tool("old-tool", "lookup", 10));
    expect(live.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "client_tool_result",
      tool_call_id: "old-tool",
      is_error: true,
    }));
    expect(live.setVolume).toHaveBeenLastCalledWith(0);

    live.emit(tool("new-tool", "lookup", 11));
    live.emit(reply(12, "New response"));
    expect(observe).toHaveBeenCalledWith(tool("new-tool", "lookup", 11));
    expect(observe).toHaveBeenLastCalledWith(reply(12, "New response"));
    expect(live.setVolume).toHaveBeenLastCalledWith(1);

    live.emit(reply(9, "Late stale reply"));
    expect(observe).toHaveBeenLastCalledWith(reply(12, "New response"));
    expect(channel.send({ ...message, text: "One more." })).toBe(true);
    live.emit(transcript(14, "Newer spoken input"));
    live.emit(tool("prior-input", "lookup", 13));
    expect(observe).not.toHaveBeenCalledWith(tool("prior-input", "lookup", 13));
    channel.close();
  });
});

// Recorded from the ElevenLabs API on 2026-12-15: core's Zod-derived catalog schemas and what GET /v1/convai/tools/{id} returned for them.
const recordedOpenStatus = {
  id: "tool_5401m9xrfmk8enwrwp4pfw0kq8qc",
  tool_config: {
    type: "client",
    name: "open_status",
    description: "Open the local service status panel",
    response_timeout_secs: 20,
    disable_interruptions: false,
    interruption_mode: "allow",
    force_pre_tool_speech: false,
    pre_tool_speech: "auto",
    assignments: [],
    tool_call_sound: null,
    tool_call_sound_behavior: "auto",
    tool_error_handling_mode: "auto",
    parameters: {
      description: "",
      dynamic_variable: "",
      is_omitted: false,
      type: "object",
      required: [],
      properties: {},
    },
    expects_response: true,
    dynamic_variables: { dynamic_variable_placeholders: {} },
    execution_mode: "immediate",
  },
  access_info: {
    is_creator: true,
    creator_name: "owner@example.com",
    creator_email: "owner@example.com",
    role: "admin",
    anonymous_access_level_override: null,
    access_source: "creator",
  },
  usage_stats: { total_calls: 0, avg_latency_secs: 0 },
  response_mocks: null,
  latest_version_id: null,
};
const recordedCatalogSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    query: { type: "string", minLength: 2, maxLength: 80, description: "Search text" },
    email: {
      description: "Contact email",
      type: "string",
      format: "email",
      pattern: "^(?!\\.)(?!.*\\.\\.)([A-Za-z0-9_'+\\-\\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$",
    },
    code: { type: "string", pattern: "^[A-Z]{3}$", description: "Airport code" },
    guests: { type: "integer", minimum: 1, maximum: 8, description: "Guest count" },
    budget: { description: "Budget", type: "number", minimum: 0, maximum: 5000 },
    sort: { default: "price", description: "Sort order", type: "string", enum: ["price", "rating"] },
    kind: { type: "string", const: "hotel", description: "Kind" },
    tags: { type: "array", items: { type: "string", description: "Tag" }, description: "Tags" },
    dates: {
      type: "object",
      properties: {
        checkIn: {
          type: "string",
          format: "date",
          pattern: "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$",
          description: "Check-in date",
        },
        nights: { type: "integer", exclusiveMinimum: 0, maximum: 9007199254740991, description: "Nights" },
      },
      required: ["checkIn", "nights"],
      description: "Dates",
    },
  },
  required: ["query", "code", "guests", "kind", "tags", "dates"],
};
const recordedStoredSchema = {
  description: "",
  dynamic_variable: "",
  is_omitted: false,
  type: "object",
  required: ["query", "code", "guests", "kind", "tags", "dates"],
  properties: {
    query: {
      type: "string",
      description: "Search text",
      enum: null,
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
    email: {
      type: "string",
      description: "Contact email",
      enum: null,
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
    code: {
      type: "string",
      description: "Airport code",
      enum: null,
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
    guests: {
      type: "integer",
      description: "Guest count",
      enum: null,
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
    budget: {
      type: "number",
      description: "Budget",
      enum: null,
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
    sort: {
      type: "string",
      description: "Sort order",
      enum: ["price", "rating"],
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
    kind: {
      type: "string",
      description: "Kind",
      enum: null,
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
    tags: {
      description: "Tags",
      dynamic_variable: "",
      constant_value: null,
      is_omitted: false,
      type: "array",
      items: {
        type: "string",
        description: "Tag",
        enum: null,
        is_system_provided: false,
        dynamic_variable: "",
        allowed_values: null,
        allowed_values_dynamic_variable: "",
        constant_value: "",
        is_omitted: false,
      },
    },
    dates: {
      description: "Dates",
      dynamic_variable: "",
      is_omitted: false,
      type: "object",
      required: ["checkIn", "nights"],
      properties: {
        checkIn: {
          type: "string",
          description: "Check-in date",
          enum: null,
          is_system_provided: false,
          dynamic_variable: "",
          allowed_values: null,
          allowed_values_dynamic_variable: "",
          constant_value: "",
          is_omitted: false,
        },
        nights: {
          type: "integer",
          description: "Nights",
          enum: null,
          is_system_provided: false,
          dynamic_variable: "",
          allowed_values: null,
          allowed_values_dynamic_variable: "",
          constant_value: "",
          is_omitted: false,
        },
      },
    },
  },
};
const recordedOptionalSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: { page: { description: "Page", type: "integer", minimum: 1, maximum: 50 } },
};
const recordedOptionalStored = {
  description: "",
  dynamic_variable: "",
  is_omitted: false,
  type: "object",
  required: [],
  properties: {
    page: {
      type: "integer",
      description: "Page",
      enum: null,
      is_system_provided: false,
      dynamic_variable: "",
      allowed_values: null,
      allowed_values_dynamic_variable: "",
      constant_value: "",
      is_omitted: false,
    },
  },
};

const catalogTool = (parameters: unknown) => ({ type: "client", name: "catalog_lookup", expects_response: true, parameters });
const checkCatalog = (expected: unknown, stored: unknown) => verifyElevenLabsClientTools(
  [{ name: "catalog_lookup", parameters: expected }],
  [catalogTool(stored)],
);
const parametersMismatch = [{ toolName: "catalog_lookup", reason: "parameters" }];

describe("ElevenLabs hosted protocol", () => {
  beforeEach(resetContract);

  it("runs a page tool and authenticated host lookup through the shared session, then denies the page tool after navigation", async () => {
    const live = fixture();
    const channel = createElevenLabsAgentsChannel({
      getConversationToken: async () => "scoped",
      connect: async () => live.connection,
    });
    const page = vi.fn(() => ({ ok: true, message: "Page tool ran." }));
    const host = vi.fn<NonNullable<RealtimeSessionOptions["executeForeignTool"]>>(
      () => ({ ok: true, data: "An app-authorized result" }),
    );
    const captions: RealtimeTranscriptEvent[] = [];
    const playback = vi.fn();
    const concierge = createConcierge({
      stages: [
        { id: "home", match: (context) => context.page === "home", actions: [action("local_tool", page)] },
        { id: "away", match: (context) => context.page === "away", actions: [action("different_tool", page)] },
      ],
    });
    const handle = await createRealtimeSession({
      concierge,
      initialContext: { page: "home" },
      channel,
      provider: createElevenLabsAgentsProvider(),
      presentOutcome,
      sessionId: "app-session",
      turnSource: "detected",
      consentGrade: "none",
      foreignTools: () => [{ type: "function", name: "server_lookup", parameters: { type: "object" } }],
      executeForeignTool: host,
      onTranscript: (event) => captions.push(event),
      onPlayback: playback,
    });
    try {
      await vi.waitFor(() => expect(live.onMessage).toHaveBeenCalledTimes(1));
      live.emit(transcript(1, "Use the page and look up the catalog."));
      live.emit(tool("page-call", "local_tool", 2));
      live.emit(tool("host-call", "server_lookup", 3, { query: "lamp" }));
      await vi.waitFor(() => expect(live.sendMessage).toHaveBeenCalledTimes(2));
      expect(page).toHaveBeenCalledTimes(1);
      expect(host).toHaveBeenCalledWith(expect.objectContaining({
        name: "server_lookup",
        callId: "host-call",
        responseId: "host-call",
        sessionId: "app-session",
        userTurnId: "1",
        arguments: '{"query":"lamp"}',
      }), expect.objectContaining({ aborted: false }));
      expect(live.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "client_tool_result", tool_call_id: "page-call", is_error: false }));
      expect(live.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "client_tool_result", tool_call_id: "host-call", is_error: false }));
      live.emit(reply(4, "Both tools finished."));
      expect(captions).toContainEqual(expect.objectContaining({ status: "final", role: "agent", responseId: "response-4", text: "Both tools finished." }));
      expect(playback).not.toHaveBeenCalled();
      handle.session.setContext({ page: "away" });
      live.emit(tool("out-of-stage", "local_tool", 5));
      await vi.waitFor(() => expect(live.sendMessage).toHaveBeenCalledWith({
        type: "client_tool_result", tool_call_id: "out-of-stage", is_error: true,
        result: expect.stringContaining('"reason":"unknown_action"'),
      }));
      expect(page).toHaveBeenCalledTimes(1);

      let finishHost: ((value: unknown) => void) | undefined;
      host.mockImplementationOnce(() => new Promise((resolve) => { finishHost = resolve; }));
      live.emit(tool("interrupted", "server_lookup", 6));
      await vi.waitFor(() => expect(host).toHaveBeenCalledTimes(2));
      const signal = host.mock.calls[1]?.[1];
      expect(signal?.aborted).toBe(false);
      live.emit({ type: "interruption", interruption_event: { event_id: 7 } });
      expect(signal?.aborted).toBe(true);
      finishHost?.({ ok: true, data: "Stale result" });
      live.emit(transcript(8, "Look up fresh status"));
      live.emit(tool("new-turn", "server_lookup", 9));
      await vi.waitFor(() => expect(live.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ tool_call_id: "new-turn", is_error: false }),
      ));
      const interrupted = live.sendMessage.mock.calls
        .map(([event]) => event)
        .filter((event) => event.type === "client_tool_result" && event.tool_call_id === "interrupted");
      expect(interrupted).toEqual([
        expect.objectContaining({ is_error: true, result: expect.stringContaining('"reason":"aborted"') }),
      ]);
    } finally {
      await handle.stop();
    }
    expect(live.close).toHaveBeenCalledTimes(1);
  });

  it("extracts real call IDs without synthesizing a delivery hook or follow-up", () => {
    const provider = createElevenLabsAgentsProvider();
    const raw = tool("call-native", "catalog_lookup", 17, { query: "lamp" });
    expect(provider.decode(raw)).toEqual({ kind: "tool.requested", responseId: "call-native", raw });
    const batch = provider.extractBatch({
      raw, sessionId: "session", userTurnId: "turn", catalogRevision: Symbol(),
      signal: new AbortController().signal, deferUntilDelivered: vi.fn(),
    });
    expect(batch?.deferUntilDelivered).toBeUndefined();
    expect(batch?.calls[0]).toEqual({ callId: "call-native", name: "catalog_lookup", arguments: '{"query":"lamp"}', outputIndex: 0 });
    expect(provider.encodeFollowUp()).toBeNull();
    expect(provider.decode({ type: "interruption", interruption_event: { event_id: 22 } })).toEqual({ kind: "response.interrupted" });
    expect(provider.encodeForeignToolResult?.({
      sessionId: "session", userTurnId: "turn", responseId: "call-native", callId: "call-native",
      name: "catalog_lookup", arguments: "{}", outputIndex: 0,
    }, { status: "error", message: "The lookup failed." })).toEqual(expect.objectContaining({
      tool_call_id: "call-native",
      is_error: true,
    }));
  });

  it("checks hosted name, parameter schema, and waiting for a result", () => {
    const parameters = { type: "object", properties: { query: { type: "string" } }, required: ["query"] };
    const expected = [{ name: "catalog_lookup", parameters }];
    expect(verifyElevenLabsClientTools(expected, [{
      tool_config: { type: "client", name: "catalog_lookup", parameters, expects_response: true },
    }])).toEqual([]);
    expect(verifyElevenLabsClientTools(expected, [
      { type: "client", name: "catalog_lookup", expects_response: false, parameters: { ...parameters, required: [] } },
      { type: "client", name: "catalog_lookup", expects_response: false, parameters },
      { type: "client", name: "unregistered", expects_response: true },
    ])).toEqual([
      { toolName: "catalog_lookup", reason: "duplicate" },
      { toolName: "catalog_lookup", reason: "parameters" },
      { toolName: "catalog_lookup", reason: "expects_response" },
      { toolName: "unregistered", reason: "unexpected" },
    ]);
  });

  it("accepts the recorded export of a tool without parameters", () => {
    expect(verifyElevenLabsClientTools(
      [{ name: "open_status", parameters: { type: "object", properties: {}, required: [] } }],
      [recordedOpenStatus],
    )).toEqual([]);
  });

  it("accepts the recorded export of a Zod-derived catalog schema", () => {
    expect(checkCatalog(recordedCatalogSchema, recordedStoredSchema)).toEqual([]);
  });

  it("accepts the recorded export of a catalog schema without required fields", () => {
    expect(checkCatalog(recordedOptionalSchema, recordedOptionalStored)).toEqual([]);
  });

  it("ignores keywords ElevenLabs rejects in the app's schema", () => {
    const strict = structuredClone(recordedCatalogSchema);
    Object.assign(strict, { additionalProperties: false });
    Object.assign(strict.properties.dates, { additionalProperties: false });
    Object.assign(strict.properties.tags, { minItems: 1, maxItems: 5, uniqueItems: true });
    expect(checkCatalog(strict, recordedStoredSchema)).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["is_omitted", true],
    ["dynamic_variable", "user_id"],
    ["constant_value", "x"],
    ["is_system_provided", true],
    ["allowed_values", ["a"]],
    ["allowed_values_dynamic_variable", "v"],
  ])("always reports a parameter with %s set to %j", (name, value) => {
    const stored = structuredClone(recordedStoredSchema);
    Object.assign(stored.properties.query, { [name]: value });
    expect(checkCatalog(recordedCatalogSchema, stored)).toEqual(parametersMismatch);
    expect(checkCatalog(stored, stored)).toEqual(parametersMismatch);
  });

  it("treats a null enum as absent but still compares enum values", () => {
    const property = (value: object) => ({ type: "object", properties: { value }, required: ["value"] });
    expect(checkCatalog(property({ type: "string" }), property({ type: "string", enum: null }))).toEqual([]);
    expect(checkCatalog(property({ type: "string", enum: ["a"] }), property({ type: "string", enum: ["b"] })))
      .toEqual(parametersMismatch);
    expect(checkCatalog(property({ type: "string", enum: ["a"] }), property({ type: "string", enum: null })))
      .toEqual(parametersMismatch);
    // A nullable anyOf is a different schema, not a spelling of the plain type.
    expect(checkCatalog(property({ anyOf: [{ type: "string" }, { type: "null" }] }), property({ type: "string" })))
      .toEqual(parametersMismatch);
  });

  it("treats an empty required list as absent but still compares required names", () => {
    const schema = { type: "object", properties: { query: { type: "string" } } };
    expect(checkCatalog(schema, { ...schema, required: [] })).toEqual([]);
    expect(checkCatalog({ ...schema, required: [] }, schema)).toEqual([]);
    expect(checkCatalog({ ...schema, required: ["query"] }, { ...schema, required: [] })).toEqual(parametersMismatch);
  });

  it("compares property names and enum literals that look like skipped fields", () => {
    const named = (name: string) => ({ type: "object", properties: { [name]: { type: "string" } } });
    const empty = { type: "object", properties: {} };
    expect(checkCatalog(named("dynamic_variable"), named("dynamic_variable"))).toEqual([]);
    expect(checkCatalog(empty, named("dynamic_variable"))).toEqual(parametersMismatch);
    expect(checkCatalog(named("dynamic_variable"), empty)).toEqual(parametersMismatch);
    expect(checkCatalog(empty, named("minLength"))).toEqual(parametersMismatch);
    const literal = (value: object) => ({ type: "object", properties: { value: { enum: [value] } } });
    expect(checkCatalog(literal({ value: "a" }), literal({ is_omitted: false, value: "a" }))).toEqual(parametersMismatch);
    expect(checkCatalog(literal({ is_omitted: true }), literal({ is_omitted: true }))).toEqual([]);
  });

  it.each<[string, (stored: typeof recordedStoredSchema) => void]>([
    ["a property type", (stored) => { stored.properties.query.type = "number"; }],
    ["the root required list", (stored) => { stored.required = stored.required.filter((name) => name !== "dates"); }],
    ["an items type", (stored) => { stored.properties.tags.items.type = "number"; }],
    ["an enum value", (stored) => { stored.properties.sort.enum = ["price", "distance"]; }],
  ])("reports drift in %s on a recorded export", (_label, drift) => {
    const stored = structuredClone(recordedStoredSchema);
    drift(stored);
    expect(checkCatalog(recordedCatalogSchema, stored)).toEqual(parametersMismatch);
  });
});

describe("ElevenLabs private token", () => {
  it("mints for the configured agent, forwards cancellation, and returns only the token", async () => {
    const signal = new AbortController().signal;
    const fetchToken = vi.fn(async () => Response.json({ token: "scoped-token", ignored: "unused" }));
    const mint = createElevenLabsConversationToken({ agentId: "agent_example", apiKey: "server-key", fetch: fetchToken });
    await expect(mint(signal)).resolves.toBe("scoped-token");
    expect(fetchToken).toHaveBeenCalledWith("https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent_example", expect.objectContaining({
      headers: { "xi-api-key": "server-key", accept: "application/json" }, cache: "no-store", signal,
    }));
    fetchToken.mockResolvedValueOnce(Response.json({ error: "sensitive provider body" }, { status: 403 }));
    await expect(mint(signal)).rejects.toThrow("ElevenLabs did not issue a conversation token.");
  });
});

it("requires beginTurn for explicit hosted tools and reports unsupported response requests", async () => {
  const live = fixture();
  const host = vi.fn(() => ({ ok: true }));
  const handle = await createRealtimeSession({
    concierge: createConcierge({ stages: [{ id: "page", match: () => true, actions: [] }] }),
    provider: createElevenLabsAgentsProvider(),
    channel: createElevenLabsAgentsChannel({ connect: async () => live.connection, getConversationToken: async () => "token" }),
    initialContext: {}, sessionId: "app", turnSource: "explicit", presentOutcome,
    foreignTools: () => [{ name: "lookup" }], executeForeignTool: host,
  });
  await vi.waitFor(() => expect(live.onMessage).toHaveBeenCalledOnce());
  expect(handle.requestResponse()).toBe(false);
  live.emit(tool("early", "lookup", 1));
  expect(host).not.toHaveBeenCalled();
  expect(live.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ tool_call_id: "early", is_error: true }));
  handle.beginTurn("human");
  live.emit(tool("allowed", "lookup", 2));
  await vi.waitFor(() => expect(live.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ tool_call_id: "allowed", is_error: false })));
  expect(host).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userTurnId: "human" }), expect.anything());
  await handle.stop();
});

it("keeps the app's explicit turn when the provider reports an interruption", async () => {
  resetContract();
  const live = fixture();
  const host = vi.fn(() => ({ ok: true }));
  const handle = await createRealtimeSession({
    concierge: createConcierge({ stages: [{ id: "page", match: () => true, actions: [] }] }),
    provider: createElevenLabsAgentsProvider(),
    channel: createElevenLabsAgentsChannel({ connect: async () => live.connection, getConversationToken: async () => "token" }),
    initialContext: {}, sessionId: "app", turnSource: "explicit", presentOutcome,
    foreignTools: () => [{ name: "lookup" }], executeForeignTool: host,
  });
  await vi.waitFor(() => expect(live.onMessage).toHaveBeenCalledOnce());
  handle.beginTurn("human-1");
  live.emit({ type: "interruption", interruption_event: { event_id: 5 } });
  live.emit(transcript(6, "Find it"));
  live.emit(tool("call-1", "lookup", 7));
  await vi.waitFor(() => expect(host).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ callId: "call-1", userTurnId: "human-1" }), expect.anything(),
  ));
  await vi.waitFor(() => expect(live.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: "client_tool_result", tool_call_id: "call-1", is_error: false,
  })));
  await handle.stop();
});

it.each(["transcript", "typed text"] as const)("aborts explicit-mode tool work that a new %s supersedes", async (superseding) => {
  resetContract();
  const live = fixture();
  const onToolResult = vi.fn();
  const result = Promise.withResolvers<unknown>();
  const host = vi.fn((_call: unknown, _signal: { readonly aborted: boolean }) => result.promise);
  const handle = await createRealtimeSession({
    concierge: createConcierge({ stages: [{ id: "page", match: () => true, actions: [] }] }),
    provider: createElevenLabsAgentsProvider(),
    channel: createElevenLabsAgentsChannel({ connect: async () => live.connection, getConversationToken: async () => "token" }),
    initialContext: {}, sessionId: "app", turnSource: "explicit", presentOutcome,
    foreignTools: () => [{ name: "lookup" }], executeForeignTool: host, onToolResult,
  });
  await vi.waitFor(() => expect(live.onMessage).toHaveBeenCalledOnce());
  handle.beginTurn("h1");
  live.emit(tool("call-1", "lookup", 2));
  await vi.waitFor(() => expect(host).toHaveBeenCalledOnce());
  if (superseding === "transcript") live.emit(transcript(3, "Actually wait"));
  else expect(handle.sendUserText("never mind")).toBe(true);
  expect(host.mock.calls[0]?.[1].aborted).toBe(true);
  result.resolve({ ok: true, data: "late" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(onToolResult).not.toHaveBeenCalled();
  const sent = live.sendMessage.mock.calls.map(([message]) => message as { type?: unknown; tool_call_id?: unknown });
  expect(sent.filter((message) => message.type === "client_tool_result" && message.tool_call_id === "call-1")).toEqual([
    expect.objectContaining({ is_error: true, result: expect.stringContaining('"reason":"aborted"') }),
  ]);
  expect(JSON.stringify(sent)).not.toContain("late");
  if (superseding === "typed text") {
    expect(live.sendMessage).toHaveBeenCalledWith({ type: "user_message", text: "never mind" });
  }
  await handle.stop();
});

it("settles superseded calls and ignores interruptions older than the current transcript", async () => {
  const { channel, live } = await openChannel();
  const observer = vi.fn();
  channel.onEvent(observer);
  live.emit(transcript(1, "First request"));
  live.emit(tool("old", "lookup", 2));
  live.emit(transcript(5, "New request"));
  live.emit(tool("new", "lookup", 6));
  const late = { type: "interruption", interruption_event: { event_id: 3 } };
  live.emit(late);
  expect(observer).not.toHaveBeenCalledWith(late);
  expect(live.sendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tool_call_id: "old", is_error: true }));
  channel.close();
});

it("publishes reliable SDK data once and closes on a failed tool result", async () => {
  const live = fixture();
  const publication = Promise.withResolvers<void>();
  const publishData = vi.fn((_data: Uint8Array, _options: { reliable: boolean }) => publication.promise);
  const outgoing = vi.fn();
  live.connection.getRoom = () => ({ localParticipant: { publishData } });
  live.connection.onOutgoingMessage = outgoing;
  const { channel } = await openChannel(live);
  expect(outgoing).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
  live.emit(tool("id", "lookup", 2));
  const result = { type: "client_tool_result", tool_call_id: "id", is_error: false, result: "done" };
  expect(channel.send(result)).toBe(true);
  expect(channel.send(result)).toBe(true);
  expect(publishData).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array), { reliable: true });
  expect(JSON.parse(new TextDecoder().decode(publishData.mock.calls[0]?.[0]))).toEqual(result);
  expect(live.sendMessage).not.toHaveBeenCalled();
  publication.reject(new Error("publish failed"));
  await vi.waitFor(() => expect(channel.state).toBe("closed"));
  expect(live.close).toHaveBeenCalledOnce();
});

it("keeps corrected private replies hidden after an interruption and closes on an agent goodbye", async () => {
  resetContract();
  const live = fixture();
  const onTranscript = vi.fn();
  const onDiagnostic = vi.fn();
  const handle = await createRealtimeSession({
    concierge: createConcierge({ stages: [{ id: "page", match: () => true, actions: [] }] }),
    provider: createElevenLabsAgentsProvider(),
    channel: createElevenLabsAgentsChannel({ connect: async () => live.connection, getConversationToken: async () => "token" }),
    initialContext: {}, sessionId: "app", turnSource: "detected", presentOutcome,
    foreignTools: () => [{ name: "lookup" }], executeForeignTool: () => ({ ok: true }),
    transcriptPolicy: () => "private", onTranscript, onDiagnostic,
  });
  await vi.waitFor(() => expect(live.onMessage).toHaveBeenCalledOnce());
  live.emit(transcript(1, "Lookup"));
  live.emit(tool("call", "lookup", 2));
  await vi.waitFor(() => expect(live.sendMessage).toHaveBeenCalledOnce());
  live.emit(reply(3, "Private original"));
  live.emit({ type: "interruption", interruption_event: { event_id: 4 } });
  live.emit({ type: "agent_response_correction", agent_response_correction_event: {
    event_id: 4, response_id: "response-3", corrected_agent_response: "Private correction",
  } });
  expect(onTranscript.mock.calls.filter(([e]) => e.role === "agent")).toEqual([]);
  live.emit(transcript(5, "Goodbye"));
  live.emit(reply(6, "Goodbye"));
  expect(onTranscript).toHaveBeenCalledWith(expect.objectContaining({ role: "agent", text: "Goodbye" }));
  live.disconnect("agent");
  await vi.waitFor(() => expect(handle.status()).toBe("closed"));
  expect(onDiagnostic).not.toHaveBeenCalledWith(expect.objectContaining({ code: "channel_fault" }));
  expect(live.close).toHaveBeenCalledOnce();
});

it("compares literal keys and nested arrays inside enum", () => {
  const schema = (title: string) => {
    const literal = { title, description: "literal", required: ["b", "a"] };
    return { type: "object", properties: { value: { enum: [literal] } } };
  };
  const expected = [{ name: "lookup", parameters: schema("A") }];
  const configured = (title: string) => [{ type: "client", name: "lookup", expects_response: true, parameters: schema(title) }];
  expect(verifyElevenLabsClientTools(expected, configured("A"))).toEqual([]);
  expect(verifyElevenLabsClientTools(expected, configured("B"))).toEqual([{ toolName: "lookup", reason: "parameters" }]);
});

// ElevenLabs drops const when it stores a tool, so the verifier ignores it.
// Concierge still validates arguments with the action's schema before the handler runs.
it("ignores const, which ElevenLabs does not store", () => {
  const schema = (title: string) => {
    const literal = { title, description: "literal", required: ["b", "a"] };
    return { type: "object", properties: { value: { const: literal } } };
  };
  const expected = [{ name: "lookup", parameters: schema("A") }];
  const configured = (title: string) => [{ type: "client", name: "lookup", expects_response: true, parameters: schema(title) }];
  expect(verifyElevenLabsClientTools(expected, configured("A"))).toEqual([]);
  expect(verifyElevenLabsClientTools(expected, configured("B"))).toEqual([]);
});
