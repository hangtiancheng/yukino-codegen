import { expect, it, vi } from "vitest";
import { createModelProviderHealthCheck } from "../src/app-health-checks.js";

const { stream } = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock("@yukino.js/yukino/llm", async (original) => ({
  ...(await original<typeof import("@yukino.js/yukino/llm")>()),
  createClient: async () => ({ stream }),
}));
const provider = {
  name: "fixture",
  protocol: "openai-compat",
  base_url: "http://localhost",
  model: "test",
} as const;
it("requires a successful stream_end", async () => {
  stream.mockImplementationOnce(async function* () {
    yield { type: "text_delta", text: "ok" };
  });
  const check = createModelProviderHealthCheck(provider, 500);
  expect(await check.probe()).toBe("down");
  stream.mockImplementationOnce(async function* () {
    yield { type: "stream_end", stopReason: "end_turn" };
  });
  expect(await check.probe()).toBe("up");
});
it("coalesces probes and aborts the underlying request", async () => {
  stream.mockClear();
  const aborted = vi.fn();
  stream.mockImplementationOnce(async function* (_c, _t, signal: AbortSignal) {
    yield { type: "text_delta", text: "" };
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => {
        aborted();
        resolve();
      }),
    );
  });
  const check = createModelProviderHealthCheck(provider, 50);
  expect(await Promise.all([check.probe(), check.probe()])).toEqual(["down", "down"]);
  expect(stream).toHaveBeenCalledOnce();
  expect(aborted).toHaveBeenCalledOnce();
});
