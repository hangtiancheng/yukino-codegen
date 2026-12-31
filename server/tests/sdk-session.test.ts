import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession } from "@yukino.js/yukino";
import type { LLMClient, StreamEvent } from "@yukino.js/yukino/llm";
import type { Tool } from "@yukino.js/yukino/tools";
import { describe, expect, it } from "vitest";
import { runSessionTurn } from "../src/agent-runtime/sdk-session.js";
import { aiEnvSchema } from "../src/config/ai.schema.js";

const end: StreamEvent = {
  type: "stream_end",
  stopReason: "end_turn",
  usage: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
};
const inspect: Tool = {
  name: "Inspect",
  description: "Inspect",
  category: "read",
  schema: () => ({
    name: "Inspect",
    description: "Inspect",
    input_schema: { type: "object", properties: {} },
  }),
  execute: async () => ({ output: "inspected", isError: false }),
};
async function fixture(toolCalls = 1) {
  const cwd = await mkdtemp(join(tmpdir(), "sdk-event-"));
  let calls = 0;
  const client: LLMClient = {
    protocol: "openai-compat",
    setSystemPrompt() {},
    async *stream() {
      if (calls++ < toolCalls) {
        yield {
          type: "tool_call_complete",
          toolId: `inspect-${calls}`,
          toolName: "Inspect",
          arguments: {},
        };
        yield { ...end, stopReason: "tool_use" };
      } else {
        yield { type: "text_delta", text: "done" };
        yield end;
      }
    },
  };
  const session = await createAgentSession({
    cwd,
    client,
    tools: [inspect],
    persist: false,
    disabled: true,
    config: { enable_memory: false },
  });
  return {
    session,
    calls: () => calls,
    close: async () => {
      await session.dispose();
      await rm(cwd, { recursive: true, force: true });
    },
  };
}
describe("SDK event consumption", () => {
  it("awaits ordered asynchronous persistence before finishing a turn", async () => {
    const state = await fixture();
    const types: string[] = [];
    try {
      const result = await runSessionTurn(state.session, "Inspect", async (event) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        types.push(event.type);
      });
      expect(result.status).toBe("completed");
      expect(types.indexOf("tool_result")).toBeGreaterThan(types.indexOf("tool_use"));
      expect(types.at(-1)).toBe("loop_complete");
    } finally {
      await state.close();
    }
  });
  it("allows more than 40 model requests by default", async () => {
    const state = await fixture(40);
    try {
      const result = await runSessionTurn(state.session, "Inspect", async () => {}, {
        maxIterations: aiEnvSchema.parse({}).AI_MAX_ITERATIONS,
      });
      expect(result.status).toBe("completed");
      expect(state.calls()).toBe(41);
    } finally {
      await state.close();
    }
  });
  it("enforces the host iteration budget before the next model request", async () => {
    const state = await fixture();
    try {
      const errors: Error[] = [];
      await expect(
        runSessionTurn(
          state.session,
          "Inspect",
          async (event) => {
            if (event.type === "error") errors.push(event.error);
          },
          { maxIterations: 1 },
        ),
      ).rejects.toThrow("maximum iterations (1)");
      expect(errors).toHaveLength(0);
      expect(state.calls()).toBe(1);
    } finally {
      await state.close();
    }
  });
  it("aborts the SDK and reports persistence failures", async () => {
    const state = await fixture();
    try {
      await expect(
        runSessionTurn(state.session, "Inspect", async () => {
          throw new Error("database unavailable");
        }),
      ).rejects.toThrow("database unavailable");
      expect(state.session.isBusy).toBe(false);
    } finally {
      await state.close();
    }
  });
});
