import type {
  AbortSignalLike,
  BatchDispatchOutcome,
  DispatchRow,
  FailureOutcomeRow,
  ToolBatch,
  ToolCall,
} from "@full-self-browsing/concierge";
import { invokeHost } from "./host.js";
import type {
  RealtimeForeignToolCall,
  RealtimeProvider,
  RealtimeSessionOptions,
  RealtimeWireEvent,
} from "./types.js";

type Executor = NonNullable<RealtimeSessionOptions["executeForeignTool"]>;

const HOST_UNAVAILABLE = Object.freeze({
  status: "error",
  code: "tool_unavailable",
  message: "This tool is unavailable in the current context.",
});

const HOST_FAILED = Object.freeze({
  status: "error",
  code: "tool_failed",
  message: "The host tool could not complete.",
});

interface ToolExecution {
  readonly provider: RealtimeProvider;
  readonly signal: AbortSignalLike;
  readonly accept: (batch: ToolBatch) => Promise<BatchDispatchOutcome>;
  readonly isCurrent: () => boolean;
  readonly hostAvailable: (name: string) => boolean;
  readonly acknowledgedHosts: ReadonlySet<string>;
  readonly executor: Executor | undefined;
  readonly presentOutcome: RealtimeSessionOptions["presentOutcome"];
  readonly onResult: RealtimeSessionOptions["onToolResult"];
}

function invocation(batch: ToolBatch, call: ToolCall): RealtimeForeignToolCall {
  return Object.freeze({
    ...call,
    sessionId: batch.sessionId,
    responseId: batch.responseId,
    userTurnId: batch.userTurnId,
  });
}

function abortedHostWork(
  execute: Executor,
  call: RealtimeForeignToolCall,
  signal: AbortSignalLike,
): Promise<unknown> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(HOST_UNAVAILABLE);
      return;
    }
    const finish = (result: unknown): void => {
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = (): void => finish(HOST_UNAVAILABLE);
    signal.addEventListener("abort", onAbort);
    void Promise.resolve().then(() => {
      if (signal.aborted) return HOST_UNAVAILABLE;
      return execute(call, signal);
    }).then(finish, () => finish(HOST_FAILED));
  });
}

// Publication waits for the whole batch. If navigation overtakes one call,
// replace even the earlier buffered outputs while reporting each call once.
export async function unavailableToolResults(
  batch: ToolBatch,
  config: ToolExecution,
  firstUnreported: number,
): Promise<{ events: RealtimeWireEvent[]; stale: true } | null> {
  const failures: FailureOutcomeRow[] = [];
  const events: RealtimeWireEvent[] = [];
  for (const [index, call] of batch.calls.entries()) {
    const identity = invocation(batch, call);
    const onResult = index >= firstUnreported ? config.onResult : undefined;
    if (config.executor !== undefined && config.provider.encodeForeignToolResult !== undefined &&
        config.acknowledgedHosts.has(call.name)) {
      invokeHost(() => onResult?.({ source: "host", call: identity, result: HOST_UNAVAILABLE }));
      events.push(config.provider.encodeForeignToolResult(identity, HOST_UNAVAILABLE));
      continue;
    }
    const row: DispatchRow = {
      dispatchId: call.callId,
      callId: call.callId,
      name: call.name,
      outputIndex: call.outputIndex,
      result: { ok: false, reason: "catalog_stale", message: HOST_UNAVAILABLE.message },
    };
    failures.push(Object.freeze({ callId: call.callId, reason: row.result.reason, message: row.result.message }));
    invokeHost(() => onResult?.({ source: "page", call: identity, result: row.result }));
    events.push(...config.provider.encodeToolResults({ kind: "completed", rows: [row] }));
  }
  if (failures.length > 0) {
    const report = await config.presentOutcome(Object.freeze({ failures: Object.freeze(failures) }));
    if (report?.outcome !== "completed" || config.signal.aborted) return null;
  }
  return { events, stale: true };
}

export async function executeRealtimeTools(
  batch: ToolBatch,
  config: ToolExecution,
): Promise<Readonly<{ events: ReadonlyArray<RealtimeWireEvent>; stale: boolean }> | "terminal" | null> {
  const { provider, signal, accept, isCurrent, executor, acknowledgedHosts } = config;
  const events: RealtimeWireEvent[] = [];
  const calls = batch.calls;
  const hostResult = provider.encodeForeignToolResult;
  const hostEnabled = executor !== undefined && hostResult !== undefined;
  const emitPage = (outcome: BatchDispatchOutcome, group: ReadonlyArray<ToolCall>): void => {
    for (const row of outcome.rows) {
      const call = group.find((candidate) => candidate.callId === row.callId);
      if (call !== undefined) invokeHost(() => {
        config.onResult?.({ source: "page", call: invocation(batch, call), result: row.result });
      });
    }
    events.push(...provider.encodeToolResults(outcome));
  };

  let index = 0;
  while (index < calls.length && !signal.aborted) {
    if (!isCurrent()) return unavailableToolResults(batch, config, index);
    const call = calls[index];
    if (call === undefined) break;
    if (hostEnabled && acknowledgedHosts.has(call.name)) {
      const identity = invocation(batch, call);
      const result = config.hostAvailable(call.name)
        ? await abortedHostWork(executor, identity, signal)
        : HOST_UNAVAILABLE;
      if (signal.aborted) return null;
      if (!isCurrent()) return unavailableToolResults(batch, config, index);
      invokeHost(() => config.onResult?.({ source: "host", call: identity, result }));
      events.push(hostResult.call(provider, identity, result));
      index++;
      continue;
    }

    const start = index++;
    while (index < calls.length) {
      const next = calls[index];
      if (hostEnabled && next !== undefined && acknowledgedHosts.has(next.name)) break;
      index++;
    }
    const group = calls.slice(start, index);
    const outcome = await accept(Object.freeze({ ...batch, calls: group }));
    if (signal.aborted) return null;
    if (!isCurrent()) {
      if (outcome.kind === "terminal") return "terminal";
      return unavailableToolResults(batch, config, start);
    }
    if (outcome.kind === "terminal") {
      for (const row of outcome.rows) {
        const terminalCall = group.find((candidate) => candidate.callId === row.callId);
        if (terminalCall !== undefined) invokeHost(() => {
          config.onResult?.({ source: "page", call: invocation(batch, terminalCall), result: row.result });
        });
      }
      return "terminal";
    }
    emitPage(outcome, group);
  }
  return signal.aborted ? null : { events, stale: false };
}
