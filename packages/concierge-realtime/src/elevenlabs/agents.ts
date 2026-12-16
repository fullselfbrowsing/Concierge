import type {
  AbortSignalLike,
  BatchDispatchOutcome,
  ToolBatch,
} from "@full-self-browsing/concierge";
import { asRecord, invokeHost, ownData, validIdentifier } from "../host.js";
import type {
  RealtimeBatchSource,
  RealtimeChannel,
  RealtimeChannelFault,
  RealtimeChannelState,
  RealtimeForeignToolCall,
  RealtimeProvider,
  RealtimeSignal,
  RealtimeWireEvent,
} from "../types.js";

type ClientEvent =
  | Readonly<{ type: "user_message"; text: string }>
  | Readonly<{ type: "pong"; event_id: number }>
  | Readonly<{
      type: "client_tool_result";
      tool_call_id: string;
      result: string;
      is_error: boolean;
    }>;

/** Structural subset of the public ElevenLabs WebRTCConnection. */
export interface ElevenLabsAgentsConnection {
  readonly conversationId: string;
  readonly output: { setVolume(volume: number): void };
  onMessage(listener: (event: unknown) => void): void;
  onDisconnect(listener: (details: unknown) => void): void;
  onModeChange?(listener: (mode: "speaking" | "listening") => void): void;
  onOutgoingMessage?(listener: (event: unknown) => void): void;
  getRoom?(): {
    readonly localParticipant: {
      publishData(data: Uint8Array, options: { reliable: boolean }): Promise<void>;
    };
  };
  sendMessage(event: ClientEvent): void | Promise<void>;
  close(): void;
}

export interface ElevenLabsAgentsChannelOptions {
  readonly getConversationToken: (signal: AbortSignal) => Promise<string>;
  /** Pass the browser SDK's WebRTCConnection.create, or a test transport. */
  readonly connect: (
    config: Readonly<{ conversationToken: string; connectionType: "webrtc" }>,
  ) => Promise<ElevenLabsAgentsConnection>;
  /** Optional app endpoint that authorizes stopping this user's conversation. */
  readonly stopTurn?: ((conversationId: string, signal: AbortSignal) => Promise<void>) | undefined;
}

export interface ElevenLabsAgentsChannel extends RealtimeChannel {
  readonly conversationId: string | null;
}

const INTERRUPT: RealtimeWireEvent = Object.freeze({ type: "concierge.interrupt" });
const CONNECTION_ERROR = "The ElevenLabs conversation could not start.";
const IGNORE: RealtimeSignal = Object.freeze({ kind: "ignored" });

function field(record: unknown, key: string): unknown {
  const object = asRecord(record);
  return object === null ? undefined : ownData(object, key);
}

function eventId(record: unknown): number | null {
  const id = field(record, "event_id");
  return typeof id === "number" && Number.isSafeInteger(id) && id >= 0 ? id : null;
}

function readToolCall(event: unknown): Readonly<{ callId: string; name: string; args: unknown }> | null {
  const tool = field(event, "client_tool_call");
  const callId = field(tool, "tool_call_id");
  const name = field(tool, "tool_name");
  return validIdentifier(callId) && validIdentifier(name)
    ? { callId, name, args: field(tool, "parameters") }
    : null;
}

function interruptedToolResult(callId: string): ClientEvent {
  return toolResult(callId, { ok: false, reason: "aborted", message: "This turn was interrupted." }, true);
}

function toolResult(callId: string, value: unknown, isError: boolean): ClientEvent {
  let result: string;
  try {
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error("Missing tool result.");
    result = json;
  } catch {
    isError = true;
    result = JSON.stringify({ ok: false, reason: "invalid_result", message: "The tool could not produce a result." });
  }
  return { type: "client_tool_result", tool_call_id: callId, result, is_error: isError };
}

/**
 * The WebRTC SDK owns its microphone and audio. It keeps the provider's
 * native data events available for correlating Concierge calls and results.
 */
