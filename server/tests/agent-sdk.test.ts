import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BashTool, type LLMClient, type Message, type StreamEvent } from "@yukino.js/yukino";
import { type AgentSession, createAgentSession } from "@yukino.js/yukino/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentRuntime } from "../src/agent-runtime/agent-runtime.js";
import { createGitRuntime } from "../src/agent-runtime/git-runtime.js";
import {
  type AgentServerMessage,
  agentServerMessageSchema,
} from "../src/agent-runtime/protocol.js";
import type { AgentStores } from "../src/agent-runtime/stores.js";
import type { AgentMcpServerModel } from "../src/generated/prisma/models/AgentMcpServer.js";
import type { AgentWorkspaceModel } from "../src/generated/prisma/models/AgentWorkspace.js";
import { createMetricsService } from "../src/observability/index.js";

const end: StreamEvent = {
  type: "stream_end",
  stopReason: "end_turn",
  usage: { inputTokens: 2, outputTokens: 3, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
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
    hooksEnabled: false,
    memoryEnabled: false,
    sandboxEnabled: false,
    sandboxAutoAllow: false,
    permissionMode: "BYPASS_PERMISSIONS",
    modelOverride: null,
    thinkingLevel: null,
  };
  const dbSession = {
    id: randomUUID(),
    lastEventSequence: 0n,
    context: { messages: restored },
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
      updateStatus: vi.fn(async (_id: string, status: string) => {
        statuses.push(status);
      }),
      saveContext: vi.fn(async (_id: string, state: { context: { messages: Message[] } }) =>
        saved.push(state.context.messages),
      ),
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
  const runtime = new AgentRuntime({
    workspace,
    appId: 2n,
    workDir,
    stores,
    git,
    metrics: createMetricsService(),
    createSession: async (config) => {
      const created = await createAgentSession({ ...config, client });
      sdk = created.session;
      const setModel = sdk.setModel.bind(sdk);
      vi.spyOn(sdk, "setModel").mockImplementation((model) => setModel(model, client));
      return created;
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
    runtime,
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
    state.runtime.applySoftSettings({ sandboxEnabled: true });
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
      true,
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
      state.runtime.applySoftSettings({ permissionMode: "DEFAULT" });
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
      await state.runtime.handlePlanApprovalResponse(choice);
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
