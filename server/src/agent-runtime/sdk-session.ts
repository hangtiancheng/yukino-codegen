import type { AgentSession, PromptInput, SessionEvent } from "@yukino.js/yukino";
import type { AgentEvent } from "@yukino.js/yukino/agent";

export function toAgentEvent(event: SessionEvent): AgentEvent | undefined {
  switch (event.type) {
    case "stream_text":
      return { type: event.type, ...event.payload };
    case "thinking_text":
      return { type: event.type, ...event.payload };
    case "thinking_complete":
      return { type: event.type, ...event.payload };
    case "tool_use":
      return { type: event.type, ...event.payload };
    case "tool_result":
      return { type: event.type, ...event.payload };
    case "turn_complete":
      return { type: event.type, ...event.payload };
    case "loop_complete":
      return { type: event.type, ...event.payload };
    case "steering_delivered":
      return { type: event.type, ...event.payload };
    case "usage":
      return { type: event.type, ...event.payload };
    case "error":
      return { type: event.type, ...event.payload };
    case "compact":
      return { type: event.type, ...event.payload };
    case "retry":
      return { type: event.type, ...event.payload };
    case "permission_request":
      return { type: event.type, ...event.payload };
    default:
      return undefined;
  }
}

export async function runSessionTurn(
  session: AgentSession,
  input: string | PromptInput | null,
  consume: (event: AgentEvent) => Promise<void>,
  options: { signal?: AbortSignal; maxIterations?: number } = {},
) {
  options.signal?.throwIfAborted();
  let pending = Promise.resolve();
  let remaining = options.maxIterations ?? 0;
  const client = session.runtime.client;
  const original = client.stream;
  let limitReached = false;
  if (remaining > 0) {
    client.stream = async function* (...args) {
      if (remaining-- <= 0) {
        limitReached = true;
        throw new Error("Agent reached maximum iterations");
      }
      yield* original.apply(this, args);
    };
  }
  const abort = () => {
    void session.abort("foreground").catch(() => undefined);
  };
  if (input === null) options.signal?.addEventListener("abort", abort, { once: true });
  const unsubscribe = session.subscribe((event) => {
    if (event.source !== "agent") return;
    const agentEvent = toAgentEvent(event);
    // Report budget exhaustion once, with the configured limit, after the SDK stops.
    if (!agentEvent || (limitReached && agentEvent.type === "error")) return;
    pending = pending
      .then(() => consume(agentEvent))
      .catch((error: unknown) => {
        void session.abort("foreground").catch(() => undefined);
        throw error;
      });
    void pending.catch(() => undefined);
  });
  try {
    const result =
      input === null
        ? await session.continueRun()
        : await session.prompt(input, options.signal ? { signal: options.signal } : {});
    await pending;
    if (limitReached)
      throw new Error(`Agent reached maximum iterations (${options.maxIterations})`);
    return result;
  } finally {
    if (options.maxIterations) client.stream = original;
    options.signal?.removeEventListener("abort", abort);
    unsubscribe();
    await pending;
  }
}