export function createElevenLabsAgentsChannel(options: ElevenLabsAgentsChannelOptions): ElevenLabsAgentsChannel {
  let state: RealtimeChannelState = "idle";
  let connection: ElevenLabsAgentsConnection | null = null;
  let conversationId: string | null = null;
  let opening: AbortController | null = null;
  let stopTurn: AbortController | null = null;
  let activate: ReturnType<typeof setTimeout> | undefined;
  let muted = false;
  let resumeFromId: number | null = null;
  let confirmedMuteCutoff: number | null = null;
  let muteStartedAtId: number | null = null;
  let typedCutoff: number | null = null;
  let latestTurnEventId: number | null = null;
  let lastUserTurnId: number | null = null;
  let lastInterruptionId: number | null = null;
  const seenCalls = new Set<string>();
  const pendingCalls = new Set<string>();
  const sendingResults = new Set<string>();
  const sentResults = new Set<string>();
  const events = new Set<(event: unknown) => void>();
  const statuses = new Set<(state: RealtimeChannelState, fault?: RealtimeChannelFault) => void>();

  function notify(next: RealtimeChannelState, fault?: RealtimeChannelFault): void {
    if (state === next && fault === undefined) return;
    state = next;
    for (const listener of [...statuses]) invokeHost(() => listener(next, fault));
  }

  function emit(event: unknown): void {
    for (const listener of [...events]) invokeHost(() => listener(event));
  }

  function closeMedia(live: ElevenLabsAgentsConnection): void {
    invokeHost(() => live.output.setVolume(0));
    invokeHost(() => live.close());
  }

  function release(fault?: RealtimeChannelFault): void {
    opening?.abort();
    stopTurn?.abort();
    stopTurn = null;
    if (activate !== undefined) clearTimeout(activate);
    activate = undefined;
    const live = connection;
    connection = null;
    conversationId = null;
    muted = false;
    resumeFromId = null;
    confirmedMuteCutoff = null;
    muteStartedAtId = null;
    typedCutoff = null;
    latestTurnEventId = null;
    lastUserTurnId = null;
    lastInterruptionId = null;
    seenCalls.clear();
    pendingCalls.clear();
    sendingResults.clear();
    sentResults.clear();
    if (live !== null) closeMedia(live);
    notify("closed", fault);
  }

  function send(event: ClientEvent): boolean {
    const live = connection;
    if (state !== "open" || live === null) return false;
    const callId = event.type === "client_tool_result" ? event.tool_call_id : undefined;
    if (callId !== undefined) {
      if (sentResults.has(callId) || sendingResults.has(callId)) return true;
      sendingResults.add(callId);
    }
    const onFailure = (): void => {
      if (connection === live) release({ code: "dropped", message: "The ElevenLabs conversation could not send a message." });
    };
    try {
      // WebRTCConnection.sendMessage absorbs LiveKit publication errors.
      const room = live.getRoom?.();
      const pending = room === undefined
        ? live.sendMessage(event)
        : room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(event)), { reliable: true });
      void Promise.resolve(pending).then(() => {
        if (connection !== live || callId === undefined) return;
        sendingResults.delete(callId);
        pendingCalls.delete(callId);
        sentResults.add(callId);
      }, onFailure);
      return true;
    } catch {
      onFailure();
      return false;
    }
  }

  function cancelCall(callId: string): void {
    send(interruptedToolResult(callId));
  }

  function isStaleTurnEvent(id: number | null): boolean {
    return (typedCutoff !== null && (id === null || id <= typedCutoff)) ||
      (id !== null && (
        (lastInterruptionId !== null && id < lastInterruptionId) ||
        (lastUserTurnId !== null && id < lastUserTurnId)
      ));
  }

  function rememberTurnEvent(id: number | null): void {
    if (id !== null && (latestTurnEventId === null || id > latestTurnEventId)) latestTurnEventId = id;
  }

  function receive(live: ElevenLabsAgentsConnection, event: unknown): void {
    if (connection !== live || state !== "open") return;
    const type = field(event, "type");
    if (type === "ping") {
      const id = eventId(field(event, "ping_event"));
      if (id !== null) send({ type: "pong", event_id: id });
      return;
    }
    if (type === "conversation_initiation_metadata") {
      const id = field(field(event, "conversation_initiation_metadata_event"), "conversation_id");
      if (validIdentifier(id)) conversationId = id;
    }
    if (type === "interruption") {
      const id = eventId(field(event, "interruption_event"));
      if (id === null || isStaleTurnEvent(id) || id === lastInterruptionId) return;
      lastInterruptionId = id;
      if (muted && (muteStartedAtId === null || id >= muteStartedAtId)) {
        confirmedMuteCutoff = id;
        if (resumeFromId !== null && resumeFromId < id) resumeFromId = null;
      }
      emit(event);
      for (const callId of [...pendingCalls]) cancelCall(callId);
      return;
    }
    if (type === "user_transcript") {
      const id = eventId(field(event, "user_transcription_event"));
      if (id === null || isStaleTurnEvent(id) ||
        (lastUserTurnId !== null && id <= lastUserTurnId)) return;
      for (const callId of [...pendingCalls]) cancelCall(callId);
      if (connection !== live) return;
      lastUserTurnId = id;
      rememberTurnEvent(id);
      if (muted) {
        stopTurn?.abort();
        resumeFromId = id;
      }
    } else if (type === "agent_response") {
      const id = eventId(field(event, "agent_response_event"));
      if (isStaleTurnEvent(id)) return;
      if (muted) {
        if (resumeFromId === null || id === null || id < resumeFromId) return;
        muted = false;
        resumeFromId = null;
        confirmedMuteCutoff = null;
        muteStartedAtId = null;
        invokeHost(() => live.output.setVolume(1));
        emit({ type: "concierge.mode", mode: "speaking" });
      }
      rememberTurnEvent(id);
    } else if (type === "agent_response_correction") {
      const id = eventId(field(event, "agent_response_correction_event"));
      if (muted || isStaleTurnEvent(id)) return;
    } else if (type === "client_tool_call") {
      const call = readToolCall(event);
      if (call === null || seenCalls.has(call.callId)) return;
      seenCalls.add(call.callId);
      pendingCalls.add(call.callId);
      const id = eventId(field(event, "client_tool_call"));
      if (
        (muted && (resumeFromId === null || id === null || id < resumeFromId)) ||
        isStaleTurnEvent(id)
      ) {
        cancelCall(call.callId);
        return;
      }
      rememberTurnEvent(id);
    }
    emit(event);
  }

  function interrupt(live: ElevenLabsAgentsConnection): boolean {
    try {
      live.output.setVolume(0);
    } catch {
      release({ code: "dropped", message: "The ElevenLabs conversation could not stop audio." });
      return false;
    }
    muted = true;
    resumeFromId = null;
    confirmedMuteCutoff = null;
    muteStartedAtId = latestTurnEventId;
    for (const callId of [...pendingCalls]) cancelCall(callId);
    if (options.stopTurn === undefined || conversationId === null) return true;
    stopTurn?.abort();
    const request = new AbortController();
    const id = conversationId;
    stopTurn = request;
    void Promise.resolve().then(() => {
      if (!request.signal.aborted) return options.stopTurn?.(id, request.signal);
    }).catch(() => {
      // Local audio is already muted. The endpoint does not own the channel.
    }).finally(() => {
      if (stopTurn === request) stopTurn = null;
    });
    return true;
  }

  return {
    get state() { return state; },
    get conversationId() { return conversationId; },
    async open(signal: AbortSignalLike): Promise<void> {
      if (state === "open") return;
      if (opening !== null || signal.aborted) throw new Error(CONNECTION_ERROR);
      const attempt = new AbortController();
      opening = attempt;
      const cancel = (): void => release();
      signal.addEventListener("abort", cancel);
      notify("opening");
      try {
        const token = await options.getConversationToken(attempt.signal);
        if (attempt.signal.aborted || typeof token !== "string" || token.trim() === "") {
          throw new Error(CONNECTION_ERROR);
        }
        const live = await options.connect({ conversationToken: token, connectionType: "webrtc" });
        if (attempt.signal.aborted) {
          closeMedia(live);
          throw new Error(CONNECTION_ERROR);
        }
        connection = live;
        conversationId = validIdentifier(live.conversationId) ? live.conversationId : null;
        live.onDisconnect((details) => {
          if (connection !== live) return;
          const reason = field(details, "reason");
          if (reason === "agent" || reason === "user") {
            emit({ type: "concierge.ended" });
            if (connection === live) release();
            return;
          }
          const code = reason === "error" ? "dropped" : "closed-by-peer";
          release({ code, message: "The ElevenLabs conversation disconnected." });
        });
        // The SDK buffers outgoing notifications until a listener is installed.
        live.onOutgoingMessage?.(() => {});
        live.onModeChange?.((mode) => {
          if (connection === live && state === "open" && !muted) {
            emit({ type: "concierge.mode", mode });
          }
        });
        if (connection !== live || attempt.signal.aborted) throw new Error(CONNECTION_ERROR);
        notify("open");
        if (connection !== live || attempt.signal.aborted) throw new Error(CONNECTION_ERROR);
        // SDK notifications received during setup queue until a data listener
        // attaches. Let the session install the local catalog before draining.
        activate = setTimeout(() => {
          activate = undefined;
          if (connection !== live) return;
          try {
            live.onMessage((event) => receive(live, event));
          } catch {
            release({ code: "dropped", message: "The ElevenLabs conversation could not receive messages." });
          }
        }, 0);
      } catch {
        if (!attempt.signal.aborted) release({ code: "unreachable", message: CONNECTION_ERROR });
        throw new Error(CONNECTION_ERROR);
      } finally {
        if (opening === attempt) opening = null;
        signal.removeEventListener("abort", cancel);
      }
    },
    send(event: RealtimeWireEvent): boolean {
      const live = connection;
      if (state !== "open" || live === null) return false;
      if (event.type === INTERRUPT.type) return interrupt(live);
      if (event.type === "user_message" && typeof event.text === "string") {
        const message = { type: "user_message", text: event.text } as const;
        if (!muted) {
          for (const callId of [...pendingCalls]) cancelCall(callId);
          return send(message);
        }
        const cutoff = confirmedMuteCutoff;
        if (cutoff === null) return false;
        // Typed input has no speech transcript. Only resume past the
        // provider's interruption event, which fenced the previous turn.
        const priorTypedCutoff = typedCutoff;
        const priorResumeFrom = resumeFromId;
        confirmedMuteCutoff = null;
        typedCutoff = cutoff;
        resumeFromId = cutoff + 1;
        if (send(message)) return true;
        if (connection === live) {
          confirmedMuteCutoff = cutoff;
          typedCutoff = priorTypedCutoff;
          resumeFromId = priorResumeFrom;
        }
        return false;
      }
      if (
        event.type === "client_tool_result" && validIdentifier(event.tool_call_id) &&
        typeof event.result === "string" && typeof event.is_error === "boolean"
      ) {
        return send({ type: "client_tool_result", tool_call_id: event.tool_call_id, result: event.result, is_error: event.is_error });
      }
      return false;
    },
    close: () => release(),
    onEvent(listener) {
      events.add(listener);
      return () => { events.delete(listener); };
    },
    onStateChange(listener) {
      statuses.add(listener);
      return () => { statuses.delete(listener); };
    },
  };
}

