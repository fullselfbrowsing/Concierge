import {
  assertSingleInstance,
  CONSENT_GRADE_ORDER,
  CONTRACT_VERSION,
  createSession,
} from "@full-self-browsing/concierge";
import type {
  BatchDispatchOutcome,
  CatalogAcknowledgement,
  CatalogRevision,
  ConsentGrade,
  ResolvedCatalog,
  Session,
  SessionDiagnostic,
  StageContext,
  ToolBatch,
  Transport,
  TransportCapabilities,
  TransportStatus,
} from "@full-self-browsing/concierge";
import {
  createRealtimeDeliveryLedger,
  type RealtimeDeliveryLedgerInternal,
} from "./delivery-ledger.js";
import {
  createDiagnostic,
  createBoundedStore,
  createLocalAbortController,
  invokeHost,
  isAbortLike,
  notifyDiagnostic,
  ownData,
  resolveScheduler,
  validIdentifier,
} from "./host.js";
import { createRealtimeTurnLedger } from "./turn-ledger.js";
import { executeRealtimeTools, unavailableToolResults } from "./tool-execution.js";
import type {
  RealtimeChannelState,
  RealtimeDiagnostic,
  RealtimeForeignTool,
  RealtimePlaybackEvent,
  RealtimeResponseRequest,
  RealtimeRuntimeStatus,
  RealtimeSessionHandle,
  RealtimeSessionOptions,
  RealtimeSignal,
  RealtimeSpeechReply,
  RealtimeTranscriptEvent,
  RealtimeWireEvent,
} from "./types.js";

const EXPECTED_CORE_CONTRACT_VERSION: number = 4;

const START_ERROR: string = "The realtime session could not start.";
const EXPLICIT_TURN_ERROR: string =
  "beginTurn is only available when turnSource is \"explicit\".";
const DEFAULT_ACK_TIMEOUT_MS: number = 10_000;

function clampGrade(
  requested: ConsentGrade,
  ceiling: ConsentGrade,
): ConsentGrade {
  const requestedRank: number = CONSENT_GRADE_ORDER.indexOf(requested);
  const ceilingRank: number = CONSENT_GRADE_ORDER.indexOf(ceiling);
  if (requestedRank <= ceilingRank) return requested;
  return ceiling;
}

function channelStatus(state: RealtimeChannelState): TransportStatus {
  if (state === "open") return "connected";
  if (state === "opening") return "connecting";
  if (state === "closed") return "closed";
  return "idle";
}

interface CatalogBinding {
  readonly catalog: ResolvedCatalog;
  readonly foreignNames: ReadonlySet<string>;
}

interface InFlightPublication extends CatalogBinding {
  readonly correlationId: string;
  cancelTimeout: (() => void) | undefined;
}

interface ResponseBinding {
  readonly publication: CatalogBinding | null;
  readonly turnId: string | null;
  readonly epoch: number;
  readonly catalogEpoch: number;
  readonly rendition: boolean;
  readonly origins: ReadonlyArray<string>;
  completed: boolean;
  playbackSettled: boolean;
}

interface ResponseRequest {
  readonly epoch: number;
  readonly origins: ReadonlyArray<string>;
  readonly rendition: boolean;
}

interface PendingAgentTranscript {
  readonly responseId: string;
  turnId: string | null;
  text: string;
  resolved: boolean;
}

function createHandle(
  session: Session,
  statusOf: () => RealtimeRuntimeStatus,
  catalogSettled: () => boolean,
  beginTurn: (turnId: string) => void,
  sendUserText: (text: string) => boolean,
  requestResponse: RealtimeSessionHandle["requestResponse"],
  requestContinuationAfterPlayback: RealtimeSessionHandle["requestContinuationAfterPlayback"],
  interrupt: () => void,
  resolveTranscript: (
    responseId: string,
    decision: "retain" | "discard",
  ) => void,
  attachReadbackHash: (originResponseId: string, readbackHash: string) => void,
  attest: RealtimeSessionHandle["attest"],
  stop: () => Promise<void>,
): RealtimeSessionHandle {
  return Object.freeze({
    session,
    status: statusOf,
    catalogSettled,
    beginTurn,
    sendUserText,
    requestResponse,
    requestContinuationAfterPlayback,
    interrupt,
    resolveTranscript,
    attachReadbackHash,
    attest,
    stop,
  });
}

/**
 * Open a live agent session against one Concierge instance.
 *
 * Constructs a `Transport` over `channel` + `provider`, hands it to core's
 * `createSession`, and owns connection lifecycle, the provider event
 * taxonomy, turn identity, delivery evidence, interruption, and result
 * emission.
 */
