import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentSession, createAgentSession } from "@yukino.js/yukino";
import type { Message } from "@yukino.js/yukino/conversation";
import type { LLMClient, StreamEvent } from "@yukino.js/yukino/llm";
import { BashTool } from "@yukino.js/yukino/tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentRuntime } from "../src/agent-runtime/agent-runtime.js";
import { createGitRuntime } from "../src/agent-runtime/git-runtime.js";
import {
  type AgentServerMessage,
  agentServerMessageSchema,
} from "../src/agent-runtime/protocol.js";
import { workspaceSessionConfig } from "../src/agent-runtime/session-config.js";
import { createSkillRuntime } from "../src/agent-runtime/skill-runtime.js";
import type { AgentStores } from "../src/agent-runtime/stores.js";
import { TurnGate } from "../src/agent-runtime/turn-gate.js";
import * as config from "../src/config/index.js";
import type { AgentMcpServerModel } from "../src/generated/prisma/models/AgentMcpServer.js";
import type { AgentWorkspaceModel } from "../src/generated/prisma/models/AgentWorkspace.js";
import { createMetricsService } from "../src/observability/index.js";

const end: StreamEvent = {
  type: "stream_end",
  stopReason: "end_turn",
  usage: { inputTokens: 2, outputTokens: 3, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
};
const cleanup: (() => Promise<void>)[] = [];
function useFixtureConfig() {
  vi.spyOn(config, "env", "get").mockReturnValue(
    config.envSchema.parse({
      NODE_ENV: "test",
      YUKINO_CONFIG_PATH: fileURLToPath(new URL("./fixtures/harness.yaml", import.meta.url)),
      AI_MODEL: "fixture",
      AI_BASE_URL: "https://model.example/v1",
    }),
  );
}
beforeEach(useFixtureConfig);
afterEach(async () => {
  vi.restoreAllMocks();
  for (const release of cleanup.splice(0).reverse()) await release();
});

async function fixture(firstCall: StreamEvent[] = [], restored: Message[] = []) {
  const root = await mkdtemp(join(tmpdir(), "codegen-sdk-"));
  const workDir = join(root, "workspace");
  const now = new Date();
  const workspace: AgentWorkspaceModel = {
    id: 3n,
    appId: 2n,
    userId: 1n,
    createTime: now,
    updateTime: now,
    currentSessionId: null,
    runtimeOwner: null,
    runtimeUntil: null,
    hooksEnabled: false,
    memoryEnabled: false,
    shellEnabled: false,
    sandboxEnabled: false,
    sandboxAutoAllow: false,
    permissionMode: "BYPASS_PERMISSIONS",
    modelOverride: null,
    thinkingLevel: null,
  };
  const dbSession = {
    id: randomUUID(),
    lastEventSequence: 0n,
    context: restored.length ? { messages: restored } : {},
    activeSkills: [],
  };
  let sequence = 0n;
  const saved: Message[][] = [];
  const messages: AgentServerMessage[] = [];
  let sdk: AgentSession | undefined;
  let calls = 0;
  const responses = [firstCall];
  const conversations: Message[][] = [];
  const client: LLMClient = {
    protocol: "openai-compat",
    setSystemPrompt() {},
    async *stream(conv) {
      conversations.push(structuredClone(conv.getMessages()));
      calls++;
      const response = responses.shift();
      if (response?.length) {
        yield* response;
        yield { ...end, stopReason: "tool_use" };
      } else {
        yield { type: "text_delta", text: "Generated with SDK" };
        yield end;
      }
    },
  };
  const statuses: string[] = [];
  const stores = {
    sessions: {
      createAndSetCurrent: vi.fn(async () => ({ ...dbSession, id: randomUUID() })),
      findById: vi.fn(async () => dbSession),
      claimTurn: vi.fn(async () => true),
      rewind: vi.fn(),
      updateStatus: vi.fn(async (_id: string, status: string) => {
        statuses.push(status);
      }),
      saveContext: vi.fn(async (_id: string, state: { context: { messages: Message[] } }) => {
        saved.push(state.context.messages);
        return null;
      }),
    },
    transcript: {
      listBacklog: vi.fn(async () => []),
      listRecent: vi.fn(async () => []),
      appendNext: vi.fn(async (entry: object) => ({
        ...entry,
        sequence: ++sequence,
        createTime: now,
      })),
    },
    workspaces: {
      updateSettings: vi.fn(async (_id: bigint, patch: object) => Object.assign(workspace, patch)),
    },
    mcp: { listEnabled: vi.fn(async () => []) },
    hooks: { listEnabled: vi.fn(async () => []) },
    interactions: {
      cancelPending: vi.fn(async () => ({})),
      create: vi.fn(async () => ({ id: randomUUID() })),
      answer: vi.fn(async () => ({})),
    },
  } as unknown as AgentStores;
  const git = createGitRuntime();
  vi.spyOn(git, "snapshot").mockResolvedValue("checkpoint");
  const turnGate = new TurnGate(1);
  const runtime = new AgentRuntime({
    turnGate,
    workspace,
    appId: 2n,
    workDir,
    stores,
    git,
    metrics: createMetricsService(),
    createSession: async (config) => {
      sdk = await createAgentSession({ ...config, client });
      const setModel = sdk.setModel.bind(sdk);
      vi.spyOn(sdk, "setModel").mockImplementation((model) => setModel(model, client));
      return sdk;
    },
  });
  runtime.addConnection({
    id: "connection",
    userId: 1n,
    readOnly: false,
    send: (message) => messages.push(message),
    close() {},
  });
  cleanup.push(async () => {
    await runtime.dispose();
    await rm(root, { force: true, recursive: true });
  });
  return {
    turnGate,
    runtime,
    workspace,
    workDir,
    messages,
    stores,
    statuses,
    saved,
    sdk: () => sdk,
    calls: () => calls,
    conversations,
    queueResponse: (events: StreamEvent[]) => responses.push(events),
  };
}

const tool = (name: string, args: Record<string, unknown>, id = "tool-1"): StreamEvent => ({
  type: "tool_call_complete",
  toolId: id,
  toolName: name,
  arguments: args,
});
const input = (text: string) => ({ input: text, requestId: randomUUID(), turnId: randomUUID() });
const toolResults = (messages: AgentServerMessage[]) =>
  messages.flatMap((message) =>
    message.type === "event" && message.event.kind === "tool_result"
      ? [message.event.payload as Record<string, unknown>]
      : [],
  );

describe("codegen AgentSession integration", () => {
  it.each([true, false])(
    "honors native preferences and the workspace shell setting (%s)",
    async (shellEnabled) => {
      const state = await fixture();
      state.workspace.shellEnabled = shellEnabled;
      await state.runtime.submit(input("start"));
      const session = state.sdk();
      if (!session) throw new Error("Expected session");
      expect(session.runtime.preferences).toMatchObject({
        auto_compaction: false,
        auto_retry: false,
        code_mode: { mode: "on", inline_budget: 4321 },
      });
      expect(session.getQueueModes()).toEqual({ steering: "one-at-a-time", followUp: "all" });
      expect(session.runtime.teamManager.coordinatorMode).toBe(true);
      expect(session.runtime.teamManager.coordinatorActive).toBe(false);
      expect(session.runtime.memoryEnabled).toBe(false);
      expect(session.runtime.checker.sandboxEnabled).toBe(false);
      expect(session.runtime.registry.canInvoke("Bash", "direct")).toBe(shellEnabled);
      await state.runtime.applyModel("other");
      expect(session.runtime.preferences.auto_compaction).toBe(false);
      expect(session.runtime.teamManager.coordinatorMode).toBe(true);
    },
  );
  it.each([true, false])(
    "does not forward global permissions, secrets or integrations (enabled %s)",
    async (enabled) => {
      const state = await fixture();
      const options = await workspaceSessionConfig(
        {
          ...state.workspace,
          memoryEnabled: enabled,
          hooksEnabled: enabled,
          sandboxEnabled: enabled,
          sandboxAutoAllow: true,
        },
        state.stores,
      );
      expect(options.config).toMatchObject({
        hooks: [],
        mcp_servers: [],
        enable_memory: enabled,
        sandbox: { enabled, auto_allow: enabled, enable_network: false },
      });
      expect(options.config).not.toHaveProperty("permission_mode");
      expect(options.config).not.toHaveProperty("env");
      expect(options.config.shell_path).toBe("/bin/sh");
      expect(state.stores.mcp.listEnabled).toHaveBeenCalledWith(state.workspace.id);
      expect(state.stores.hooks.listEnabled).toHaveBeenCalledTimes(enabled ? 1 : 0);
      const catalog = createSkillRuntime(state.workDir);
      await state.runtime.submit(input("test skills"));
      const session = state.sdk();
      if (!session) throw new Error("Expected session");
      for (const name of ["fixture-enabled", "fixture-disabled"]) {
        const visible = name === "fixture-enabled";
        expect(catalog.reload().some((s) => s.name === name)).toBe(visible);
        expect(Boolean(session.runtime.skillCatalog?.get(name))).toBe(visible);
      }
    },
  );
  it("executes CodeMode writes through the real SDK runtime and persists the result", async () => {
    const state = await fixture([
      tool(
        "CodeMode",
        {
          code: 'const result = await tools.WriteFile({file_path: "generated.txt", content: "SDK code generation"}); return {failed: result.isError || false};',
        },
        "code-1",
      ),
    ]);
    await state.runtime.submit(input("Generate a file"));
    expect(await readFile(join(state.workDir, "generated.txt"), "utf8")).toBe(
      "SDK code generation",
    );
    const result = toolResults(state.messages).find((item) => item.toolId === "code-1");
    expect(result?.isError, String(result?.output)).toBe(false);
    expect(state.calls()).toBe(2);
    expect(
      state.saved
        .at(-1)
        ?.some((message) => message.toolUses?.some((use) => use.toolName === "CodeMode")),
    ).toBe(true);
    expect(state.statuses.at(-1)).toBe("IDLE");
    expect(state.runtime.isBusy).toBe(false);
  });

  it("applies a more restrictive mode while waiting for a model slot", async () => {
    const state = await fixture([tool("WriteFile", { file_path: "blocked.txt", content: "no" })]);
    const release = await state.turnGate.acquire();
    const run = state.runtime.submit(input("Edit file"));
    try {
      await vi.waitUntil(() => state.turnGate.pending === 1);
      await state.runtime.updateSettings({ permissionMode: "DONT_ASK" });
    } finally {
      release();
    }
    await run;
    expect(state.calls()).toBe(2);
    await expect(readFile(join(state.workDir, "blocked.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("applies mode changes to the next tool in a running loop without answering pending requests", async () => {
    const state = await fixture([tool("WriteFile", { file_path: "first.txt", content: "first" })]);
    await state.runtime.updateSettings({ permissionMode: "DEFAULT" });
    state.queueResponse([
      tool("WriteFile", { file_path: "second.txt", content: "second" }, "second"),
    ]);
    const run = state.runtime.submit(input("Edit files"));
    await vi.waitUntil(() => state.messages.some((m) => m.type === "permission_request"));
    const request = state.messages.find((m) => m.type === "permission_request");
    if (!request) throw new Error("Expected permission request");
    await state.runtime.updateSettings({ permissionMode: "BYPASS_PERMISSIONS" });
    expect(state.messages).toContainEqual({ type: "permission_mode", mode: "BYPASS_PERMISSIONS" });
    expect(await state.runtime.resolvePermission(request.interactionId, "deny")).toBe(true);
    await run;
    expect(state.messages.filter((m) => m.type === "permission_request")).toHaveLength(1);
    await expect(readFile(join(state.workDir, "first.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(join(state.workDir, "second.txt"), "utf8")).toBe("second");
  });

  it("enforces no-prompt mode and rejects a late abort", async () => {
    const state = await fixture([tool("WriteFile", { file_path: "approval.txt", content: "ok" })]);
    await state.runtime.updateSettings({ permissionMode: "DONT_ASK" });
    const run = state.runtime.submit(input("Edit file"));
    state.runtime.abort(randomUUID());
    await run;
    expect(state.sdk()?.runtime.checker.mode).toBe("default");
    expect(state.messages.some((m) => m.type === "permission_request")).toBe(false);
    await expect(readFile(join(state.workDir, "approval.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("uses SDK authorization for manual commands and saves only included history", async () => {
    const state = await fixture();
    await state.runtime.submit(input("!printf blocked"));
    expect(state.messages).toContainEqual(
      expect.objectContaining({ type: "command_result", supported: false }),
    );
    await state.runtime.updateSettings({ shellEnabled: true });
    expect(state.sdk()?.runtime.registry.canInvoke("Bash", "direct")).toBe(true);
    await state.runtime.submit(input("!!printf omitted"));
    expect(state.saved.at(-1)).toEqual([]);
    await state.runtime.submit(input("!printf saved"));
    expect(state.saved.at(-1)?.some((m) => m.userBash?.command === "printf saved")).toBe(true);
  });
  it("saves real compact and review results without relying on a later prompt", async () => {
    const state = await fixture(
      [],
      Array.from({ length: 8 }, (_, i) => ({
        role: i % 2 ? "assistant" : "user",
        content: "Earlier " + i,
      })),
    );
    await state.runtime.handleCommand("/compact", "compact");
    expect(state.saved.at(-1)?.[0]?.content).toContain("<summary>");
    await state.runtime.handleCommand("/review", "review");
    expect(
      state.messages.find((m) => m.type === "command_result" && m.command === "review"),
    ).toMatchObject({ supported: true });
    expect(state.saved.at(-1)?.at(-1)?.role).toBe("assistant");
  });
  it("releases a failed approval and ignores stale IDs", async () => {
    const state = await fixture();
    await state.runtime.handleCommand("/plan", "plan");
    const path = state.sdk()?.runtime.checker.planFilePath;
    if (!path) throw new Error("missing plan");
    await writeFile(path, "Plan");
    cleanup.push(() => rm(path, { force: true }));
    state.queueResponse([tool("ExitPlanMode", {}, "exit")]);
    // The fixture's first response is reserved for the first model request.
    await state.runtime.submit(input("Write a plan"));
    const pending = state.runtime.submit(input("Finish"));
    await vi.waitUntil(() => state.messages.some((m) => m.type === "plan_approval_request"));
    await expect(state.runtime.updateSettings({ permissionMode: "DEFAULT" })).rejects.toThrow(
      "pending plan",
    );
    await state.runtime.handlePlanApprovalResponse("manual", undefined, randomUUID());
    const id = state.messages.find((m) => m.type === "plan_approval_request")?.approvalId;
    vi.mocked(state.stores.workspaces.updateSettings).mockRejectedValueOnce(
      new Error("DB unavailable"),
    );
    await expect(state.runtime.handlePlanApprovalResponse("manual", undefined, id)).rejects.toThrow(
      "DB unavailable",
    );
    await pending;
    expect(state.runtime.isBusy).toBe(false);
  });
  it("does not store failed text as a successful reply", async () => {
    const state = await fixture();
    await state.runtime.submit(input("init"));
    const session = state.sdk();
    if (!session) throw new Error("Missing SDK");
    vi.spyOn(session.runtime.client, "stream").mockImplementation(async function* () {
      yield { type: "text_delta", text: "incomplete" } as const;
      throw new Error("provider failed");
    });
    await state.runtime.submit(input("Continue"));
    const saved = vi.mocked(state.stores.sessions.saveContext).mock.calls.at(-1)?.[1];
    expect(saved?.reply).toBeUndefined();
    expect(saved?.runtimeMetadata).toMatchObject({ lastOutcome: "error" });
  });
  it("runs CodeMode through the same file policy", async () => {
    const state = await fixture([
      tool("CodeMode", {
        code: 'return await tools.WriteFile({file_path:"a.txt",content:"hello"})',
      }),
    ]);
    await state.runtime.submit(input("Write"));
    expect(await readFile(join(state.workDir, "a.txt"), "utf8")).toBe("hello");
    expect(state.sdk()?.runtime.registry.canInvoke("Bash", "code-mode")).toBe(false);
  });
  it("stops an active provider stream and does not save a partial reply", async () => {
    const state = await fixture();
    await state.runtime.submit(input("Initialize"));
    const sdk = state.sdk();
    if (!sdk) throw new Error("Missing SDK");
    let active: AbortSignal | undefined;
    vi.spyOn(sdk.runtime.client, "stream").mockImplementationOnce(
      async function* (_conv, _tools, signal) {
        active = signal;
        yield { type: "text_delta", text: "partial" } as const;
        if (signal && !signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        signal?.throwIfAborted();
      },
    );
    const running = state.runtime.submit(input("Stream"));
    await vi.waitUntil(() => active !== undefined);
    state.runtime.abort();
    await running;
    expect(active?.aborted).toBe(true);
    expect(state.runtime.isBusy).toBe(false);
    expect(state.statuses.at(-1)).toBe("IDLE");
    expect(
      vi.mocked(state.stores.sessions.saveContext).mock.calls.at(-1)?.[1].reply,
    ).toBeUndefined();
  });
  it("returns clients to idle when stopped before admission", async () => {
    const state = await fixture();
    const release = await state.turnGate.acquire();
    try {
      const running = state.runtime.submit(input("Queued"));
      await vi.waitUntil(() => state.turnGate.pending === 1);
      state.runtime.abort();
      await running;
      expect(state.calls()).toBe(0);
      expect(state.messages.at(-1)).toMatchObject({ type: "runtime_status", status: "idle" });
      expect(state.turnGate.pending).toBe(0);
    } finally {
      release();
    }
  });
  it("stops a running loop at an outstanding permission and drops queued commands", async () => {
    const state = await fixture([tool("WriteFile", { file_path: "blocked.txt", content: "no" })]);
    await state.runtime.updateSettings({ permissionMode: "DEFAULT" });
    const running = state.runtime.submit(input("Edit"));
    await vi.waitUntil(() => state.messages.some((m) => m.type === "permission_request"));
    await state.runtime.submit(input("/plan"));
    state.runtime.abort();
    await running;
    expect(state.calls()).toBe(1);
    expect(state.statuses.at(-1)).toBe("IDLE");
    expect(state.runtime.isBusy).toBe(false);
    expect(state.workspace.permissionMode).toBe("DEFAULT");
    expect(state.messages).toContainEqual(
      expect.objectContaining({ type: "runtime_status", status: "idle" }),
    );
    await expect(readFile(join(state.workDir, "blocked.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await state.runtime.submit(input("New request"));
    expect(state.calls()).toBe(2);
  });
  it("handles immediate cancellation before initialization", async () => {
    const state = await fixture();
    const job = input("Will cancel");
    const running = state.runtime.submit(job);
    state.runtime.abort(job.turnId);
    await running;
    expect(state.calls()).toBe(0);
    expect(state.stores.transcript.appendNext).not.toHaveBeenCalled();
  });
  it("keeps the checker and Bash on the same sandbox during settings changes", async () => {
    const state = await fixture();
    await state.runtime.submit(input("Initialize"));
    const h = state.sdk()?.runtime;
    const bash = h?.registry.getInstanceOf("Bash", BashTool);
    if (!h || !bash) throw new Error("Missing Bash");
    const sandbox = { available: vi.fn(async () => false), dispose: vi.fn() };
    Object.assign(state.runtime, { sandbox: Promise.resolve(sandbox) });
    await expect(
      state.runtime.updateSettings({ sandboxEnabled: true, sandboxAutoAllow: true }),
    ).rejects.toThrow("Sandbox unavailable");
    expect(h.checker.sandboxAutoAllow).toBe(false);
    sandbox.available.mockResolvedValue(true);
    await state.runtime.updateSettings({ sandboxEnabled: true, sandboxAutoAllow: true });
    expect(bash.sandboxRequired).toBe(true);
    expect(bash.sandbox).toBe(sandbox);
    expect(h.checker.sandboxAutoAllow).toBe(true);
    await state.runtime.handleSandboxCommand("off", "request");
    expect(bash.sandboxRequired).toBe(false);
    expect(h.checker.sandboxAutoAllow).toBe(false);
  });
  it("guards workspace tools and mention expansion", async () => {
    const state = await fixture([tool("WriteFile", { file_path: "example.txt", content: "ok" })]);
    await state.runtime.submit(input("Edit"));
    expect(await readFile(join(state.workDir, "example.txt"), "utf8")).toBe("ok");
    expect(state.sdk()?.runtime.registry.canInvoke("Bash", "direct")).toBe(false);
    const before = state.calls();
    await state.runtime.submit(input("Check @../outside.txt"));
    expect(state.calls()).toBe(before);
    expect(state.messages).toContainEqual(expect.objectContaining({ code: "turn_failed" }));
  });
  it("does not write a user message when the claim fails", async () => {
    const state = await fixture();
    vi.mocked(state.stores.sessions.claimTurn).mockResolvedValue(false);
    await state.runtime.submit(input("Busy"));
    expect(state.stores.transcript.appendNext).not.toHaveBeenCalled();
    expect(state.calls()).toBe(0);
  });
  it("retains the literal user message and opaque thinking data", async () => {
    const history: Message[] = [
      {
        role: "user",
        content: "<system-reminder>literal</system-reminder>",
        userInput: { id: randomUUID(), timestamp: 1 },
      },
      {
        role: "assistant",
        content: "hello",
        thinkingBlocks: [{ type: "redacted_thinking", data: "opaque" }],
      },
    ];
    const state = await fixture([], history);
    await state.runtime.submit(input("Next"));
    expect(state.saved.at(-1)?.slice(0, 2)).toEqual(history);
  });
  it("restores a checkpoint after restart and retains earlier points", async () => {
    const state = await fixture();
    const first = { role: "user", content: "first" };
    const point = {
      messages: [first],
      turnId: "t1",
      sequence: "1",
      sha: "sha-1",
      activeSkills: [],
      state: {},
    };
    const second = {
      ...point,
      turnId: "t2",
      sequence: "2",
      sha: "sha-2",
      messages: [first, { role: "user", content: "second" }],
    };
    const original = await state.stores.sessions.findById("session");
    if (!original) throw new Error("Missing session");
    vi.mocked(state.stores.sessions.findById).mockResolvedValue({
      ...original,
      context: { messages: second.messages },
      runtimeMetadata: { rewindPoints: [point, second] },
    });
    await state.runtime.handleRewindAction("sha-1", "conversation_only", "request");
    expect(state.sdk()?.getMessages()).toEqual([first]);
    expect(state.stores.sessions.rewind).toHaveBeenCalledWith(
      expect.any(String),
      1n,
      expect.objectContaining({
        runtimeMetadata: expect.objectContaining({ rewindPoints: [point] }),
      }),
    );
  });
  it("reports failed snapshot commits", async () => {
    const state = await fixture();
    vi.mocked(state.stores.sessions.saveContext).mockRejectedValueOnce(new Error("storage failed"));
    await state.runtime.submit(input("hello"));
    expect(state.messages).toContainEqual(
      expect.objectContaining({ type: "error", message: "storage failed" }),
    );
  });
  it("clears and replaces SDK state while preserving model, tools and subsequent runs", async () => {
    const state = await fixture();
    await state.runtime.submit(input("First"));
    const previous = state.sdk()?.runtime;
    await state.runtime.handleCommand("/clear", "clear-1");
    expect(state.sdk()?.runtime).not.toBe(previous);
    expect(state.sdk()?.getMessages()).toEqual([]);
    expect(state.sdk()?.runtime.registry.get("CodeMode")).toBeDefined();
    await state.runtime.submit(input("Second"));
    expect(state.calls()).toBe(2);
    expect(state.conversations.at(-1)?.some((message) => message.content === "First")).toBe(false);
    expect(state.statuses.at(-1)).toBe("IDLE");
  });

  it("replaces the model and activity runtime without losing conversation state", async () => {
    const state = await fixture();
    await state.runtime.submit(input("Remember this message"));
    const previous = state.sdk()?.runtime;
    previous?.goalManager?.set("Retain this goal");
    previous?.goalManager?.transition("paused");
    await state.runtime.applyModel("next-model");
    expect(state.sdk()?.runtime).not.toBe(previous);
    expect(state.sdk()?.runtime.provider.model).toBe("next-model");
    expect(state.sdk()?.runtime.goalManager?.get()).toMatchObject({
      objective: "Retain this goal",
      status: "paused",
    });
    expect(state.sdk()?.runtime.registry.getInstanceOf("Bash", BashTool)?.sandboxRequired).toBe(
      false,
    );
    await state.runtime.submit(input("Continue with the new model"));
    expect(
      state.conversations.at(-1)?.some((message) => message.content === "Remember this message"),
    ).toBe(true);
    expect(state.sdk()?.runtime.checker.mode).toBe("bypassPermissions");
    expect(state.statuses.at(-1)).toBe("IDLE");
  });

  it("validates uploaded image bytes and uses the detected extension", async () => {
    const { runtime } = await fixture();
    const reply = vi.fn<(message: AgentServerMessage) => void>();
    const image = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
    await runtime.handleImageUpload(
      { clientId: "image", name: "photo.png", dataBase64: image.toString("base64") },
      reply,
    );
    const saved = reply.mock.calls[0]?.[0];
    expect(saved?.type).toBe("image_saved");
    if (saved?.type !== "image_saved") throw new Error("Image upload failed");
    expect(saved.path).toMatch(/\.gif$/u);
    expect(await readFile(saved.path)).toEqual(image);

    await runtime.handleImageUpload(
      {
        clientId: "invalid",
        name: "photo.png",
        dataBase64: Buffer.from("text").toString("base64"),
      },
      reply,
    );
    expect(reply.mock.calls[1]?.[0]).toMatchObject({ clientId: "invalid", type: "image_error" });
  });

  it("returns file completions for concurrent requests against the workspace", async () => {
    const { runtime, workDir } = await fixture();
    const reply = vi.fn<(message: AgentServerMessage) => void>();
    await mkdir(join(workDir, "src"), { recursive: true });
    await writeFile(join(workDir, "src", "main.ts"), "");
    await writeFile(join(workDir, "README.md"), "");
    await writeFile(join(workDir, ".hidden"), "");

    await Promise.all([
      runtime.sendFileCompletions(reply, "source", "main"),
      runtime.sendFileCompletions(reply, "readme", "read"),
    ]);
    await runtime.sendFileCompletions(reply, "all", "");

    expect(reply.mock.calls.map(([message]) => message)).toEqual([
      { type: "file_complete_response", requestId: "source", matches: ["src/main.ts"] },
      { type: "file_complete_response", requestId: "readme", matches: ["README.md"] },
      { type: "file_complete_response", requestId: "all", matches: ["README.md", "src/main.ts"] },
    ]);
  });

  it("reloads MCP with SDK ownership and retains new servers after model replacement", async () => {
    const state = await fixture();
    await state.runtime.submit(input("Initialize"));
    const script = `let buffer = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", data => {
      buffer += data; let newline;
      while ((newline = buffer.indexOf("\\n")) >= 0) {
        const message = JSON.parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
        if (message.id === undefined) continue;
        let result = {};
        if (message.method === "initialize") result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } };
        if (message.method === "tools/list") result = { tools: [{ name: "echo", description: "Echo test", inputSchema: { type: "object", properties: {} } }] };
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
      }
    });`;
    const date = new Date();
    const echo: AgentMcpServerModel = {
      id: randomUUID(),
      workspaceId: 3n,
      name: "echo",
      transport: "STDIO",
      command: process.execPath,
      args: ["-e", script],
      url: null,
      encryptedHeaders: null,
      encryptedEnv: null,
      enabled: true,
      status: "DISCONNECTED",
      createTime: date,
      updateTime: date,
      statusMessage: null,
      lastCheckedTime: null,
    };
    const legacy: AgentMcpServerModel = {
      ...echo,
      id: randomUUID(),
      name: "legacy",
      transport: "SSE",
      command: null,
      args: null,
      url: "https://mcp.example.com/sse",
    };
    vi.mocked(state.stores.mcp.listEnabled).mockResolvedValue([echo, legacy]);
    const manager = state.sdk()?.runtime.mcpManager;
    expect(await state.runtime.reloadMcpServers()).toMatchObject({
      connected: 1,
      tools: 1,
      errors: [expect.stringContaining("legacy: The current Yukino SDK no longer supports")],
    });
    vi.mocked(state.stores.mcp.listEnabled).mockResolvedValue([echo]);
    expect(await state.runtime.reloadMcpServers()).toMatchObject({
      connected: 1,
      tools: 1,
      errors: [],
    });
    expect(state.sdk()?.runtime.mcpManager).toBe(manager);
    await state.runtime.applyModel("next-model");
    expect(state.sdk()?.runtime.mcpManager?.connectedServers()).toContain("echo");
    expect(state.sdk()?.runtime.registry.canInvoke("mcp__echo__echo", "code-mode")).toBe(true);
    vi.mocked(state.stores.mcp.listEnabled).mockResolvedValue([]);
    expect(await state.runtime.reloadMcpServers()).toMatchObject({
      connected: 0,
      tools: 0,
      errors: [],
    });
    expect(state.sdk()?.runtime.mcpManager).not.toBeNull();
  });

  it("restores SDK context without replaying completed CodeMode writes", async () => {
    const first = await fixture([
      tool("CodeMode", {
        code: 'return await tools.WriteFile({file_path: "once.txt", content: "once"});',
      }),
    ]);
    await first.runtime.submit(input("Write once"));
    const context = first.saved.at(-1);
    if (!context) throw new Error("Missing saved conversation");
    const restored = await fixture([], context);
    await restored.runtime.submit(input("Continue the conversation"));
    expect(restored.calls()).toBe(1);
    expect(
      restored.conversations[0]?.some((message) =>
        message.toolUses?.some((use) => use.toolName === "CodeMode"),
      ),
    ).toBe(true);
    expect(toolResults(restored.messages)).toEqual([]);
  });

  it("cancels pending questions and releases the SDK run on shutdown", async () => {
    const state = await fixture([
      tool("AskUserQuestion", {
        questions: [
          { question: "Choose?", options: [{ label: "A" }, { label: "B" }], multiSelect: false },
        ],
      }),
    ]);
    const running = state.runtime.submit(input("Ask a question"));
    await vi.waitUntil(() => state.messages.some((message) => message.type === "question_request"));
    const request = state.messages.find((message) => message.type === "question_request");
    expect(agentServerMessageSchema.parse(request)).toMatchObject({
      questions: [
        { question: "Choose?", options: [{ label: "A" }, { label: "B" }], multiSelect: false },
      ],
    });
    await state.runtime.dispose();
    await running;
    expect(state.runtime.isBusy).toBe(false);
    expect(state.sdk()?.isDisposed).toBe(true);
  });

  it.each(["yolo", "manual"] as const)(
    "waits for SDK plan approval and preserves %s permissions",
    async (choice) => {
      const state = await fixture();
      await state.runtime.submit(input("Initialize"));
      const session = state.sdk();
      if (!session) throw new Error("Missing SDK session");
      // Start in bypass mode to ensure manual approval really tightens permissions.
      await state.runtime.handleCommand("/plan", "plan");
      const plan = session.runtime.checker.planFilePath;
      if (!plan) throw new Error("Missing plan path");
      await writeFile(plan, "Implement the requested feature");
      cleanup.push(() => rm(plan, { force: true }));
      state.queueResponse([tool("ExitPlanMode", {}, "exit-plan")]);
      const running = state.runtime.submit(input("Finish planning"));
      await vi.waitUntil(() =>
        state.messages.some((message) => message.type === "plan_approval_request"),
      );
      expect(state.runtime.isBusy).toBe(true);
      await state.runtime.handlePlanApprovalResponse(
        choice,
        undefined,
        state.messages.find((message) => message.type === "plan_approval_request")?.approvalId,
      );
      await running;
      expect(session.runtime.checker.mode).toBe(
        choice === "yolo" ? "bypassPermissions" : "default",
      );
      expect(toolResults(state.messages).find((item) => item.toolId === "exit-plan")?.isError).toBe(
        false,
      );
    },
  );
});