/** Protocol codec with a local catalog and no hosted playback attestation. */
export function createElevenLabsAgentsProvider(): RealtimeProvider {
  return {
    id: "elevenlabs-agents",
    catalogMode: "local",
    playback: "host-signalled",
    echoesCorrelationId: false,
    encodeCatalog(): never {
      throw new Error("Configure ElevenLabs client tools on the hosted agent.");
    },
    decode(event: unknown): RealtimeSignal {
      switch (field(event, "type")) {
        case "concierge.ended":
          return { kind: "session.ended" };
        case "conversation_initiation_metadata":
          return { kind: "session.ready" };
        case "client_tool_call": {
          const call = readToolCall(event);
          return call === null ? IGNORE : { kind: "tool.requested", responseId: call.callId, raw: event };
        }
        case "user_transcript": {
          const data = field(event, "user_transcription_event");
          const id = eventId(data);
          const text = field(data, "user_transcript");
          return id !== null && typeof text === "string"
            ? { kind: "turn.transcribed", turnId: String(id), text }
            : IGNORE;
        }
        case "agent_response":
        case "agent_response_correction": {
          const correction = field(event, "type") === "agent_response_correction";
          const data = field(event, correction ? "agent_response_correction_event" : "agent_response_event");
          const id = eventId(data);
          const responseId = field(data, "response_id");
          const text = field(data, correction ? "corrected_agent_response" : "agent_response");
          if (typeof text !== "string" || (id === null && !validIdentifier(responseId))) return IGNORE;
          return {
            kind: "response.transcript",
            responseId: validIdentifier(responseId) ? responseId : String(id),
            text,
            final: true,
            ...(correction ? { correction: true } : {}),
          };
        }
        case "interruption":
          return { kind: "response.interrupted" };
        case "concierge.mode": {
          const mode = field(event, "mode");
          if (mode !== "speaking" && mode !== "listening") return IGNORE;
          return { kind: "provider.status", status: mode };
        }
        case "error":
        case "client_error":
          return { kind: "error", recoverable: false, message: "The ElevenLabs provider reported an error." };
        default:
          return IGNORE;
      }
    },
    extractBatch(source: RealtimeBatchSource): ToolBatch | null {
      const call = readToolCall(source.raw);
      if (call === null) return null;
      let args: string;
      try {
        args = asRecord(call.args) === null ? "" : (JSON.stringify(call.args) ?? "");
      } catch {
        args = "";
      }
      return {
        sessionId: source.sessionId,
        userTurnId: source.userTurnId,
        responseId: call.callId,
        catalogRevision: source.catalogRevision,
        signal: source.signal,
        calls: [{ callId: call.callId, name: call.name, arguments: args, outputIndex: 0 }],
      };
    },
    encodeToolResults(outcome: BatchDispatchOutcome): ReadonlyArray<RealtimeWireEvent> {
      return outcome.kind === "terminal"
        ? []
        : outcome.rows.map((row) => toolResult(row.callId, row.result, !row.result.ok));
    },
    encodeForeignToolResult(call: RealtimeForeignToolCall, result: unknown): RealtimeWireEvent {
      return toolResult(call.callId, result, field(result, "ok") === false || field(result, "status") === "error");
    },
    encodeToolRejection(callId, reason): RealtimeWireEvent {
      if (reason === "interrupted") return interruptedToolResult(callId);
      return toolResult(callId, { ok: false, reason: "tool_unavailable", message: "An explicit user turn is required." }, true);
    },
    encodeFollowUp: () => null,
    encodeUserText: (text) => [{ type: "user_message", text }],
    encodeInterrupt: () => INTERRUPT,
  };
}