export async function createRealtimeSession(
  options: RealtimeSessionOptions,
): Promise<RealtimeSessionHandle> {
  assertSingleInstance();
  if (CONTRACT_VERSION !== EXPECTED_CORE_CONTRACT_VERSION) {
    throw new Error(
      `@full-self-browsing/concierge-realtime expected core contract v${EXPECTED_CORE_CONTRACT_VERSION} ` +
        `but found v${CONTRACT_VERSION}; upgrade or reinstall ` +
        `@full-self-browsing/concierge-realtime and @full-self-browsing/concierge together.`,
    );
  }

  const provider = options.provider;
  const channel = options.channel;
  const turnSource = options.turnSource;
  const revokeOn = options.bargeIn?.revokeOn ?? "turn-start";
  const abortWork = options.bargeIn?.abortWork !== false;
  const stopRendition = options.bargeIn?.stopRendition !== false;
  const acknowledgementTimeoutMs =
    options.acknowledgementTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
  const scheduler = resolveScheduler(options.scheduler);
  const playbackSource = options.playbackSource;
  const speechOutput = options.speechOutput;
  const silentSelection = provider.extractReply !== undefined;
  const localCatalog = provider.catalogMode === "local";
  const diagnose = (
    diagnostic: RealtimeDiagnostic | SessionDiagnostic,
  ): void => {
    if (options.onDiagnostic === undefined) return;
    invokeHost(() => {
      options.onDiagnostic?.(diagnostic);
    });
  };
  const emitRealtime = (
    code: RealtimeDiagnostic["code"],
    responseId?: string,
  ): void => {
    diagnose(createDiagnostic(code, responseId));
  };

  let consentGrade: ConsentGrade = options.consentGrade ?? "relayed";
  if (provider.playback === "host-signalled" && playbackSource === undefined && speechOutput === undefined) {
    if (consentGrade !== "none") emitRealtime("playback_source_missing");
    consentGrade = "none";
  }
  if (options.attestationWindowMs === undefined) {
    consentGrade = clampGrade(consentGrade, "relayed");
  }
  if (revokeOn === "playback-cleared") {
    consentGrade = clampGrade(consentGrade, "delivered");
  }

  const capabilities: TransportCapabilities = Object.freeze({
    consentGrade,
    userTurnIdentity:
      turnSource === "explicit" ? "human-attested" : "agent-forgeable",
    parallelCalls: true,
    dynamicCatalog: true,
    acknowledgesCatalog: !localCatalog,
  });

  const deliveryEvidence =
    provider.playback === "host-signalled"
      ? (playbackSource?.deliveryEvidence ?? "buffer-drain")
      : "buffer-drain";
  const deliveryLedger = createRealtimeDeliveryLedger({
    deliveryEvidence,
    attestationWindowMs: options.attestationWindowMs,
    scheduler: options.scheduler,
    onDiagnostic: (diagnostic) => diagnose(diagnostic),
  }) as RealtimeDeliveryLedgerInternal;
  const turnLedger = createRealtimeTurnLedger({
    provenance: capabilities.userTurnIdentity,
  });

  const connection = createLocalAbortController();
  let generation: number = 1;
  const attempt: number = generation;
  let active: boolean = true;
  let failed: boolean = false;
  let runtimeStatus: RealtimeRuntimeStatus = "connecting";
  let stopPromise: Promise<void> | null = null;
  let coreSession: Session | null = null;
  let acceptBatch:
    | ((batch: ToolBatch) => Promise<BatchDispatchOutcome>)
    | null = null;
  let emitAck: ((ack: CatalogAcknowledgement) => void) | null = null;
  let inFlight: InFlightPublication | null = null;
  const pendingCatalogs: ResolvedCatalog[] = [];
  let acknowledged: CatalogBinding | null = null;
  let liveCatalog: ResolvedCatalog | null = null;
  let liveContext: StageContext = options.initialContext;
  let nextCorrelation: number = 0;
  let firstAccepted: boolean = false;
  let resolveFirstAck: (() => void) | null = null;
  let rejectFirstAck: ((error: Error) => void) | null = null;
  const inFlightWork: Map<string, () => void> = new Map();
  const pendingTranscripts: Map<string, PendingAgentTranscript> = new Map();
  const statusListeners: Array<(status: TransportStatus) => void> = [];
  const responses = createBoundedStore<ResponseBinding>(512, 512);
  const explicitTranscriptTurns = createBoundedStore<string | null>(128, 128);
  const humanTurns = createBoundedStore<true>(128, 128);
  const transcriptPrivacy = createBoundedStore<boolean>(512, 512);
  const queuedHostResponses = new Set<string>();
  const requests = new Map<string, ResponseRequest>();
  const generatingResponses = new Set<string>();
  const playingResponses = new Set<string>();
  const uncorrelatedOrigins = new Set<string>();
  const appResponsePrefix = "concierge-response-";
  let workTail: Promise<void> = Promise.resolve();
  let responseSequence = 0;
  let typedTurnSequence = 0;
  let turnEpoch = 0;
  let catalogEpoch = 0;
  let externalSpeech: { epoch: number; abort: () => void } | undefined;
  let abortPageDispatch: (() => void) | undefined;
  let queuedSpeech: (() => void) | undefined;
  let privateReply = false;
  let continuation: Readonly<{ instructions: string; epoch: number }> | null = null;
  let continuationReady = false;

  const setRuntimeStatus = (next: RealtimeRuntimeStatus): void => {
    if (runtimeStatus === next) return;
    runtimeStatus = next;
    if (options.onStatusChange !== undefined) {
      invokeHost(() => {
        options.onStatusChange?.(next);
      });
    }
  };

  const emitTranscript = (event: RealtimeTranscriptEvent): void => {
    if (options.onTranscript === undefined) return;
    invokeHost(() => {
      options.onTranscript?.(event);
    });
  };

  const emitTransportStatus = (status: TransportStatus): void => {
    for (const listener of [...statusListeners]) {
      invokeHost(() => {
        listener(status);
      });
    }
  };

  const readForeignTools = (): ReadonlyArray<RealtimeForeignTool> | null => {
    if (options.foreignTools === undefined) return [];
    try {
      return options.foreignTools();
    } catch {
      return null;
    }
  };

  const foreignFor = (
    catalog: ResolvedCatalog,
    tools: ReadonlyArray<RealtimeForeignTool>,
    reportCollision: boolean,
  ): ReadonlyArray<RealtimeForeignTool> => {
    if (options.executeForeignTool === undefined) return tools;
    const taken = new Set(catalog.tools.map((tool) => tool.name));
    const counts = new Map<string, number>();
    for (const tool of tools) {
      const name = ownData(tool, "name");
      if (validIdentifier(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return tools.filter((tool) => {
      const name = ownData(tool, "name");
      if (!validIdentifier(name)) return false;
      if (!taken.has(name) && counts.get(name) === 1) return true;
      if (reportCollision) emitRealtime("catalog_collision");
      return false;
    });
  };

  const hostNames = (tools: ReadonlyArray<RealtimeForeignTool>): ReadonlySet<string> =>
    new Set(tools.map((tool) => ownData(tool, "name")).filter(validIdentifier));

  const sendEvent = (event: RealtimeWireEvent): boolean => {
    try {
      return channel.send(event);
    } catch {
      return false;
    }
  };

  const sendEncoded = (encode: () => RealtimeWireEvent): boolean => {
    try {
      return sendEvent(encode());
    } catch {
      return false;
    }
  };

  const rejectTool = (responseId: string, reason: "turn_required" | "interrupted"): void => {
    const reject = provider.encodeToolRejection;
    if (reject !== undefined && !sendEncoded(() => reject.call(provider, responseId, reason))) {
      emitRealtime("channel_send_failed", responseId);
      failed = true;
      void stopHandle();
    }
  };

  const acknowledge = (publication: CatalogBinding, accepted: boolean): void => {
    if (accepted) acknowledged = publication;
    if (emitAck !== null && !localCatalog) {
      const revision: CatalogRevision = publication.catalog.revision;
      invokeHost(() => emitAck?.(Object.freeze({ revision, accepted })));
    }
    if (accepted && !firstAccepted) {
      firstAccepted = true;
      resolveFirstAck?.();
      resolveFirstAck = null;
      rejectFirstAck = null;
    }
  };

  const publishNextCatalog = (): void => {
    if (!active || inFlight !== null) return;
    while (pendingCatalogs[0] !== undefined &&
           pendingCatalogs[0].revision !== liveCatalog?.revision) {
      const skipped = pendingCatalogs.shift();
      if (skipped !== undefined) acknowledge({ catalog: skipped, foreignNames: new Set() }, false);
    }
    const catalog = pendingCatalogs[0];
    if (catalog === undefined) return;
    const foreignTools: ReadonlyArray<RealtimeForeignTool> | null =
      readForeignTools();
    if (foreignTools === null && !localCatalog) return;
    const advertised = foreignFor(catalog, foreignTools ?? [], true);
    const publication = { catalog, foreignNames: hostNames(advertised) };
    if (localCatalog) {
      pendingCatalogs.shift();
      acknowledge(publication, true);
      return;
    }
    nextCorrelation += 1;
    const correlationId: string = `concierge-su-${nextCorrelation}`;
    let encoded: RealtimeWireEvent;
    try {
      encoded = provider.encodeCatalog(
        Object.freeze({ catalog, foreignTools: advertised, correlationId }),
      );
    } catch {
      return;
    }
    const current: InFlightPublication = { ...publication, correlationId, cancelTimeout: undefined };
    inFlight = current;
    pendingCatalogs.shift();
    if (!sendEvent(encoded)) {
      inFlight = null;
      pendingCatalogs.unshift(catalog);
      emitRealtime("channel_send_failed");
      return;
    }
    if (scheduler !== undefined && inFlight === current) {
      current.cancelTimeout = scheduler(() => {
        if (inFlight !== current) return;
        inFlight = null;
        emitRealtime("catalog_unacknowledged");
        acknowledge(current, false);
        if (!provider.echoesCorrelationId) {
          failed = true;
          void stopHandle();
          return;
        }
        publishNextCatalog();
      }, acknowledgementTimeoutMs);
    }
  };

  const publishCatalog = (catalog: ResolvedCatalog): void => {
    liveCatalog ??= catalog;
    if (
      inFlight?.catalog.revision !== catalog.revision &&
      !pendingCatalogs.some((pending) => pending.revision === catalog.revision)
    ) {
      pendingCatalogs.push(catalog);
    }
    publishNextCatalog();
  };

  const settleInFlight = (accepted: boolean, rejected?: boolean): void => {
    const current: InFlightPublication | null = inFlight;
    if (current === null) return;
    current.cancelTimeout?.();
    inFlight = null;
    if (rejected === true) emitRealtime("catalog_rejected");
    acknowledge(current, accepted);
    publishNextCatalog();
    if (accepted && inFlight === null && pendingCatalogs.length === 0 &&
        liveCatalog?.revision !== current.catalog.revision) {
      coreSession?.setContext(liveContext);
    }
    flushContinuation();
  };

  const matchesPublication = (correlationId: string | null): boolean => {
    if (inFlight === null) return false;
    if (provider.echoesCorrelationId || correlationId?.startsWith("concierge-su-") === true) {
      return correlationId === inFlight.correlationId;
    }
    return true;
  };

  const discardTranscript = (responseId: string): void => {
    const pending: PendingAgentTranscript | undefined =
      pendingTranscripts.get(responseId);
    if (pending === undefined || pending.resolved) return;
    pending.resolved = true;
    pendingTranscripts.delete(responseId);
    emitTranscript(
      Object.freeze({
        turnId: pending.turnId ?? pending.responseId,
        responseId: pending.responseId,
        role: "agent",
        text: pending.text,
        status: "discarded",
      }),
    );
  };

  const finalizeTranscript = (responseId: string): void => {
    const pending: PendingAgentTranscript | undefined =
      pendingTranscripts.get(responseId);
    if (pending === undefined || pending.resolved) return;
    pending.resolved = true;
    pendingTranscripts.delete(responseId);
    emitTranscript(
      Object.freeze({
        turnId: pending.turnId ?? pending.responseId,
        responseId: pending.responseId,
        role: "agent",
        text: pending.text,
        status: "final",
      }),
    );
  };

  function sendResponseRequest(options: {
    request?: RealtimeResponseRequest | undefined;
    speech?: RealtimeSpeechReply;
    afterTools?: boolean;
    origins?: readonly string[];
  } = {}): boolean {
    const { request, speech } = options;
    if (!active || requests.size >= 16) return false;
    const requestId = `${appResponsePrefix}${++responseSequence}`;
    let event: RealtimeWireEvent | null | undefined;
    try {
      event = speech === undefined
        ? provider.encodeFollowUp(request, requestId)
        : provider.encodeSpeech?.(speech.text, requestId);
    } catch {
      return false;
    }
    if (event == null) return options.afterTools === true;
    if (provider.correlatesResponseRequests === true || speech !== undefined) {
      requests.set(requestId, {
        epoch: turnEpoch,
        rendition: speech !== undefined,
        origins: options.origins ?? [],
      });
    }
    if (sendEvent(event)) return true;
    requests.delete(requestId);
    return false;
  }

  function flushContinuation(): void {
    if (!continuationReady || continuation === null || inFlight !== null ||
        pendingCatalogs.length !== 0 || liveCatalog?.revision !== acknowledged?.catalog.revision) return;
    const next = continuation;
    continuation = null;
    continuationReady = false;
    if (next.epoch !== turnEpoch) return;
    if (!sendResponseRequest({ request: { instructions: next.instructions } })) {
      deliveryLedger.revokeAll();
      emitRealtime("follow_up_failed");
    }
  }

  const finishPlaybackStatus = (): void => {
    if (playingResponses.size === 0 && generatingResponses.size === 0 &&
        (runtimeStatus === "speaking" || runtimeStatus === "responding")) {
      setRuntimeStatus("listening");
    }
  };

  const releaseQueuedSpeech = (): void => {
    if (externalSpeech !== undefined || playingResponses.size > 0) return;
    const next = queuedSpeech;
    queuedSpeech = undefined;
    next?.();
  };

  const applyPlayback = (event: RealtimePlaybackEvent, externalDrain = false): void => {
    const binding = responses.get(event.responseId);
    if (binding === undefined || binding.playbackSettled ||
        (silentSelection && !binding.rendition)) return;
    if (event.kind !== "started") queuedHostResponses.delete(event.responseId);
    if (binding.epoch !== turnEpoch) {
      if (event.kind !== "started" && playingResponses.delete(event.responseId)) {
        binding.playbackSettled = true;
        finishPlaybackStatus();
        invokeHost(() => options.onPlayback?.(event));
        releaseQueuedSpeech();
      }
      if (!silentSelection && revokeOn === "playback-cleared") {
        if (event.kind === "drained") deliveryLedger.playbackDrained(event.responseId);
        else if (event.kind === "cleared") deliveryLedger.playbackCleared(event.responseId);
      }
      return;
    }
    if (event.kind === "started") {
      if (playingResponses.has(event.responseId)) return;
      playingResponses.add(event.responseId);
      deliveryLedger.playbackStarted(event.responseId);
      if (silentSelection) setRuntimeStatus("speaking");
    } else {
      const wasPlaying = playingResponses.delete(event.responseId);
      if (event.kind === "drained") {
        if (!wasPlaying && !externalDrain) return;
        binding.playbackSettled = true;
        deliveryLedger.playbackDrained(event.responseId);
        finalizeTranscript(event.responseId);
        continuationReady = continuation !== null;
      } else {
        binding.playbackSettled = true;
        deliveryLedger.playbackCleared(event.responseId);
        discardTranscript(event.responseId);
        continuation = null;
        continuationReady = false;
      }
      finishPlaybackStatus();
    }
    invokeHost(() => options.onPlayback?.(event));
    flushContinuation();
  };

  const abortInFlightWork = (): void => {
    const aborts: ReadonlyArray<() => void> = [...inFlightWork.values()];
    inFlightWork.clear();
    for (const abort of aborts) invokeHost(abort);
  };

  // `cause` says who ended the turn. "turn" is a human turn start, "provider"
  // is the provider reporting that the human started speaking, and "local"
  // covers every other abandonment: interrupt(), stop intents, aborts,
  // failures and stop.
  const abandonTurn = (
    notifyProvider: boolean,
    cause: "local" | "turn" | "provider" = "local",
  ): void => {
    turnEpoch++;
    // A fresh chain keeps the next turn's tools from waiting behind
    // abandoned work, which may keep running when abortWork is false. Runs
    // from the abandoned turn still discard their output.
    workTail = Promise.resolve();
    // In explicit mode the human starting to speak follows the app's
    // beginTurn, so a provider interruption keeps the app's turn open.
    if (turnSource === "explicit" && cause !== "provider") turnLedger.reset();
    queuedSpeech = undefined;
    requests.clear();
    generatingResponses.clear();
    continuation = null;
    continuationReady = false;
    privateReply = false;
    uncorrelatedOrigins.clear();
    if (notifyProvider && stopRendition) {
      try {
        const cancel = provider.encodeInterrupt();
        const clear = playingResponses.size > 0 && speechOutput === undefined
          ? provider.encodePlaybackInterrupt?.()
          : null;
        if (cancel !== null && !sendEvent(cancel)) emitRealtime("channel_send_failed");
        if (clear != null && !sendEvent(clear)) emitRealtime("channel_send_failed");
      } catch {
        emitRealtime("channel_send_failed");
      }
    }
    if (stopRendition || !active) {
      externalSpeech?.abort();
      externalSpeech = undefined;
      const interrupted = new Set([...queuedHostResponses, ...playingResponses]);
      queuedHostResponses.clear();
      for (const responseId of interrupted) {
        const wasPlaying = playingResponses.delete(responseId);
        invokeHost(() => playbackSource?.interrupt(responseId));
        if (wasPlaying) invokeHost(() => options.onPlayback?.({ kind: "cleared", responseId }));
      }
    }
    for (const responseId of pendingTranscripts.keys()) discardTranscript(responseId);
    if (abortWork || silentSelection || localCatalog) abortInFlightWork();
    // A human turn start keeps readbacks that already drained and wait for
    // that human's attestation. Every other abandonment revokes them.
    deliveryLedger.revokeAll(Object.freeze({
      retainPlaying: !silentSelection && revokeOn === "playback-cleared" && notifyProvider,
      retainHolding: cause === "turn",
    }));
    if (active && runtimeStatus !== "connecting") setRuntimeStatus("listening");
  };

  const startTurn = (turnId: string, notifyProvider: boolean): void => {
    if (humanTurns.get(turnId) === true) return;
    humanTurns.set(turnId, true);
    abandonTurn(notifyProvider, "turn");
    turnLedger.openTurn(turnId);
  };

  // Provider item IDs and app-attested turn IDs are independent. Keep the
  // first association so late transcription cannot interrupt a newer turn.
  const transcriptTurn = (itemId: string): string | null => {
    if (turnSource === "detected") return itemId;
    const bound = explicitTranscriptTurns.get(itemId);
    if (bound !== undefined) return bound;
    const current = turnLedger.currentTurnId();
    explicitTranscriptTurns.set(itemId, current);
    return current;
  };

  const bindResponse = (responseId: string, requestId?: string, incomingTool = false): ResponseBinding | undefined => {
    if (responses.get(responseId) !== undefined) return undefined;
    const request = requestId === undefined ? undefined : requests.get(requestId);
    if (requestId !== undefined) requests.delete(requestId);
    const rendition = request?.rendition === true;
    const staleRequest = requestId?.startsWith(appResponsePrefix) === true && request === undefined;
    const binding: ResponseBinding = {
      publication: acknowledged,
      turnId: turnLedger.bindResponse(responseId) ?? (incomingTool && turnSource === "detected" ? responseId : null),
      epoch: staleRequest ? -1 : (request?.epoch ?? turnEpoch),
      catalogEpoch,
      rendition,
      origins: request?.origins ?? [],
      completed: false,
      playbackSettled: false,
    };
    responses.set(responseId, binding);
    if (binding.epoch !== turnEpoch) return undefined;
    if (rendition) {
      deliveryLedger.bindResponse(responseId, binding.origins);
    } else if (!silentSelection && !incomingTool) {
      deliveryLedger.bindResponse(responseId, provider.correlatesResponseRequests ? binding.origins : undefined);
    }
    return binding;
  };

  const playReply = (responseId: string, text: string, binding: ResponseBinding): void => {
    if (binding.epoch !== turnEpoch || !active) return;
    if (externalSpeech !== undefined || playingResponses.size > 0) {
      // A host may let the previous turn finish. Start this turn's reply
      // after that player releases the output.
      if (!stopRendition && externalSpeech?.epoch !== turnEpoch && queuedSpeech === undefined &&
          [...playingResponses].every((id) => responses.get(id)?.epoch !== turnEpoch)) {
        queuedSpeech = () => playReply(responseId, text, binding);
      }
      return;
    }
    if ([...requests.values()].some((request) => request.rendition)) return;
    const initial = Object.freeze({ responseId, userTurnId: binding.turnId ?? responseId, text });
    let wording: string;
    try {
      wording = (options.replyText?.(initial) ?? text).trim();
    } catch {
      wording = "";
    }
    if (wording.length === 0 || binding.epoch !== turnEpoch) {
      deliveryLedger.revokeAll();
      continuation = null;
      return;
    }
    const reply = Object.freeze({ ...initial, text: wording });
    const origins = provider.correlatesResponseRequests ? binding.origins : [...uncorrelatedOrigins];
    uncorrelatedOrigins.clear();
    if (speechOutput === undefined) {
      if (!sendResponseRequest({ speech: reply, origins })) {
        deliveryLedger.revokeAll();
        continuation = null;
        emitRealtime("speech_failed", responseId);
      }
      return;
    }
    responses.set(responseId, { ...binding, rendition: true, origins });
    deliveryLedger.bindResponse(responseId, origins);
    const speechWork = createLocalAbortController();
    externalSpeech = { epoch: turnEpoch, abort: speechWork.abort };
    if (!privateReply) {
      pendingTranscripts.set(responseId, {
        responseId, turnId: binding.turnId, text: wording, resolved: false,
      });
      emitTranscript(Object.freeze({
        turnId: reply.userTurnId, responseId, role: "agent", text: wording, status: "pending",
      }));
    }
    const onStarted = (): void => {
      if (active && !speechWork.signal.aborted) applyPlayback({ kind: "started", responseId });
    };
    void Promise.resolve().then(() => {
      if (!speechWork.signal.aborted) return speechOutput.speak(reply, speechWork.signal, onStarted);
    }).then(() => {
      if (!active || speechWork.signal.aborted) return;
      const encode = provider.encodeDeliveredReply;
      if (binding.epoch === turnEpoch && encode !== undefined && !sendEncoded(() => encode.call(provider, wording))) {
        emitRealtime("channel_send_failed", responseId);
        failed = true;
        void stopHandle();
        return;
      }
      applyPlayback({ kind: "drained", responseId }, true);
    }, () => {
      if (!active || speechWork.signal.aborted) return;
      applyPlayback({ kind: "cleared", responseId });
      emitRealtime("speech_failed", responseId);
    }).finally(() => {
      if (externalSpeech?.abort !== speechWork.abort) return;
      externalSpeech = undefined;
      releaseQueuedSpeech();
    });
  };

  const handleCompletedResponse = (
    responseId: string,
    raw: unknown,
  ): void => {
    const binding = responses.get(responseId);
    if (binding === undefined || binding.completed || binding.epoch !== turnEpoch) return;
    binding.completed = true;
    generatingResponses.delete(responseId);
    if (binding.rendition) {
      if (binding.playbackSettled) finishPlaybackStatus();
      deliveryLedger.generationCompleted(responseId);
      return;
    }
    let selection: ReturnType<NonNullable<typeof provider.extractReply>> | undefined;
    try {
      selection = provider.extractReply?.(raw);
    } catch {
      emitRealtime("provider_decode_failed", responseId);
      abandonTurn(false);
      return;
    }
    if (selection?.discardEvents.some((event) => !sendEvent(event))) {
      emitRealtime("channel_send_failed", responseId);
      failed = true;
      void stopHandle();
      return;
    }
    const publication = binding.publication;
    const userTurnId = binding.turnId;
    const work = createLocalAbortController();
    const isTurnCurrent = (): boolean => active && !work.signal.aborted && binding.epoch === turnEpoch;
    let batch: ToolBatch | null = null;
    if (publication !== null && userTurnId !== null) {
      deliveryLedger.rememberOriginTurn(responseId, userTurnId);
      const defer = deliveryLedger.deferFor(responseId);
      try {
        batch = provider.extractBatch(Object.freeze({
          raw,
          sessionId: options.sessionId,
          userTurnId,
          catalogRevision: publication.catalog.revision,
          signal: work.signal,
          deferUntilDelivered: consentGrade === "none" ? undefined : (effect: Parameters<typeof defer>[0]) => {
            if (isTurnCurrent()) defer(effect);
            else invokeHost(() => effect({ responseId, outcome: "interrupted" }));
          },
        }));
      } catch {
        emitRealtime("batch_extract_failed", responseId);
      }
    }

    if (!silentSelection) deliveryLedger.generationCompleted(responseId);
    if (batch === null || batch.calls.length === 0 || publication === null || acceptBatch === null) {
      if (selection?.text) playReply(responseId, selection.text, binding);
      else if (!playingResponses.size && !generatingResponses.size) {
        if (silentSelection) {
          uncorrelatedOrigins.clear();
          deliveryLedger.revokeAll();
        }
        setRuntimeStatus("listening");
      }
      return;
    }

    const acceptedBatch: ToolBatch = batch;
    const dispatch = acceptBatch;
    const accept = async (group: ToolBatch): Promise<BatchDispatchOutcome> => {
      const page = createLocalAbortController();
      abortPageDispatch = page.abort;
      work.signal.addEventListener("abort", page.abort);
      try {
        return await dispatch(Object.freeze({ ...group, signal: page.signal }));
      } finally {
        work.signal.removeEventListener("abort", page.abort);
        // Runs from an abandoned turn can overlap the current one. Clear the
        // handle only if it still belongs to this dispatch.
        if (abortPageDispatch === page.abort) abortPageDispatch = undefined;
      }
    };
    const isCurrent = (): boolean => isTurnCurrent() &&
      binding.catalogEpoch === catalogEpoch &&
      liveCatalog?.revision === publication.catalog.revision &&
      coreSession?.catalog()?.revision === publication.catalog.revision;
    const hostAvailable = (name: string): boolean => {
      const current = readForeignTools();
      return liveCatalog !== null && current !== null &&
        hostNames(foreignFor(liveCatalog, current, false)).has(name);
    };
    inFlightWork.set(responseId, () => {
      work.abort();
      if (active && localCatalog) rejectTool(responseId, "interrupted");
    });
    setRuntimeStatus("working");
    const run = async (): Promise<void> => {
      if (!isTurnCurrent()) {
        inFlightWork.delete(responseId);
        return;
      }
      try {
        if (options.transcriptPolicy?.(acceptedBatch) === "private") privateReply = true;
      } catch {
        privateReply = true;
      }
      invokeHost(() => options.onToolBatch?.(acceptedBatch));
      try {
        const execution = {
          provider, signal: work.signal, accept, isCurrent, hostAvailable,
          acknowledgedHosts: publication.foreignNames,
          executor: options.executeForeignTool,
          onResult: options.onToolResult, presentOutcome: options.presentOutcome,
        };
        let result = await executeRealtimeTools(acceptedBatch, execution);
        if (!isTurnCurrent()) return;
        if (result === "terminal") {
          void stopHandle();
          return;
        }
        if (result !== null && !result.stale && !isCurrent()) {
          result = await unavailableToolResults(acceptedBatch, execution, acceptedBatch.calls.length);
        }
        if (!isTurnCurrent()) return;
        if (result?.stale) {
          uncorrelatedOrigins.clear();
          deliveryLedger.revokeAll();
          continuation = null;
        }
        if (result === null || result.events.some((event) => !isTurnCurrent() || !sendEvent(event)) ||
            !sendResponseRequest({
              afterTools: true,
              origins: silentSelection ? [...binding.origins, responseId] : [responseId],
            })) {
          emitRealtime("follow_up_failed", responseId);
          abandonTurn(false);
        } else if (silentSelection && !provider.correlatesResponseRequests && !result.stale) {
          // The next reply voices this origin only once its results and
          // follow-up are on the wire. A reply that was already generating is
          // not about these results.
          uncorrelatedOrigins.add(responseId);
        }
      } catch {
        if (isTurnCurrent()) {
          emitRealtime("follow_up_failed", responseId);
          abandonTurn(false);
        }
      } finally {
        inFlightWork.delete(responseId);
        if (active && binding.epoch === turnEpoch && runtimeStatus === "working") {
          setRuntimeStatus("listening");
        }
      }
    };
    workTail = workTail.then(run, run);
  };

  const handleSignal = (signal: RealtimeSignal): void => {
    switch (signal.kind) {
      case "ignored":
        return;
      case "session.ended":
        void stopHandle();
        return;
      case "session.ready":
        publishNextCatalog();
        return;
      case "session.configured":
        if (!matchesPublication(signal.correlationId)) return;
        settleInFlight(true);
        return;
      case "session.rejected":
        if (!matchesPublication(signal.correlationId)) return;
        if (signal.recoverable) {
          settleInFlight(false, true);
          return;
        }
        failed = true;
        void stopHandle();
        return;
      case "turn.started":
        if (turnSource === "detected") {
          startTurn(signal.turnId, true);
          if (turnLedger.currentTurnId() === signal.turnId) emitTranscript(Object.freeze({
            turnId: signal.turnId, responseId: null, role: "human", text: "", status: "partial",
          }));
        } else {
          transcriptTurn(signal.turnId);
        }
        return;
      case "turn.committed":
        if (turnSource === "detected") startTurn(signal.turnId, false);
        else transcriptTurn(signal.turnId);
        return;
      case "turn.transcribing": {
        const turnId = transcriptTurn(signal.turnId);
        if (privateReply) return;
        emitTranscript(Object.freeze({
          turnId: turnId ?? signal.turnId, responseId: null, role: "human",
          text: signal.text, status: "partial",
        }));
        return;
      }
      case "turn.transcribed": {
        if (turnSource === "detected" && (localCatalog || turnLedger.currentTurnId() === null)) {
          startTurn(signal.turnId, false);
        } else if (localCatalog) {
          // The channel settles every pending call as aborted on a new user
          // transcript, so abort the matching work to keep results consistent
          // with what the agent was told.
          abortInFlightWork();
        }
        const turnId = transcriptTurn(signal.turnId);
        if (!privateReply) {
          emitTranscript(Object.freeze({
            turnId: turnId ?? signal.turnId, responseId: null,
            role: "human", text: signal.text, status: "final",
          }));
        }
        if (turnId !== null && turnLedger.currentTurnId() === turnId &&
            options.stopIntent?.(signal.text) === true) abandonTurn(true);
        return;
      }
      case "turn.transcription_failed":
        if (turnSource === "detected" && turnLedger.currentTurnId() === null) {
          startTurn(signal.turnId, false);
        }
        emitTranscript(Object.freeze({
          turnId: transcriptTurn(signal.turnId) ?? signal.turnId, responseId: null, role: "human", text: "", status: "discarded",
        }));
        return;
      case "response.created": {
        const binding = bindResponse(signal.responseId, signal.requestId);
        if (binding === undefined) return;
        if (playbackSource !== undefined && playbackSource.deliveryEvidence === "buffer-drain") {
          queuedHostResponses.add(signal.responseId);
        }
        generatingResponses.add(signal.responseId);
        const boundTurn = binding.turnId;
        if (boundTurn !== null) {
          const pending: PendingAgentTranscript | undefined =
            pendingTranscripts.get(signal.responseId);
          if (pending !== undefined) pending.turnId = boundTurn;
        }
        setRuntimeStatus("responding");
        return;
      }
      case "response.transcript": {
        const binding = responses.get(signal.responseId);
        let hidden = privateReply;
        if (signal.final && localCatalog && options.transcriptPolicy !== undefined) {
          const previous = transcriptPrivacy.get(signal.responseId);
          hidden = previous ?? (signal.correction === true || privateReply);
          transcriptPrivacy.set(signal.responseId, hidden);
        }
        if (hidden || (silentSelection && !binding?.rendition) ||
            (binding !== undefined && binding.epoch !== turnEpoch)) return;
        const turnId = binding?.turnId ?? turnLedger.currentTurnId();
        if (signal.final === true) {
          emitTranscript(Object.freeze({
            turnId: turnId ?? signal.responseId,
            responseId: signal.responseId,
            role: "agent",
            text: signal.text,
            status: "final",
          }));
          return;
        }
        const pending: PendingAgentTranscript = {
          responseId: signal.responseId,
          turnId,
          text: signal.text,
          resolved: false,
        };
        pendingTranscripts.set(signal.responseId, pending);
        emitTranscript(
          Object.freeze({
            turnId: turnId ?? signal.responseId,
            responseId: signal.responseId,
            role: "agent",
            text: signal.text,
            status: "pending",
          }),
        );
        return;
      }
      case "response.completed":
        handleCompletedResponse(signal.responseId, signal.raw);
        return;
      case "tool.requested": {
        if (!localCatalog) return;
        const binding = bindResponse(signal.responseId, undefined, true);
        if (binding === undefined) return;
        if (binding.turnId === null) {
          rejectTool(signal.responseId, "turn_required");
          return;
        }
        handleCompletedResponse(signal.responseId, signal.raw);
        return;
      }
      case "response.aborted":
        if (responses.get(signal.responseId)?.epoch === turnEpoch) {
          abandonTurn(false);
        }
        inFlightWork.get(signal.responseId)?.();
        inFlightWork.delete(signal.responseId);
        deliveryLedger.playbackCleared(signal.responseId);
        discardTranscript(signal.responseId);
        if (runtimeStatus === "responding" || runtimeStatus === "working") {
          setRuntimeStatus("listening");
        }
        return;
      case "response.interrupted":
        abandonTurn(false, "provider");
        return;
      case "provider.status":
        setRuntimeStatus(signal.status);
        return;
      case "playback":
        applyPlayback(signal.event);
        return;
      case "error":
        if (signal.recoverable) {
          const requestId = signal.requestId;
          const request = requestId === undefined ? undefined : requests.get(requestId);
          if (requestId !== undefined && request !== undefined) {
            requests.delete(requestId);
            if (request.rendition || request.origins.length > 0) {
              deliveryLedger.revokeOrigins(request.origins);
              continuation = null;
            }
          }
          emitRealtime("response_request_rejected");
          return;
        }
        emitRealtime("channel_fault");
        failed = true;
        void stopHandle();
        return;
      default:
        return;
    }
  };

  const onChannelEvent = (event: unknown): void => {
    if (!active) return;
    let decoded: RealtimeSignal;
    try {
      decoded = provider.decode(event);
    } catch {
      emitRealtime("provider_decode_failed");
      return;
    }
    handleSignal(decoded);
  };

  const onChannelState = (state: RealtimeChannelState): void => {
    emitTransportStatus(channelStatus(state));
    if (state === "open") publishNextCatalog();
    if (state === "closed" && active) {
      failed = true;
      emitRealtime("channel_fault");
      void stopHandle();
    }
  };

  let unsubscribeEvents: () => void = () => {};
  let unsubscribeState: () => void = () => {};
  let unsubscribePlayback: () => void = () => {};
  const onAbort = (): void => { void stopHandle(); };

  function stopHandle(): Promise<void> {
    if (stopPromise !== null) return stopPromise;
    active = false;
    generation += 1;
    options.signal?.removeEventListener("abort", onAbort);
    connection.abort();
    inFlight?.cancelTimeout?.();
    inFlight = null;
    pendingCatalogs.length = 0;
    acknowledged = null;
    rejectFirstAck?.(new Error(START_ERROR));
    rejectFirstAck = null;
    resolveFirstAck = null;
    abandonTurn(false);
    abortInFlightWork();
    invokeHost(unsubscribeEvents);
    invokeHost(unsubscribeState);
    invokeHost(unsubscribePlayback);
    deliveryLedger.reset();
    turnLedger.reset();
    responses.clear();
    transcriptPrivacy.clear();
    humanTurns.clear();
    explicitTranscriptTurns.clear();
    for (const responseId of [...pendingTranscripts.keys()]) {
      discardTranscript(responseId);
    }
    try {
      channel.close();
    } catch {
      // Channel close is best effort during teardown.
    }
    const sessionStop: Promise<void> =
      coreSession?.stop() ?? Promise.resolve();
    stopPromise = sessionStop.then(() => {
      setRuntimeStatus(failed ? "failed" : "closed");
    });
    return stopPromise;
  }

  try {
    if (options.signal?.aborted === true) throw new Error(START_ERROR);
    options.signal?.addEventListener("abort", onAbort);
    unsubscribeEvents = channel.onEvent(onChannelEvent);
    unsubscribeState = channel.onStateChange((state, fault) => {
      if (fault !== undefined && active) {
        failed = true;
        emitRealtime("channel_fault");
        void stopHandle();
        return;
      }
      onChannelState(state);
    });
    if (playbackSource !== undefined) {
      unsubscribePlayback = playbackSource.onPlayback((event) => {
        if (!active) return;
        invokeHost(() => {
          applyPlayback(event);
        });
      });
    }

    await channel.open(connection.signal);
    if (attempt !== generation || connection.signal.aborted) {
      channel.close();
      throw new Error(START_ERROR);
    }

    const transport: Transport = {
      capabilities,
      get status(): TransportStatus {
        return channelStatus(channel.state);
      },
      setCatalog(catalog: ResolvedCatalog): void {
        publishCatalog(catalog);
      },
      onStatusChange(cb: (status: TransportStatus) => void): () => void {
        statusListeners.push(cb);
        return (): void => {
          const index: number = statusListeners.indexOf(cb);
          if (index >= 0) statusListeners.splice(index, 1);
        };
      },
      onToolBatch(cb: (batch: ToolBatch) => Promise<BatchDispatchOutcome>): () => void {
        acceptBatch = cb;
        return (): void => {
          if (acceptBatch === cb) acceptBatch = null;
        };
      },
      onCatalogAcknowledged(
        cb: (ack: CatalogAcknowledgement) => void,
      ): () => void {
        emitAck = cb;
        return (): void => {
          if (emitAck === cb) emitAck = null;
        };
      },
    };

    coreSession = createSession({
      concierge: options.concierge,
      transport,
      presentOutcome: options.presentOutcome,
      initialContext: options.initialContext,
      onDiagnostic: (diagnostic) => diagnose(diagnostic),
    });

    if (attempt !== generation) {
      await stopHandle();
      throw new Error(START_ERROR);
    }

    if (!firstAccepted) {
      const firstAck: Promise<void> = new Promise<void>((resolve, reject) => {
        resolveFirstAck = resolve;
        rejectFirstAck = reject;
      });
      let cancelWait: (() => void) | undefined;
      if (scheduler !== undefined) {
        cancelWait = scheduler(() => {
          emitRealtime("catalog_unacknowledged");
          rejectFirstAck?.(new Error(START_ERROR));
        }, acknowledgementTimeoutMs);
      }
      try {
        await firstAck;
      } catch (error) {
        cancelWait?.();
        await stopHandle();
        throw error instanceof Error ? error : new Error(START_ERROR);
      }
      cancelWait?.();
    }

    if (attempt !== generation) {
      await stopHandle();
      throw new Error(START_ERROR);
    }

    setRuntimeStatus("listening");
    const runningSession = coreSession;
    const session: Session = Object.freeze({
      ...runningSession,
      setContext(context: StageContext): void {
        if (!active) return;
        liveContext = context;
        const nextCatalog = options.concierge.resolveCatalog(context);
        if (nextCatalog.revision !== liveCatalog?.revision) {
          catalogEpoch++;
          abortPageDispatch?.();
        }
        liveCatalog = nextCatalog;
        runningSession.setContext(context);
      },
      stop: stopHandle,
    });
    return createHandle(
      session,
      () => runtimeStatus,
      () => inFlight === null && pendingCatalogs.length === 0 &&
        liveCatalog?.revision === acknowledged?.catalog.revision,
      (turnId: string): void => {
        if (turnSource !== "explicit") throw new Error(EXPLICIT_TURN_ERROR);
        if (!validIdentifier(turnId)) return;
        if (active) startTurn(turnId, !localCatalog && (silentSelection || turnLedger.currentTurnId() !== null));
      },
      (text: string): boolean => {
        if (!active) return false;
        let events: ReadonlyArray<RealtimeWireEvent>;
        const requestId = provider.correlatesResponseRequests === true
          ? `${appResponsePrefix}${++responseSequence}`
          : undefined;
        try {
          events = provider.encodeUserText(text, requestId);
        } catch {
          return false;
        }
        const typedTurnId = turnSource === "detected"
          ? `concierge-text-${++typedTurnSequence}`
          : null;
        if (typedTurnId !== null) {
          startTurn(typedTurnId, !localCatalog);
        } else if (localCatalog) {
          // The channel settles every pending call as aborted on a typed
          // message, so abort the matching work to keep results consistent
          // with what the agent was told.
          abortInFlightWork();
        }
        if (requestId !== undefined) requests.set(requestId, { epoch: turnEpoch, origins: [], rendition: false });
        for (const event of events) {
          if (!sendEvent(event)) {
            emitRealtime("channel_send_failed");
            abandonTurn(false);
            return false;
          }
        }
        if (typedTurnId !== null) emitTranscript(Object.freeze({
          turnId: typedTurnId, responseId: null, role: "human", text, status: "final",
        }));
        return true;
      },
      (request?: RealtimeResponseRequest): boolean => sendResponseRequest({ request }),
      (instructions: string): boolean => {
        if (!active || localCatalog || continuation !== null || !instructions.trim()) return false;
        continuation = { instructions, epoch: turnEpoch };
        return true;
      },
      (): void => {
        if (active) abandonTurn(true);
      },
      (responseId: string, decision: "retain" | "discard"): void => {
        if (decision === "discard") discardTranscript(responseId);
        else finalizeTranscript(responseId);
      },
      (originResponseId: string, readbackHash: string): void => {
        deliveryLedger.attachReadbackHash(originResponseId, readbackHash);
      },
      (attestation) => {
        deliveryLedger.observeAttestation(attestation);
      },
      stopHandle,
    );
  } catch (error) {
    if (isAbortLike(error) || attempt !== generation) {
      await stopHandle();
      throw new Error(START_ERROR);
    }
    await stopHandle();
    throw error instanceof Error && error.message === START_ERROR
      ? error
      : new Error(START_ERROR);
  }
}