/** Intended tool contract, using the object parameter schema from the app's catalog. */
export interface ElevenLabsClientToolContract {
  readonly name: string;
  readonly parameters?: unknown;
  readonly expectsResponse?: boolean | undefined;
}

export interface ElevenLabsClientToolMismatch {
  readonly toolName: string;
  readonly reason: "missing" | "unexpected" | "duplicate" | "parameters" | "expects_response";
}

const schemaMaps = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
const schemaValues = new Set([
  "items", "prefixItems", "contains", "additionalItems", "additionalProperties", "propertyNames",
  "unevaluatedItems", "unevaluatedProperties", "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
  "contentSchema",
]);
const annotations = new Set(["$schema", "$id", "title", "description"]);
const unstoredKeywords = new Set([
  // ElevenLabs drops these when it stores a tool.
  "minLength", "maxLength", "pattern", "format", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "multipleOf", "default", "const",
  // ElevenLabs rejects these, so a registered schema cannot contain them.
  "additionalProperties", "minItems", "maxItems", "uniqueItems",
]);
// ElevenLabs adds these to each stored schema node. Any other value makes
// ElevenLabs fill or hide the parameter, so the model cannot control it.
const platformDefaults = new Map<string, (value: unknown) => boolean>([
  ["dynamic_variable", (value) => value === ""],
  ["allowed_values_dynamic_variable", (value) => value === ""],
  ["is_omitted", (value) => value === false],
  ["is_system_provided", (value) => value === false],
  ["allowed_values", (value) => value === null],
  ["constant_value", (value) => value === "" || value === null],
]);

function canonicalSchema(value: unknown, position: "schema" | "map" | "literal" = "schema", unordered = false): string {
  if (Array.isArray(value)) {
    const entries = value.map((item) => canonicalSchema(item, position));
    if (unordered) entries.sort();
    return `[${entries.join(",")}]`;
  }
  const record = asRecord(value);
  if (record === null) return JSON.stringify(value);
  const entries: string[] = [];
  for (const name of Object.keys(record).sort()) {
    const item = ownData(record, name);
    if (position === "schema") {
      if (annotations.has(name) || unstoredKeywords.has(name)) continue;
      if (name === "enum" && item === null) continue;
      if (name === "required" && Array.isArray(item) && item.length === 0) continue;
      const neutral = platformDefaults.get(name);
      if (neutral !== undefined) {
        if (neutral(item)) continue;
        throw new Error("ElevenLabs controls this parameter.");
      }
    }
    let child: "schema" | "map" | "literal" = "literal";
    if (position === "map" || (position === "schema" && schemaValues.has(name))) child = "schema";
    else if (position === "schema" && schemaMaps.has(name)) child = "map";
    const sortArray = position === "schema" && (name === "required" || name === "enum");
    entries.push(`${JSON.stringify(name)}:${canonicalSchema(item, child, sortArray)}`);
  }
  return `{${entries.join(",")}}`;
}

/**
 * Compare the app's allowed tool contracts with the client tools assigned to
 * the deployed agent version. Pass an export of those tools, including
 * parameter schemas and waits for results.
 *
 * ElevenLabs stores each parameter schema with its own fields and keeps only
 * part of JSON Schema. The check accepts those fields at their defaults,
 * treats `enum: null` and an empty `required` list as absent, and ignores
 * keywords ElevenLabs drops or rejects, such as `minLength`, `pattern`,
 * `format`, `minimum`, `default`, `const`, and `additionalProperties`.
 * Concierge still validates arguments with the action's schema before a
 * handler runs. Tool names, `type`, `properties`, `required`, `items`, and
 * `enum` must match.
 *
 * It always reports `parameters` for a dynamic variable, a constant value,
 * allowed values, or a parameter ElevenLabs omits or provides itself, because
 * the model cannot control it.
 */
export function verifyElevenLabsClientTools(
  expected: ReadonlyArray<ElevenLabsClientToolContract>,
  configured: ReadonlyArray<unknown>,
): ReadonlyArray<ElevenLabsClientToolMismatch> {
  const tools = new Map<string, unknown>();
  const mismatches: ElevenLabsClientToolMismatch[] = [];
  for (const input of configured) {
    const tool = field(input, "tool_config") ?? input;
    const toolName = field(tool, "name");
    if (field(tool, "type") !== "client" || !validIdentifier(toolName)) continue;
    if (tools.has(toolName)) mismatches.push({ toolName, reason: "duplicate" });
    else tools.set(toolName, tool);
  }
  const expectedNames = new Set<string>();
  const emptySchema = { type: "object", properties: {}, required: [] };
  for (const { name: toolName, parameters, expectsResponse } of expected) {
    if (expectedNames.has(toolName)) {
      mismatches.push({ toolName, reason: "duplicate" });
      continue;
    }
    expectedNames.add(toolName);
    const tool = tools.get(toolName);
    if (tool === undefined) {
      mismatches.push({ toolName, reason: "missing" });
      continue;
    }
    const actual = field(tool, "parameters");
    try {
      if (canonicalSchema(actual ?? emptySchema) !== canonicalSchema(parameters ?? emptySchema)) {
        mismatches.push({ toolName, reason: "parameters" });
      }
    } catch {
      mismatches.push({ toolName, reason: "parameters" });
    }
    if ((field(tool, "expects_response") === true) !== (expectsResponse !== false)) {
      mismatches.push({ toolName, reason: "expects_response" });
    }
  }
  for (const toolName of tools.keys()) {
    if (!expectedNames.has(toolName)) mismatches.push({ toolName, reason: "unexpected" });
  }
  return mismatches;
}
