import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AgentSession,
  createAgentSession,
  type PlanApproval,
  type SessionEventPayloads,
} from "@yukino.js/yukino";
import type { AgentEvent } from "@yukino.js/yukino/agent";
import {
  configureBashSandbox,
  countMcpTools,
  wireSkillsToRegistry,
} from "@yukino.js/yukino/bootstrap";
import type { CommandContext } from "@yukino.js/yukino/commands";
import { currentContextTokens } from "@yukino.js/yukino/compact";
import {
  DEFAULT_THINKING_LEVEL,
  getSupportedThinkingLevels,
  isValidThinkingLevel,
  resolveAPIKey,
} from "@yukino.js/yukino/config";
import {
  expandAtRefsWithImages,
  type Message,
  type ThinkingBlock,
  type ToolResultBlock,
  type ToolUseBlock,
} from "@yukino.js/yukino/conversation";
import { GoalSchema, handleGoalCommand } from "@yukino.js/yukino/goal";
import { sniffMediaType } from "@yukino.js/yukino/images";
import { discoverModels } from "@yukino.js/yukino/llm";
import {
  decideAndApply,
  type MCPServerConfig,
  retractMcpInstructions,
} from "@yukino.js/yukino/mcp";
import { type Decision, PermissionChecker } from "@yukino.js/yukino/permissions";
import { getOrCreatePlanPath, type PlanOwner, planExists } from "@yukino.js/yukino/plan-file";
import { buildPlanModeExitReminder, buildPlanModeReentryReminder } from "@yukino.js/yukino/prompt";
import { createSandbox, type Sandbox } from "@yukino.js/yukino/sandbox";
import { runFork, runInline, type Skill, type SkillForkHost } from "@yukino.js/yukino/skills";
import {
  REVIEW_AGENT_NAME,
  type SubagentProgressEvent,
  spawnSubagent,
} from "@yukino.js/yukino/subagent";
import {
  type Asker,
  BashTool,
  backgroundAllForegroundTasks,
  hasAnyForegroundTasks,
  type Question,
  type ToolResult,
} from "@yukino.js/yukino/tools";
import { parseUserBashCommand } from "@yukino.js/yukino/user-bash";
import {
  asErrorString,
  contentToText,
  filterFileMatches,
  scanCwdFiles,
} from "@yukino.js/yukino/utils";
import { getWorkflowService } from "@yukino.js/yukino/workflow";
import { ErrorCode, HttpError } from "../common/index.js";
import { env } from "../config/index.js";
import type { AgentPermissionMode, AgentSessionStatus } from "../generated/prisma/enums.js";
import type { AgentTranscriptEventModel } from "../generated/prisma/models/AgentTranscriptEvent.js";
import type { AgentWorkspaceModel } from "../generated/prisma/models/AgentWorkspace.js";
import type { MetricsService } from "../observability/index.js";
import {
  buildCommandCandidates,
  type CommandCandidate,
  isExecutableCommand,
  parseCommand,
  SERVER_SUPPORTED_COMMANDS,
} from "./command-dispatcher.js";
import { createEventAdapter } from "./event-adapter.js";
import type { GitRuntime } from "./git-runtime.js";

import {
  createInteractionBroker,
  type InteractionBroker,
  toPermissionPayload,
} from "./interaction-broker.js";
import { toYukinoMcpConfig, UNSUPPORTED_MCP_SSE } from "./mcp-config.js";
import { createMemoryRuntime } from "./memory-runtime.js";
import type { AgentServerMessage, AgentTranscriptEventMessage } from "./protocol.js";
import { buildProviderConfig } from "./provider.js";
import { runSessionTurn } from "./sdk-session.js";
import { workspaceSessionConfig } from "./session-config.js";
import type { AgentStores, WorkspaceSettingsPatch } from "./stores.js";
import { TurnGate } from "./turn-gate.js";
import type { AgentConnection, PermissionDecision, QuestionAnswers } from "./types.js";
import { AsyncLock } from "./workspace-lock.js";
import {
  restrictTools,
  toYukinoMode,
  validateMentions,
  workspaceCapabilities,
} from "./workspace-policy.js";

type RuntimeHandle = AgentSession["runtime"];
type SubagentEvent = SessionEventPayloads["subagent"];

const REPLAY_LIMIT = 200;
const BACKLOG_BATCH_SIZE = 1_000;
/** Remote parity: pending plan approvals expire so a closed tab cannot pin the workspace. */
const PLAN_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;
/** Remote parity: uploaded images follow the terminal clipboard-image limit. */
const MAX_UPLOAD_IMAGE_BYTES = 32 * 1024 * 1024;
/** @-mention file cache lifetime (matches the terminal input cache). */
const FILE_CACHE_TTL_MS = 30_000;

import { sitePrompt } from "../site-prompt.js";

/** Prompt history entries sent on connect (Remote sends the last 200). */
const HISTORY_LIMIT = 200;
/** Rewind checkpoints kept per session. */
const MAX_REWIND_POINTS = 50;

/** Per-turn conversation checkpoint backing conversation rewind. */
type RewindPoint = Readonly<{
  sha: string;
  turnId: string;
  messages: Message[];
  activeSkills: string[];
  state: Record<string, unknown>;
  sequence: bigint;
}>;

/** JSON-safe checkpoint form: bigint sequences persist as strings. */
type SerializedRewindPoint = Readonly<{
  sha: string;
  turnId: string;
  messages: Message[];
  activeSkills: string[];
  state: Record<string, unknown>;
  sequence: string;
}>;

/**
 * Serializes checkpoints for `runtimeMetadata`. The session JSON column cannot
 * hold bigints, and `loadRewindPoints` reads `sequence` back as a string, so
 * every writer must go through this to keep the round-trip lossless.
 */
const serializeRewindPoints = (
  points: ReadonlyArray<RewindPoint>,
): ReadonlyArray<SerializedRewindPoint> =>
  points.map((point) => ({
    messages: point.messages,
    activeSkills: point.activeSkills,
    state: point.state,
    sequence: point.sequence.toString(),
    sha: point.sha,
    turnId: point.turnId,
  }));

type ReplyFn = (message: AgentServerMessage) => void;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isMessageContent = (value: unknown): value is Message["content"] =>
  typeof value === "string" || (Array.isArray(value) && value.every((item) => isRecord(item)));

const isThinkingBlock = (value: unknown): value is ThinkingBlock =>
  isRecord(value) &&
  (value.type === "redacted_thinking"
    ? typeof value.data === "string"
    : (value.type === "thinking" || value.type === undefined) &&
      typeof value.thinking === "string" &&
      typeof value.signature === "string");

const isToolUseBlock = (value: unknown): value is ToolUseBlock =>
  isRecord(value) &&
  typeof value.toolUseId === "string" &&
  typeof value.toolName === "string" &&
  isRecord(value.arguments);

const isToolResultBlock = (value: unknown): value is ToolResultBlock =>
  isRecord(value) &&
  typeof value.toolUseId === "string" &&
  isMessageContent(value.content) &&
  typeof value.isError === "boolean";

const isMessage = (value: unknown): value is Message => {
  if (
    !isRecord(value) ||
    (value.role !== "user" && value.role !== "assistant" && value.role !== "system") ||
    !isMessageContent(value.content) ||
    (value.role !== "user" && typeof value.content !== "string")
  ) {
    return false;
  }
  if (
    value.thinkingBlocks !== undefined &&
    (!Array.isArray(value.thinkingBlocks) || !value.thinkingBlocks.every(isThinkingBlock))
  ) {
    return false;
  }
  if (
    value.toolUses !== undefined &&
    (!Array.isArray(value.toolUses) || !value.toolUses.every(isToolUseBlock))
  ) {
    return false;
  }
  return (
    value.toolResults === undefined ||
    (Array.isArray(value.toolResults) && value.toolResults.every(isToolResultBlock))
  );
};

export const parseSavedConversationMessages = (context: unknown): Message[] | null => {
  if (!isRecord(context) || !Array.isArray(context.messages)) return null;
  return context.messages.every(isMessage) ? context.messages : null;
};

const parseSavedActiveSkills = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];

/**
 * Local-git adaptation of the library's /review prompt: the upstream
 * buildReviewPrompt targets GitHub PRs through `gh`, while
 * codegen workspaces are local repositories, so the scope defaults to the
 * uncommitted working tree and free-form args select refs or focus.
 */
const buildReviewPrompt = (args: string): string => {
  const scope =
    args.trim().length > 0
      ? args.trim()
      : "the uncommitted working tree changes (collect them with `git status --porcelain` and `git diff HEAD`)";
  return [
    `You are an expert code reviewer. Review ${scope} in this repository.`,
    "",
    "1. Collect the changes with git (e.g. `git diff <from>..<to>`, `git show <commit>`, or `git diff HEAD` for the working tree).",
    "2. Read the surrounding code and project instructions to understand the changes in context.",
    "3. Provide a concise but thorough review covering what the changes do, code correctness, project conventions, performance, test coverage, and security. Report specific issues with file paths and line numbers, explain their impact, and suggest improvements. State any limitations or checks you could not complete.",
    "",
    "Use clear sections and bullet points. Review only: do not modify files or run destructive commands. Return your findings directly as Markdown.",
  ].join("\n");
};

export type RunTurnInput = Readonly<{
  requestId: string;
  turnId: string;
  input: string;
  /**
   * Transcript text when it differs from the model input (Remote
   * userContent parity): slash commands persist the display form (e.g.
   * "/ultracode <args>") while the conversation receives the expanded prompt.
   */
  displayText?: string;
  selectedElement?: Record<string, unknown>;
  previewError?: string;
  /** Multi-user attribution: the session user that submitted this turn. */
  actorUserId?: string;
  /** Set when the text was already persisted as a steered user_message. */
  persistedAsSteering?: boolean;
}>;

/** Live subagent/fork activity, mirrors SubagentEvent folding. */
type SubagentActivity = {
  toolCallId: string;
  role: string;
  background: boolean;
  turnCount: number;
  activeTools: Array<{ toolId: string; toolName: string }>;
  status: "running" | "completed" | "failed" | "stopped";
};

export type AgentRuntimeDeps = Readonly<{
  workspace: AgentWorkspaceModel;
  appId: bigint;
  workDir: string;
  stores: AgentStores;
  git: GitRuntime;
  metrics: MetricsService;
  /** Process-wide admission control shared by every runtime (multi-user cap). */
  turnGate?: TurnGate;
  /** Hard cap on simultaneous WS connections watching this workspace. */
  maxConnections?: number;
  /** A RUNNING session untouched for this long can be reclaimed by any node. */
  claimStaleMs?: number;
  createSession?: typeof createAgentSession;
}>;

const toEventMessage = (row: AgentTranscriptEventModel): AgentTranscriptEventMessage => ({
  createdAt: row.createTime.toISOString(),
  kind: row.kind,
  payload: row.payload,
  sequence: row.sequence.toString(),
  sessionId: row.sessionId,
  ...(row.turnId !== null && { turnId: row.turnId }),
});

export class AgentRuntime {
  readonly appId: bigint;
  readonly workspaceId: bigint;
  private readonly workDir: string;
  private readonly stores: AgentStores;
  private readonly git: GitRuntime;
  private readonly metrics: MetricsService;
  private readonly broker: InteractionBroker;
  private readonly lock = new AsyncLock();
  private readonly permissionLock = new AsyncLock();
  private readonly connections = new Set<AgentConnection>();
  private readonly turnGate: TurnGate;
  private readonly maxConnections: number;
  private readonly claimStaleMs: number;
  private readonly createSession: typeof createAgentSession;

  private workspace: AgentWorkspaceModel;
  private handlePromise: Promise<RuntimeHandle> | undefined;
  private sessionPromise: Promise<string> | undefined;
  private disposePromise: Promise<void> | undefined;
  private sessionId = "";
  private sequence = 0n;
  private currentAbort: AbortController | undefined;
  private currentTurnId: string | null = null;
  private lastActivityMs = Date.now();
  private activeTaskCount = 0;
  private disposing = false;
  private readonly lifetime = new AbortController();

  /** Agent instance driving the in-flight loop; steering target (Remote parity). */
  private sdkSession: AgentSession | null = null;
  private planDecision: ((decision: Awaited<ReturnType<PlanApproval>>) => void) | null = null;
  /** Set by abort() so steering leftovers are dropped, not replayed. */
  private runCanceled = false;
  /** Messages queued while a turn ran but steering was unavailable. */
  private followUps: RunTurnInput[] = [];
  /** Resolved handle mirror for synchronous access paths. */
  private resolvedHandle: RuntimeHandle | null = null;
  /** Cursor-based background memory extraction/consolidation (Remote parity). */
  /** Live subagent/fork activity keyed by toolCallId (Remote parity). */
  private readonly subagentStates = new Map<string, SubagentActivity>();
  private activityAttached = false;
  private unsubscribeTasks: (() => void) | null = null;
  private wakeupTimer: NodeJS.Timeout | null = null;
  private teammateTimer: NodeJS.Timeout | null = null;
  private teammateSignature = "";

  // Plan-mode state (RemoteServer parity).
  private planFilePath = "";

  private hasExitedPlanMode = false;
  private planApprovalPending = false;
  private planApprovalTimer: NodeJS.Timeout | null = null;
  private approval: { id: string; plan: string; answering: boolean } | null = null;
  private pendingPlanExecution: RunTurnInput | null = null;
  private actor: string | undefined;
  private acceptingSteer = false;
  private acceptingPermissionChanges = false;
  private steering = new Map<string, RunTurnInput>();
  private finishSteering() {
    this.acceptingSteer = false;
    for (const entry of this.sdkSession?.clearQueue("steer") ?? []) {
      const input = this.steering.get(entry.id);
      if (input && !this.runCanceled) this.followUps.push({ ...input, persistedAsSteering: true });
    }
    this.steering.clear();
  }
  private cancelEpoch = 0;
  private scheduledTurnId: string | undefined;

  private contextReminders: string[] = [];

  // Controllers for auxiliary flows that abort() must cancel.
  private modelListController: AbortController | null = null;
  private subagentCommandController: AbortController | null = null;
  private forkController: AbortController | null = null;
  private userBashController: AbortController | null = null;

  /** @-mention completion cache (Remote parity: 30s TTL). */
  private fileCache: { files: string[]; scannedAt: number } | undefined;
  private fileScan: Promise<string[]> | undefined;
  /** Last usage snapshot; feeds the ready payload between runs. */
  private lastUsage = { inputTokens: 0, outputTokens: 0 };
  /** Lazily created OS sandbox for /sandbox toggling (Remote parity). */
  private sandbox: Promise<Sandbox | null> | null = null;

  constructor(deps: AgentRuntimeDeps) {
    this.appId = deps.appId;
    this.workspaceId = deps.workspace.id;
    this.workspace = deps.workspace;
    this.workDir = deps.workDir;
    this.stores = deps.stores;
    this.git = deps.git;
    this.metrics = deps.metrics;
    this.broker = createInteractionBroker(deps.stores, undefined, (interactionId) => {
      // Remote request_expired parity: tell watchers the dialog is dead so the
      // UI does not keep a stale permission/question prompt open.
      this.broadcast({
        interactionId,
        outcome: "expired",
        sessionId: this.sessionId,
        type: "interaction_resolved",
      });
    });
    this.turnGate = deps.turnGate ?? new TurnGate(env.AGENT_MAX_CONCURRENT_TURNS);
    this.maxConnections = deps.maxConnections ?? env.AGENT_MAX_CONNECTIONS_PER_WORKSPACE;
    this.claimStaleMs = deps.claimStaleMs ?? env.AGENT_TURN_CLAIM_STALE_MS;
    this.createSession = deps.createSession ?? createAgentSession;
  }

  get lastActivity(): number {
    return this.lastActivityMs;
  }

  get isDisposed() {
    return this.disposing;
  }
  get connectionCount(): number {
    return this.connections.size;
  }

  get isBusy(): boolean {
    return this.activeTaskCount > 0 || this.currentTurnId !== null || this.broker.hasPending();
  }

  private readonly operation = new AsyncLocalStorage<{ active: boolean }>();
  private leaseTimer: NodeJS.Timeout | undefined;
  private acquiring: Promise<void> | undefined;
  private async ownWorkspace() {
    const lease = this.stores.lease;
    if (!lease) return;
    if (this.acquiring) return this.acquiring;
    const ttl = Math.max(30000, Math.min(90000, this.claimStaleMs));
    this.acquiring = lease
      .acquire(this.workspaceId, ttl)
      .then((workspace) => {
        this.workspace = workspace;
        this.leaseTimer = setInterval(
          () => {
            void lease.renew(this.workspaceId, ttl).catch(() => {
              void this.dispose();
            });
          },
          Math.floor(ttl / 3),
        );
        this.leaseTimer.unref();
      })
      .catch((error) => {
        this.acquiring = undefined;
        throw error;
      });
    return this.acquiring;
  }
  get hasBackgroundWork() {
    const h = this.resolvedHandle;
    return (
      !!h &&
      (h.backgroundTaskManager.hasRunning() ||
        h.teamManager.list().some((t) => t.listMembers().some((m) => m.active)))
    );
  }
  private markActivity(): void {
    this.lastActivityMs = Date.now();
  }

  private assertAcceptingTasks(): void {
    if (this.disposing) throw new Error("Agent runtime is disposing");
  }

  private runLockedTask<T>(task: () => Promise<T>): Promise<T> {
    this.assertAcceptingTasks();
    if (this.operation.getStore()?.active) return task();
    this.activeTaskCount += 1;
    const result = this.lock.run(async () => {
      this.assertAcceptingTasks();
      await this.ownWorkspace();
      this.assertAcceptingTasks();
      const scope = { active: true };
      try {
        return await this.operation.run(scope, task);
      } finally {
        scope.active = false;
      }
    });
    return result.finally(() => {
      this.activeTaskCount -= 1;
      if (!this.isBusy && this.followUps.length)
        setImmediate(() => {
          void this.drainFollowUps().catch(() => undefined);
        });
    });
  }

  private broadcast(message: AgentServerMessage): void {
    for (const connection of this.connections) {
      try {
        connection.send(message);
      } catch {}
    }
  }

  private ensureSession(): Promise<string> {
    this.assertAcceptingTasks();
    if (this.sessionId.length > 0) return Promise.resolve(this.sessionId);
    if (this.sessionPromise !== undefined) return this.sessionPromise;
    const sessionPromise = this.initializeSession();
    this.sessionPromise = sessionPromise;
    void sessionPromise.catch(() => {
      if (this.sessionPromise === sessionPromise) this.sessionPromise = undefined;
    });
    return sessionPromise;
  }

  private async initializeSession(): Promise<string> {
    if (this.stores.lease) await this.ownWorkspace();
    const currentId = this.workspace.currentSessionId;
    if (currentId !== null) {
      const existing = await this.stores.sessions.findById(currentId);
      if (existing !== null && existing.workspaceId === this.workspaceId) {
        if (
          existing.status !== "COMPLETED" &&
          existing.status !== "ABORTED" &&
          existing.status !== "FAILED"
        ) {
          if (
            (existing.status === "WAITING" ||
              (existing.status === "RUNNING" && this.stores.lease)) &&
            (this.stores.lease ||
              existing.lastActiveTime.getTime() < Date.now() - this.claimStaleMs)
          ) {
            await this.stores.interactions.cancelPending(existing.id);
            await this.stores.sessions.updateStatus(existing.id, "IDLE");
          }
          this.sessionId = existing.id;
          this.sequence = existing.lastEventSequence;
          return this.sessionId;
        }
      }
    }
    const session = await this.stores.sessions.createAndSetCurrent(this.workspaceId);
    this.workspace = { ...this.workspace, currentSessionId: session.id };
    this.sessionId = session.id;
    this.sequence = session.lastEventSequence;
    return this.sessionId;
  }

  private async ensureHandle(): Promise<RuntimeHandle> {
    this.assertAcceptingTasks();
    if (this.handlePromise !== undefined) return this.handlePromise;
    this.handlePromise = this.createHandle().catch((error: unknown) => {
      this.handlePromise = undefined;
      throw error;
    });
    return this.handlePromise;
  }

  private async createHandle(): Promise<RuntimeHandle> {
    await this.ownWorkspace();
    await mkdir(this.workDir, { recursive: true });
    const session = await this.createSession({
      ...(await workspaceSessionConfig(this.workspace, this.stores)),
      cwd: this.workDir,
      systemPrompt: sitePrompt(this.workDir),
      signal: this.lifetime.signal,
      askUser: this.askUser,
      onPermissionRequest: (...args) => {
        const checker = this.resolvedHandle?.checker;
        if (!checker) return Promise.resolve("deny");
        return this.buildPermissionCallback(checker, this.currentTurnId)(
          args[0],
          args[1],
          args[2],
          args[3],
          args[4],
        );
      },
      planApproval: ({ signal, plan }) => this.requestPlanApproval(plan, signal),
    });
    this.sdkSession = session;
    const handle = session.runtime;
    session.subscribe((event) => {
      if (event.type === "steering_delivered") this.steering.delete(event.payload.inputId);
      if (event.type === "loop_complete" && this.acceptingSteer) this.finishSteering();
      if (event.type === "subagent") this.handleSubagentEvent(event.payload);
      if (event.type === "tool_output") {
        this.broadcast({
          type: "tool_output",
          toolId: event.payload.toolId,
          output: event.payload.output,
        });
      }
    });
    try {
      await session.runHostOperation(async () => this.rehydrate(handle));
    } catch (error) {
      this.sdkSession = null;
      await session.dispose();
      throw error;
    }
    await this.adoptSessionRuntime();
    return handle;
  }

  private syncShellPolicy(handle: RuntimeHandle) {
    const policy = handle.registry.getPolicy();
    const denylist = new Set(policy.denylist);
    if (this.workspace.shellEnabled) denylist.delete("Bash");
    else denylist.add("Bash");
    handle.registry.setPolicy({ ...policy, denylist: [...denylist] });
  }

  private async adoptSessionRuntime(): Promise<void> {
    if (!this.sdkSession) return;
    if (this.sdkSession.isDisposed) {
      void this.dispose();
      throw new Error("Agent session unavailable");
    }
    const handle = this.sdkSession.runtime;
    restrictTools(handle.registry, handle.checker, handle.cwd);
    this.syncShellPolicy(handle);
    const previous = this.resolvedHandle;
    if (previous && previous.sessionId === handle.sessionId) {
      if (previous.goalManager) handle.goalManager = previous.goalManager;
      for (const name of previous.activeSkills.keys()) {
        const skill = handle.skillCatalog?.get(name);
        if (skill) handle.activeSkills.set(name, skill.body);
      }
    }
    this.resolvedHandle = handle;
    const settings = workspaceCapabilities(this.workspace);
    const bash = handle.registry.getInstanceOf("Bash", BashTool);
    if (bash && bash.sandboxRequired !== settings.sandboxEnabled) {
      await bash.sandbox?.dispose?.();
      bash.sandbox = null;
      await configureBashSandbox(handle.registry, handle.cwd, {
        enabled: settings.sandboxEnabled,
        auto_allow: settings.sandboxAutoAllow,
        enable_network: false,
      });
    }
    if (bash && settings.sandboxEnabled && (!bash.sandbox || !(await bash.sandbox.available()))) {
      bash.sandboxRequired = true;
      handle.checker.sandboxAutoAllow = false;
      if (bash.sandbox) {
        await bash.sandbox.dispose?.();
        bash.sandbox = null;
      }
    }
    this.sandbox = bash?.sandbox ? Promise.resolve(bash.sandbox) : null;
    this.handlePromise = Promise.resolve(handle);
    this.syncHandleChecker();
    this.unsubscribeTasks?.();
    if (this.wakeupTimer) clearInterval(this.wakeupTimer);
    if (this.teammateTimer) clearInterval(this.teammateTimer);
    this.activityAttached = false;
    this.attachActivityBridge(handle);
  }

  private async rehydrate(handle: RuntimeHandle): Promise<void> {
    const sessionId = await this.ensureSession();
    const session = await this.stores.sessions.findById(sessionId);
    const savedMessages = parseSavedConversationMessages(session?.context);

    handle.conv.reset();
    this.restoreState(handle, session?.runtimeMetadata);

    if (savedMessages !== null) {
      handle.conv.appendMessages(savedMessages);
    } else if (
      session?.context != null &&
      (!isRecord(session.context) || Object.keys(session.context).length > 0)
    ) {
      throw new Error("Invalid stored conversation. Original snapshot retained.");
    } else {
      const rows = await this.stores.transcript.listRecent(sessionId, REPLAY_LIMIT);
      for (const row of rows) {
        const payload = row.payload as { text?: unknown } | null;
        const text = payload !== null && typeof payload.text === "string" ? payload.text : "";
        if (text.length === 0) continue;
        if (row.kind === "user_message" && !parseUserBashCommand(text)?.excludeFromContext)
          handle.conv.addUserMessage(text);
        else if (row.kind === "assistant_message") handle.conv.addAssistantFull(text, [], []);
      }
    }

    if (handle.skillCatalog !== null) {
      for (const name of parseSavedActiveSkills(session?.activeSkills)) {
        const skill = handle.skillCatalog.get(name);
        if (skill !== undefined) handle.activeSkills.set(name, skill.body);
      }
    }
  }

  private readonly askUser: Asker = async (questions: Question[], signal?: AbortSignal) => {
    this.assertAcceptingTasks();
    const sessionId = this.sessionId;
    const prompts = questions.map(({ question, options, multiSelect, allowCustomAnswer }) => ({
      ...(allowCustomAnswer !== undefined && { allowCustomAnswer }),
      question,
      options,
      multiSelect,
    }));
    const { answers, interactionId } = await this.broker.requestQuestions({
      questions: prompts,
      sessionId,
      turnId: this.currentTurnId,
    });
    this.broadcast({
      interactionId,
      questions: prompts,
      sessionId,
      type: "question_request",
      ...(this.currentTurnId !== null && { turnId: this.currentTurnId }),
    });
    this.broadcast({ status: "waiting", type: "runtime_status", sessionId });
    const cancel = () => {
      void this.broker.cancelSession(sessionId).catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      return await answers;
    } finally {
      signal?.removeEventListener("abort", cancel);
      this.broadcast({ status: "running", type: "runtime_status", sessionId });
    }
  };

  /**
   * Keeps the handle-level checker in sync with the workspace settings. The
   * main loop builds its own per-turn checker, but library-internal paths
   * (skill forks, teammates, workflow runs) fall back to `handle.checker`,
   * which is created in the default mode (Remote applyPermissionMode parity).
   */
  private syncHandleChecker(): void {
    const handle = this.resolvedHandle;
    if (handle === null) return;
    const mode = toYukinoMode(this.workspace.permissionMode);
    if (mode === "plan") {
      if (handle.checker.mode !== "plan") handle.checker.enterPlanMode();
    } else if (handle.checker.mode === "plan") {
      handle.checker.exitPlanMode(mode);
    } else {
      handle.checker.mode = mode;
    }
    const settings = workspaceCapabilities(this.workspace);
    const bash = handle.registry.getInstanceOf("Bash", BashTool);
    handle.checker.sandboxEnabled = !!(
      settings.sandboxEnabled &&
      bash?.sandboxRequired &&
      bash.sandbox
    );
    handle.checker.sandboxAutoAllow = handle.checker.sandboxEnabled && settings.sandboxAutoAllow;
    handle.checker.planFilePath = this.planFilePath;
    handle.memoryEnabled = settings.memoryEnabled;
  }

  /**
   * Per-run permission checker: mode, sandbox flags, and the plan file are
   * applied fresh each turn, so soft-settings changes take effect without
   * recreating the handle. The plan file carries across turns so
   * ExitPlanMode writes and the approval dialog read the same path.
   */
  private createTurnChecker(): PermissionChecker {
    const checker = new PermissionChecker(
      this.workDir,
      toYukinoMode(this.workspace.permissionMode),
    );
    checker.sandboxEnabled = this.resolvedHandle?.checker.sandboxEnabled ?? false;
    checker.sandboxAutoAllow = this.resolvedHandle?.checker.sandboxAutoAllow ?? false;
    checker.planFilePath = this.planFilePath;
    return checker;
  }

  private buildPermissionCallback(checker: PermissionChecker, turnId: string | null) {
    return async (
      toolName: string,
      args: Record<string, unknown>,
      decision: Decision,
      _toolCallId: string,
      signal?: AbortSignal,
    ): Promise<PermissionDecision> => {
      if (this.disposing || this.workspace.permissionMode === "DONT_ASK") return "deny";
      const description = checker.describeToolAction(toolName, args);
      const { decision: pending, interactionId } = await this.broker.requestPermission({
        payload: toPermissionPayload(toolName, args, decision, description),
        sessionId: this.sessionId,
        turnId,
      });
      this.broadcast({
        interactionId,
        request: { args, description, reason: decision.reason, toolName },
        sessionId: this.sessionId,
        ...(turnId !== null && { turnId }),
        type: "permission_request",
      });
      this.broadcast({
        sessionId: this.sessionId,
        status: "waiting",
        ...(turnId !== null && { turnId }),
        type: "runtime_status",
      });
      // RemoteServer.createPermissionCallback parity: aborting a run cannot
      // settle a promise owned by the broker, so deny explicitly — otherwise
      // the workspace stays "busy" (and the loop stays blocked) until the
      // broker timeout expires.
      const cancel = (): void => {
        void this.broker
          .resolvePermission(interactionId, "deny")
          .then((resolved) => {
            if (!resolved) return;
            this.broadcast({
              interactionId,
              outcome: "denied",
              sessionId: this.sessionId,
              type: "interaction_resolved",
            });
          })
          .catch(() => undefined);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      try {
        return await pending;
      } finally {
        signal?.removeEventListener("abort", cancel);
        this.broadcast({
          sessionId: this.sessionId,
          status: "running",
          ...(turnId !== null && { turnId }),
          type: "runtime_status",
        });
      }
    };
  }

  private async emitPersist(
    turnId: string | null,
    kind: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const row = await this.stores.transcript.appendNext({
      kind,
      payload,
      sessionId: this.sessionId,
      turnId,
    });
    if (row.sequence > this.sequence) this.sequence = row.sequence;
    this.broadcast({ event: toEventMessage(row), type: "event" });
  }

  private async setStatus(status: AgentSessionStatus, completed = false): Promise<void> {
    await this.stores.sessions.updateStatus(this.sessionId, status, completed);
  }

  /**
   * Registers a WS connection. Returns false when the per-workspace cap is
   * reached (multi-user guard: one viral app page must not exhaust the
   * server's socket budget), so the caller can close with 1013.
   */
  addConnection(connection: AgentConnection): boolean {
    this.markActivity();
    if (this.disposing || this.connections.size >= this.maxConnections) return false;
    this.connections.add(connection);
    return true;
  }

  removeConnection(connection: AgentConnection): void {
    this.connections.delete(connection);
  }

  touch(): void {
    this.markActivity();
  }

  async runExclusive<T>(task: (workDir: string) => Promise<T>): Promise<T> {
    this.markActivity();
    try {
      return await this.runLockedTask(() => task(this.workDir));
    } finally {
      // A message queued while this exclusive task held the lock must not
      // strand: kick the follow-up drain once the lock frees up.
      void this.drainFollowUps().catch(() => undefined);
    }
  }

  notifyFilesChanged(paths: readonly string[]): void {
    this.broadcast({ paths: [...paths], type: "files_changed" });
  }

  private async currentHighWatermark(sessionId: string): Promise<bigint> {
    const persisted = await this.stores.sessions.findById(sessionId);
    const highWatermark =
      persisted !== null && persisted !== undefined && persisted.lastEventSequence > this.sequence
        ? persisted.lastEventSequence
        : this.sequence;
    this.sequence = highWatermark;
    return highWatermark;
  }

  private configuredProvider() {
    try {
      return buildProviderConfig(env, this.workspace.modelOverride, this.workspace.thinkingLevel);
    } catch {
      return undefined;
    }
  }
  async ready(connection: AgentConnection): Promise<void> {
    const sessionId = await this.ensureSession();
    const highWatermark = await this.currentHighWatermark(sessionId);
    const pendingInteractions = this.broker.snapshot(sessionId);
    const settings = workspaceCapabilities(this.workspace);
    const handle = this.resolvedHandle;
    connection.send({
      currentTurnId: this.currentTurnId,
      highWatermark: highWatermark.toString(),
      pendingInteractions,
      permissionMode: this.workspace.permissionMode,
      readOnly: connection.readOnly,
      runtimeStatus:
        this.currentTurnId === null
          ? "idle"
          : pendingInteractions.length > 0
            ? "waiting"
            : "running",
      sessionId,
      type: "ready",
      // Live snapshot (RemoteServer sendUsageSnapshot/statusPayload parity).
      contextTokens: handle !== null ? currentContextTokens(handle.conv) : 0,
      contextWindow: handle?.contextWindow ?? 0,
      hooksEnabled: settings.hooksEnabled,
      memoryEnabled: settings.memoryEnabled,
      model:
        handle?.provider.model ?? this.workspace.modelOverride ?? this.configuredProvider()?.model,
      planApprovalPending: this.planApprovalPending,
      sandboxAutoAllow: handle?.checker.sandboxAutoAllow ?? false,
      sandboxEnabled: handle?.checker.sandboxEnabled ?? false,
      thinkingLevel:
        handle?.client.getThinkingLevel?.() ??
        handle?.provider.thinking ??
        this.configuredProvider()?.thinking ??
        DEFAULT_THINKING_LEVEL,
    });
    // Prompt history for composer up/down navigation (Remote parity), derived
    // from the persisted transcript so it survives reconnects and restarts.
    // Best-effort: a history failure must never block the ready handshake.
    try {
      const rows = await this.stores.transcript.listRecent(sessionId, HISTORY_LIMIT);
      const entries: string[] = [];
      for (const row of rows) {
        if (row.kind !== "user_message") continue;
        const payload = row.payload as { text?: unknown } | null;
        if (payload !== null && typeof payload.text === "string" && payload.text.length > 0) {
          entries.push(payload.text);
        }
      }
      connection.send({ entries, type: "history" });
    } catch {
      // History is a convenience; skip it when the store is unavailable.
    }
    // A late-joining watcher must see an open plan approval (Remote parity).
    if (this.planApprovalPending) {
      connection.send(this.planApprovalMessage());
    }
  }

  async sendBacklog(connection: AgentConnection, afterSequence: bigint): Promise<void> {
    const sessionId = await this.ensureSession();
    const highWatermark = await this.currentHighWatermark(sessionId);
    let cursor = afterSequence;

    while (true) {
      const rows = await this.stores.transcript.listAfter(
        sessionId,
        cursor,
        highWatermark,
        BACKLOG_BATCH_SIZE,
      );
      const nextCursor = rows.at(-1)?.sequence ?? cursor;
      const complete = rows.length === 0 || nextCursor >= highWatermark;
      connection.send({
        complete,
        events: rows.map(toEventMessage),
        highWatermark: highWatermark.toString(),
        sessionId,
        type: "transcript_batch",
      });
      if (complete) return;
      cursor = nextCursor;
    }
  }

  async resumeSession(id: string) {
    return this.runLockedTask(() => this.stores.sessions.resumeAndSetCurrent(this.workspaceId, id));
  }

  abort(turnId?: string): void {
    if (turnId && turnId !== (this.currentTurnId ?? this.scheduledTurnId)) return;
    this.cancelEpoch++;

    // Remote parity: a cancel drops queued follow-ups and steering leftovers
    // instead of replaying them after the aborted loop.
    this.runCanceled = true;
    if (!turnId) this.followUps = [];
    this.planDecision?.("deny");
    void this.sdkSession?.abort(turnId ? "foreground" : "all").catch(() => undefined);
    this.pendingPlanExecution = null;
    this.planApprovalPending = false;
    if (this.planApprovalTimer !== null) {
      clearTimeout(this.planApprovalTimer);
      this.planApprovalTimer = null;
    }
    this.currentAbort?.abort();
    this.modelListController?.abort();
    this.subagentCommandController?.abort();
    this.forkController?.abort();
    this.userBashController?.abort();
    // RemoteServer.cancelActiveRun parity: settle broker-owned waits so an
    // abort during a permission/question prompt frees the workspace at once.
    if (this.sessionId.length > 0 && this.broker.hasPending()) {
      const pending = this.broker.snapshot(this.sessionId);
      void this.broker
        .cancelSession(this.sessionId)
        .then(() => {
          for (const item of pending) {
            this.broadcast({
              interactionId: item.interactionId,
              outcome: "cancelled",
              sessionId: this.sessionId,
              type: "interaction_resolved",
            });
          }
        })
        .catch(() => undefined);
    }
    if (turnId) return;
    void this.handlePromise
      ?.then((handle) =>
        Promise.allSettled([handle.backgroundTaskManager.stopAll(), handle.teamManager.stopAll()]),
      )
      .catch(() => undefined);
  }

  /**
   * Single entry point for WS `run` messages. While the workspace is busy the
   * input becomes steering for the in-flight loop (or a queued follow-up when
   * it cannot steer); idle input runs as a turn, with slash commands routed
   * to handleCommand. Mirrors RemoteServer.handleUserMessage.
   */
  async submit(input: RunTurnInput): Promise<void> {
    if (this.isBusy) {
      await this.steerOrQueue(input);
      return;
    }
    const text = input.input.trim();
    const userBash = parseUserBashCommand(text);
    if (userBash !== null) {
      await this.runUserBash(
        userBash.command,
        userBash.excludeFromContext,
        input.requestId,
        input.actorUserId,
      );
    } else if (text.startsWith("/") && parseCommand(text) !== null) {
      await this.handleCommand(text, input.requestId, input.actorUserId);
    } else {
      await this.runTurn(input);
    }
    await this.drainFollowUps();
  }

  /** Steers the active loop, or queues a follow-up when steering is impossible. */
  private async steerOrQueue(input: RunTurnInput): Promise<void> {
    const text = input.input.trim();
    if (text.length === 0) return;
    // Slash and Bash commands run as follow-ups instead of model steering.
    const isCommand =
      (text.startsWith("/") && parseCommand(text) !== null) || parseUserBashCommand(text) !== null;
    // A cancel sets `runCanceled` before the aborted loop's `finally` clears
    // `currentAgent`/`currentTurnId`. Steering into that dying loop would be
    // persisted as a user_message yet discarded with the drained leftovers,
    // silently dropping the message. Queue it as a follow-up instead so the
    // post-abort drain (submit / notification / drain loop) replays it.
    if (
      !isCommand &&
      this.acceptingSteer &&
      this.currentTurnId &&
      this.sdkSession?.isBusy &&
      !this.runCanceled &&
      !this.composePrompt(input).includes("@")
    ) {
      const receipt = this.sdkSession.steer(this.composePrompt(input));
      this.steering.set(receipt.id, input);
      void receipt.completion.then(
        (result) => {
          this.broadcast({
            type: "agent_status",
            payload: {
              phase: "steering_finished",
              id: receipt.id,
              status: result.status,
              requestId: input.requestId,
            },
          });
        },
        () =>
          this.broadcast({
            type: "error",
            code: "steering_failed",
            message: "Steering failed",
            recoverable: true,
            requestId: input.requestId,
          }),
      );
      await this.emitPersist(this.currentTurnId, "user_message", {
        steered: true,
        inputId: receipt.id,
        selectedElement: input.selectedElement,
        previewError: input.previewError,
        text,
        ...(input.actorUserId !== undefined && { actorUserId: input.actorUserId }),
      });
      this.broadcast({
        payload: { phase: "steering_queued", text },
        type: "agent_status",
      });
      return;
    }
    if (this.followUps.length >= 32) throw new Error("Too many queued messages");
    this.followUps.push(input);
    this.broadcast({
      payload: { phase: "followup_queued", text },
      type: "agent_status",
    });
    // The active turn may have ended between the busy check and the queue
    // push; its own drain might already have exited, so kick a fresh one.
    void this.drainFollowUps().catch(() => undefined);
  }

  /** Replays queued follow-ups once the workspace is idle (Remote parity). */
  private async drainFollowUps(): Promise<void> {
    while (!this.disposing && !this.isBusy && this.followUps.length > 0) {
      const next = this.followUps.shift();
      if (next === undefined) break;
      const text = next.input.trim();
      this.broadcast({
        payload: { phase: "followup_started", text },
        type: "agent_status",
      });
      const userBash = parseUserBashCommand(text);
      if (userBash !== null) {
        await this.runUserBash(
          userBash.command,
          userBash.excludeFromContext,
          next.requestId,
          next.actorUserId,
        );
      } else if (text.startsWith("/") && parseCommand(text) !== null) {
        await this.handleCommand(text, next.requestId, next.actorUserId);
      } else {
        await this.runTurn(next);
      }
    }
  }

  /** Ctrl+B parity: move running foreground shells to the background. */
  backgroundForegroundShells(): number {
    this.markActivity();
    const handle = this.resolvedHandle;
    if (handle === null || !hasAnyForegroundTasks(handle.registry)) {
      return 0;
    }
    const count = backgroundAllForegroundTasks(handle.registry);
    this.broadcast({
      payload: { count, phase: "background_shells" },
      type: "agent_status",
    });
    return count;
  }

  async runTurn(input: RunTurnInput): Promise<void> {
    const epoch = this.cancelEpoch;
    if (!this.currentTurnId) this.scheduledTurnId = input.turnId;
    try {
      await this.runLockedTask(() =>
        epoch === this.cancelEpoch ? this.executeTurn(input) : Promise.resolve(),
      );
    } finally {
      if (this.scheduledTurnId === input.turnId) this.scheduledTurnId = undefined;
    }
  }

  /**
   * Remote-parity wakeup: background tasks and teammates only deliver their
   * notifications inside a loop, so an idle runtime starts a notification-only
   * turn (no user message) as soon as something is pending.
   */
  private async runNotificationTurn(): Promise<void> {
    if (this.disposing || this.isBusy) return;
    const handle = this.resolvedHandle;
    if (handle === null) return;
    if (
      !handle.teamManager.hasLeaderNotifications() &&
      !handle.backgroundTaskManager.hasNotifications()
    ) {
      return;
    }
    await this.runLockedTask(async () => {
      if (this.disposing || this.currentTurnId !== null) return;
      await this.executeTurn(null);
    });
    await this.drainFollowUps();
  }

  /**
   * Runs one agent loop. `null` input runs a notification-only turn: nothing
   * is appended to the conversation, the loop just drains pending background
   * task / teammate notifications (RemoteServer.runNotificationTurn parity).
   */
  private async executeTurn(input: RunTurnInput | null): Promise<void> {
    this.markActivity();
    const turnId = input?.turnId ?? randomUUID();
    this.currentTurnId = turnId;
    this.runCanceled = false;
    const abort = new AbortController();
    const timer = setTimeout(() => this.abort(turnId), env.AGENT_TURN_TIMEOUT_MS);
    timer.unref();
    this.currentAbort = abort;
    this.actor = input?.actorUserId;
    let claimed = false;

    try {
      const sessionId = await this.ensureSession();
      abort.signal.throwIfAborted();
      // Cross-instance turn mutex (multi-node deployments share one database):
      // only the node that flips IDLE -> RUNNING may drive the workspace, and
      // a RUNNING row untouched for claimStaleMs is reclaimable after a crash.
      claimed = await this.stores.sessions.claimTurn(
        sessionId,
        new Date(Date.now() - this.claimStaleMs),
      );
      if (!claimed) {
        // A lost claim on a notification turn just means another node owns the
        // workspace right now; only user-initiated turns report the conflict.
        if (input !== null) {
          this.broadcast({
            code: "workspace_busy",
            message: "Another agent turn is already running for this workspace",
            recoverable: true,
            requestId: input.requestId,
            type: "error",
          });
        }
        return;
      }
      await this.stores.interactions.cancelPending(sessionId);
      const handle = await this.ensureHandle();
      abort.signal.throwIfAborted();
      if (input !== null) {
        // Remote parity: a fresh user turn resets the activity panel; running
        // subagents re-announce themselves through their lifecycle events.
        this.subagentStates.clear();
        this.broadcast({
          action: "state",
          payload: { list: [] },
          type: "subagent",
        });
      }
      if (input) validateMentions(this.composePrompt(input), this.workDir, this.uploadsDir());
      if (input !== null && input.persistedAsSteering !== true) {
        await this.emitPersist(turnId, "user_message", {
          text: input.displayText ?? input.input,
          ...(input.actorUserId !== undefined && { actorUserId: input.actorUserId }),
          ...(input.selectedElement !== undefined && {
            selectedElement: input.selectedElement,
          }),
          ...(input.previewError !== undefined && {
            previewError: input.previewError,
          }),
        });
      }

      this.acceptingPermissionChanges = true;
      this.broadcast({
        sessionId,
        status: "running",
        turnId,
        type: "runtime_status",
      });

      const adapter = createEventAdapter();
      this.syncHandleChecker();
      const session = this.sdkSession;
      if (!session) throw new Error("Agent session is unavailable");
      const expanded =
        input === null
          ? null
          : await expandAtRefsWithImages(this.composePrompt(input), this.workDir);
      await this.flushContextReminders();
      const prompt =
        expanded === null
          ? null
          : typeof expanded === "string"
            ? { text: expanded }
            : { text: "", attachments: expanded };

      // Global admission control: at most AGENT_MAX_CONCURRENT_TURNS agent
      // loops run across every workspace on this node (multi-user guard).
      // The abort signal keeps a canceled turn from blocking on a free slot.
      const release = await this.turnGate.acquire(abort.signal, input?.actorUserId);
      try {
        this.acceptingSteer = true;
        const result = await runSessionTurn(
          session,
          prompt,
          async (event) => {
            await this.dispatchEvent(turnId, adapter, event);
            if (event.type === "usage") {
              this.lastUsage = event.usage;
              this.broadcast({
                contextTokens: currentContextTokens(handle.conv),
                contextWindow: handle.contextWindow,
                inputTokens: event.usage.inputTokens,
                outputTokens: event.usage.outputTokens,
                type: "usage",
              });
            }
          },
          { signal: abort.signal, maxIterations: env.AI_MAX_ITERATIONS },
        );
        if (result.status === "aborted") adapter.interrupt();
        if (result.status !== "completed" || result.stopReason !== "end_turn") {
          this.pendingPlanExecution = null;
          if (!adapter.errorMessage() && result.status !== "aborted")
            throw new Error("Generation stopped: " + result.stopReason);
        }
      } catch (error) {
        this.pendingPlanExecution = null;
        const message = error instanceof Error ? error.message : "Agent run failed";
        adapter.mapEvent({ type: "error", error: new Error(message) });
        await this.emitPersist(turnId, "error", { message });
        this.broadcast({
          code: "agent_error",
          message,
          recoverable: true,
          type: "error",
          ...(input !== null && { requestId: input.requestId }),
        });
      } finally {
        this.finishSteering();
        release();
      }

      await this.flushContextReminders();
      await this.finalizeTurn(handle, turnId, adapter);
      if (this.pendingPlanExecution && !abort.signal.aborted)
        this.followUps.unshift(this.pendingPlanExecution);
      this.pendingPlanExecution = null;
    } catch (error) {
      // Infrastructure failure (init, persistence, claim): never leave the
      // session pinned RUNNING, or the workspace stays blocked for claimStaleMs.
      const message = error instanceof Error ? error.message : "Agent turn failed";
      if (claimed) {
        await this.setStatus("IDLE").catch(() => undefined);
        // Cancellation while waiting for a model slot skips finalizeTurn.
        this.broadcast({ sessionId: this.sessionId, status: "idle", type: "runtime_status" });
      }
      if (abort.signal.aborted && error instanceof DOMException && error.name === "AbortError")
        return;
      this.broadcast({
        code: "turn_failed",
        message,
        recoverable: true,
        type: "error",
        ...(input !== null && { requestId: input.requestId }),
      });
    } finally {
      this.pendingPlanExecution = null;
      clearTimeout(timer);
      this.actor = undefined;
      this.acceptingPermissionChanges = false;
      await this.permissionLock.drain();
      this.currentAbort = undefined;
      this.currentTurnId = null;
    }
  }

  private addContextReminder(text: string): void {
    this.contextReminders.push(text);
  }

  private async flushContextReminders(): Promise<void> {
    if (!this.sdkSession || this.contextReminders.length === 0) return;
    const reminders = this.contextReminders.splice(0);
    await this.sdkSession.runHostOperation(async (runtime) => {
      for (const reminder of reminders) runtime.conv.addSystemReminder(reminder);
    });
  }

  private composePrompt(input: RunTurnInput): string {
    let text = input.input;
    if (input.selectedElement !== undefined) {
      text += `\n\n<selected-element>\n${JSON.stringify(input.selectedElement)}\n</selected-element>`;
    }
    if (input.previewError !== undefined && input.previewError.length > 0) {
      text += `\n\n<preview-error>\n${input.previewError}\n</preview-error>`;
    }
    return text;
  }

  private async dispatchEvent(
    turnId: string,
    adapter: ReturnType<typeof createEventAdapter>,
    event: AgentEvent,
  ): Promise<void> {
    for (const output of adapter.mapEvent(event)) {
      if (output.persist) {
        await this.emitPersist(turnId, output.kind, output.payload);
      } else {
        this.broadcast(output.message);
      }
    }
  }

  /**
   * Conversation checkpoints backing /rewind (Remote FileHistory parity).
   * Persisted in the session's runtimeMetadata so they survive restarts and
   * stay consistent across instances.
   */
  private async loadRewindPoints(): Promise<RewindPoint[]> {
    if (this.sessionId.length === 0) return [];
    const session = await this.stores.sessions.findById(this.sessionId);
    const raw = session?.runtimeMetadata as { rewindPoints?: unknown } | null | undefined;
    if (raw == null || !Array.isArray(raw.rewindPoints)) return [];
    const points: RewindPoint[] = [];
    for (const item of raw.rewindPoints) {
      if (
        isRecord(item) &&
        typeof item.sha === "string" &&
        typeof item.turnId === "string" &&
        Array.isArray(item.messages) &&
        item.messages.every(isMessage) &&
        typeof item.sequence === "string"
      ) {
        try {
          points.push({
            messages: item.messages,
            activeSkills: parseSavedActiveSkills(item.activeSkills),
            state: isRecord(item.state) ? item.state : {},
            sequence: BigInt(item.sequence),
            sha: item.sha,
            turnId: item.turnId,
          });
        } catch {
          // Skip malformed checkpoints.
        }
      }
    }
    return points;
  }

  private async appendRewindPoint(
    sha: string | undefined,
    turnId: string,
    handle: RuntimeHandle,
    sequence: bigint,
  ): Promise<RewindPoint[]> {
    const existing = await this.loadRewindPoints();
    if (sha === undefined) return existing;
    const point: RewindPoint = {
      messages: handle.conv.getSessionMessages(),
      activeSkills: [...handle.activeSkills.keys()],
      state: this.snapshotState(handle),
      sequence,
      sha,
      turnId,
    };
    return [...existing, point].slice(-MAX_REWIND_POINTS);
  }

  private snapshotState(handle: RuntimeHandle) {
    return {
      goal: handle.goalManager?.get() ?? null,
      planFilePath: this.planFilePath,
      hasExitedPlanMode: this.hasExitedPlanMode,
    };
  }
  private restoreState(handle: RuntimeHandle, state: unknown) {
    if (!isRecord(state)) return;
    this.planFilePath = typeof state.planFilePath === "string" ? state.planFilePath : "";
    this.hasExitedPlanMode = state.hasExitedPlanMode === true;
    const goal = GoalSchema.safeParse(state.goal);
    if (goal.success && handle.goalManager) {
      const value = goal.data;
      handle.goalManager.set(value.objective, value.tokenBudget, true);
      if (value.tokensUsed) {
        handle.goalManager.beginTurn();
        handle.goalManager.addTokens(value.tokensUsed);
        handle.goalManager.endRun();
      }
      handle.goalManager.transition(value.status === "active" ? "paused" : value.status);
    }
  }
  private async saveSnapshot(
    metadata?: Record<string, unknown>,
    reply?: { turnId: string; text: string; sequence: bigint },
  ) {
    const session = this.sdkSession;
    if (!session) throw new Error("Session unavailable");
    const previous =
      metadata ?? (await this.stores.sessions.findById(this.sessionId))?.runtimeMetadata;
    try {
      const row = await this.stores.sessions.saveContext(this.sessionId, {
        ...(reply && { reply }),
        activeSkills: [...session.runtime.activeSkills.keys()],
        context: { version: 2, messages: session.getMessages() },
        runtimeMetadata: {
          ...(isRecord(previous) ? previous : {}),
          ...this.snapshotState(session.runtime),
        },
      });
      if (row) {
        this.sequence = row.sequence;
        this.broadcast({ type: "event", event: toEventMessage(row) });
      }
    } catch (error) {
      this.pendingPlanExecution = null;
      void this.dispose();
      throw error;
    }
  }
  private async finalizeTurn(
    handle: RuntimeHandle,
    turnId: string,
    adapter: ReturnType<typeof createEventAdapter>,
  ): Promise<void> {
    const narration =
      adapter.outcome() === "end_turn" && !this.runCanceled ? adapter.narration() : "";
    const reply = narration ? { text: narration, turnId, sequence: this.sequence + 1n } : undefined;
    const usage = adapter.usage();
    this.metrics.recordAiTokenUsage({
      modelRole: "agent",
      tokenType: "input",
      tokens: usage.input,
    });
    this.metrics.recordAiTokenUsage({
      modelRole: "agent",
      tokenType: "output",
      tokens: usage.output,
    });

    const outcome = adapter.outcome();
    let snapshotSha: string | undefined;
    if (outcome === "end_turn" || adapter.changedFiles()) {
      snapshotSha = await this.git.snapshot(this.workDir, `agent: ${turnId}`);
      this.broadcast({
        paths: [],
        type: "files_changed",
        ...(snapshotSha !== undefined && { revision: snapshotSha }),
      });
    }

    await this.saveSnapshot(
      {
        lastOutcome: outcome,
        lastTurnId: turnId,
        rewindPoints: serializeRewindPoints(
          await this.appendRewindPoint(
            snapshotSha,
            turnId,
            handle,
            reply?.sequence ?? this.sequence,
          ),
        ),
      },
      reply,
    );
    await this.setStatus("IDLE");
    this.broadcast({
      sessionId: this.sessionId,
      status: "idle",
      type: "runtime_status",
    });
  }

  /**
   * Wires the live activity feeds the Remote server gets from its hooks:
   * background task snapshots, teammate state polling, and the idle
   * notification wakeup that drains pending task notifications
   * (RemoteServer.attachActivityBridge parity).
   */
  private attachActivityBridge(handle: RuntimeHandle): void {
    if (this.activityAttached) return;
    this.activityAttached = true;

    this.unsubscribeTasks = handle.backgroundTaskManager.subscribe((tasks) => {
      this.broadcast({
        action: "state",
        payload: {
          list: tasks.map((task) => ({
            id: task.id,
            kind: task.kind ?? "agent",
            name: task.name,
            status: task.status,
          })),
        },
        type: "task",
      });
    });

    this.teammateTimer = setInterval(() => {
      const current = this.resolvedHandle;
      if (current === null || this.connections.size === 0) return;
      const states = current.teamManager.getAllTeammateStates();
      const signature = JSON.stringify(states);
      if (signature === this.teammateSignature) return;
      this.teammateSignature = signature;
      this.broadcast({
        action: "state",
        payload: {
          list: states.map((state) => ({
            activeTools: state.progress.activeTools.map((tool) => ({
              toolId: tool.toolId,
              toolName: tool.toolName,
            })),
            lastMessage: state.lastMessage ?? null,
            name: state.name,
            spinnerVerb: state.spinnerVerb,
            status: state.status,
            teamName: state.teamName,
            tokenCount: state.progress.tokenCount,
            toolUseCount: state.progress.toolUseCount,
            turnCount: state.progress.turnCount,
          })),
        },
        type: "team",
      });
    }, 500);
    this.teammateTimer.unref?.();

    this.wakeupTimer = setInterval(() => {
      void this.runNotificationTurn().catch(() => undefined);
    }, 250);
    this.wakeupTimer.unref?.();
  }

  /** Folds a subagent lifecycle event into the broadcast activity state. */
  private handleSubagentEvent(ev: SubagentEvent): void {
    const existing = this.subagentStates.get(ev.toolCallId);
    switch (ev.type) {
      case "started":
        this.subagentStates.set(ev.toolCallId, {
          activeTools: [],
          background: ev.background,
          role: ev.role,
          status: "running",
          toolCallId: ev.toolCallId,
          turnCount: 0,
        });
        break;
      case "tool_use":
        if (existing !== undefined) {
          existing.activeTools = [
            ...existing.activeTools.filter((tool) => tool.toolId !== ev.toolId),
            { toolId: ev.toolId, toolName: ev.toolName },
          ];
        }
        break;
      case "tool_result":
        if (existing !== undefined) {
          existing.activeTools = existing.activeTools.filter((tool) => tool.toolId !== ev.toolId);
        }
        break;
      case "turn_complete":
        if (existing !== undefined) {
          existing.activeTools = [];
          existing.turnCount += 1;
        }
        break;
      case "finished":
        if (existing !== undefined) {
          existing.activeTools = [];
          existing.status = ev.status;
        } else {
          this.subagentStates.set(ev.toolCallId, {
            activeTools: [],
            background: ev.background,
            role: ev.role,
            status: ev.status,
            toolCallId: ev.toolCallId,
            turnCount: 0,
          });
        }
        break;
    }
    this.broadcast({
      action: "state",
      payload: {
        list: [...this.subagentStates.values()].map((entry) => ({
          ...entry,
          activeTools: [...entry.activeTools],
        })),
      },
      type: "subagent",
    });
  }

  // ─────────────────────────── Plan mode (Remote parity) ───────────────────────────

  private planApprovalMessage(): AgentServerMessage {
    if (!this.approval) throw new Error("Approval expired");
    return {
      approvalId: this.approval.id,
      planContent: this.approval.plan,
      planPath: this.planFilePath,
      type: "plan_approval_request",
    };
  }

  /** Sends the plan approval request with the current plan file content. */
  private broadcastPlanApprovalRequest(): void {
    this.planApprovalPending = true;
    this.broadcast(this.planApprovalMessage());
    if (this.planApprovalTimer !== null) clearTimeout(this.planApprovalTimer);
    this.planApprovalTimer = setTimeout(() => {
      this.planDecision?.("deny");
      this.planApprovalPending = false;
      this.planApprovalTimer = null;
      this.broadcast({
        payload: {
          message: "Plan approval expired after 10 minutes.",
          phase: "plan_approval_expired",
        },
        type: "agent_status",
      });
    }, PLAN_APPROVAL_TIMEOUT_MS);
    this.planApprovalTimer.unref?.();
  }

  private async requestPlanApproval(
    plan: string,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<PlanApproval>>> {
    if (signal?.aborted || this.disposing) return "deny";
    const checker = this.resolvedHandle?.checker;
    this.planFilePath = checker?.planFilePath ?? this.planFilePath;
    const ready = await this.permissionLock.run(async () => {
      await this.enterPlanMode();
      if (signal?.aborted || this.disposing || this.approval || !plan.trim()) return false;
      this.approval = { id: randomUUID(), plan, answering: false };
      return true;
    });
    if (!ready) return "deny";
    return new Promise((resolve) => {
      const cancel = () => settle("deny");
      const settle = (decision: Awaited<ReturnType<PlanApproval>>) => {
        signal?.removeEventListener("abort", cancel);
        if (this.planApprovalTimer) clearTimeout(this.planApprovalTimer);
        this.planApprovalTimer = null;
        this.planApprovalPending = false;
        this.approval = null;
        this.planDecision = null;
        resolve(decision);
      };
      this.planDecision = settle;
      signal?.addEventListener("abort", cancel, { once: true });
      this.broadcastPlanApprovalRequest();
      if (signal?.aborted || this.disposing) cancel();
    });
  }

  private resolvePlanFilePath(): string {
    const owner: PlanOwner = { planFilePath: this.planFilePath };
    const path = getOrCreatePlanPath(owner);
    this.planFilePath = owner.planFilePath ?? path;
    return this.planFilePath;
  }

  /** Enters plan mode (RemoteServer.applyPermissionMode / /plan parity). */
  private async enterPlanMode(): Promise<string> {
    if (this.workspace.permissionMode !== "PLAN") {
      await this.stores.workspaces.updateSettings(this.workspaceId, {
        permissionMode: "PLAN",
      });
      this.workspace = { ...this.workspace, permissionMode: "PLAN" };
      this.broadcast({ mode: "PLAN", type: "permission_mode" });
    }
    const planPath = this.resolvePlanFilePath();
    this.syncHandleChecker();
    // Re-entering plan mode with an existing plan file replays the reminder.
    if (this.hasExitedPlanMode && planExists({ planFilePath: this.planFilePath })) {
      const reminder = buildPlanModeReentryReminder(planPath, true);
      if (reminder.length > 0) {
        this.addContextReminder(reminder);
      }
    }
    this.hasExitedPlanMode = false;
    return planPath;
  }

  async handlePlanApprovalResponse(
    choice: "yolo" | "manual" | "feedback",
    feedback?: string,
    approvalId?: string,
  ): Promise<void> {
    const approval = this.approval;
    const decide = this.planDecision;
    if (!approval || !decide || approval.answering || approval.id !== approvalId) return;
    approval.answering = true;
    if (choice === "feedback") {
      decide({ feedback: feedback?.trim() || "Please revise the plan." });
      return;
    }
    const planContent = approval.plan;
    const nextMode: AgentPermissionMode = choice === "manual" ? "DEFAULT" : "BYPASS_PERMISSIONS";
    let committed = false;
    try {
      if (readFileSync(this.planFilePath, "utf8") !== planContent)
        throw new Error("Plan changed during approval");
      await this.stores.workspaces.updateSettings(this.workspaceId, { permissionMode: nextMode });
      committed = true;
      if (
        this.approval !== approval ||
        this.runCanceled ||
        readFileSync(this.planFilePath, "utf8") !== planContent
      ) {
        await this.stores.workspaces.updateSettings(this.workspaceId, { permissionMode: "PLAN" });
        if (this.approval === approval) decide("deny");
        return;
      }
    } catch (error) {
      if (this.approval === approval) decide("deny");
      if (committed)
        await this.stores.workspaces.updateSettings(this.workspaceId, { permissionMode: "PLAN" });
      throw error;
    }
    this.hasExitedPlanMode = true;
    this.workspace = { ...this.workspace, permissionMode: nextMode };
    this.syncHandleChecker();
    this.resolvedHandle?.checker.enterPlanMode();
    decide("approve");
    this.addContextReminder(buildPlanModeExitReminder(this.planFilePath, planContent.length > 0));
    this.broadcast({ mode: nextMode, type: "permission_mode" });
    this.broadcast({
      payload: {
        message:
          choice === "yolo"
            ? "Plan approved. Entered bypass-permissions mode."
            : "Plan approved. Each edit requires confirmation.",
        phase: "plan_approved",
      },
      type: "agent_status",
    });
    if (planContent.length > 0) {
      const execution = `Execute this plan:\n\n${planContent}`;
      this.pendingPlanExecution = {
        input: execution,
        requestId: randomUUID(),
        turnId: randomUUID(),
        ...(this.actor && { actorUserId: this.actor }),
      };
    }
  }

  // ─────────────────────────── Model / thinking (Remote parity) ───────────────────────────

  /** Discovers the provider's models and opens the browser model picker. */
  async broadcastModelList(): Promise<void> {
    const handle = await this.ensureHandle();
    this.modelListController?.abort();
    const controller = new AbortController();
    this.modelListController = controller;
    const current = handle.provider.model;
    this.broadcast({ current, models: [], status: "loading", type: "model_list" });
    try {
      const models = await discoverModels(
        {
          api_key: resolveAPIKey(handle.provider),
          base_url: handle.provider.base_url,
          protocol: handle.provider.protocol,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      this.broadcast({
        current,
        models: models.map((model) => ({
          id: model.id,
          name: model.display_name ?? model.name ?? null,
        })),
        status: models.length > 0 ? "ready" : "empty",
        type: "model_list",
      });
    } catch {
      if (!controller.signal.aborted) {
        this.broadcast({ current, models: [], status: "error", type: "model_list" });
      }
    } finally {
      if (this.modelListController === controller) this.modelListController = null;
    }
  }

  /** Switches the active model, rebuilding the client (Remote /model parity). */
  async applyModel(modelId: string, requestId?: string): Promise<void> {
    const nextModel = modelId.trim();
    if (nextModel.length === 0) return;
    await this.runLockedTask(async () => {
      await this.applyModelLocked(nextModel, requestId);
    });
  }

  private async applyModelLocked(nextModel: string, requestId?: string): Promise<void> {
    const handle = await this.ensureHandle();
    if (nextModel === handle.provider.model) {
      this.sendCommandResult(requestId ?? randomUUID(), "model", true, {
        result: { model: nextModel, note: "already active" },
      });
      return;
    }
    const previous = handle.provider;
    try {
      try {
        await this.sdkSession?.setModel(
          buildProviderConfig(env, nextModel, this.workspace.thinkingLevel),
        );
      } finally {
        await this.adoptSessionRuntime();
      }
      await this.reloadMcpServersLocked();
      this.workspace = await this.stores.workspaces.updateSettings(this.workspaceId, {
        modelOverride: nextModel,
      });
    } catch (error) {
      if (this.resolvedHandle?.provider.model !== previous.model) {
        try {
          await this.sdkSession?.setModel(previous);
        } catch {
          void this.dispose();
        } finally {
          await this.adoptSessionRuntime();
        }
      }
      if (!this.disposing)
        try {
          await this.reloadMcpServersLocked();
        } catch {
          void this.dispose();
        }
      this.broadcast({
        code: "model_switch_failed",
        message: `Failed to switch model: ${asErrorString(error)}`,
        recoverable: true,
        type: "error",
        ...(requestId !== undefined && { requestId }),
      });
      return;
    }
    this.broadcast({
      payload: { message: `Model set to ${nextModel}`, phase: "model_changed" },
      type: "agent_status",
    });
    if (requestId !== undefined) {
      this.sendCommandResult(requestId, "model", true, { result: { model: nextModel } });
    }
  }

  /** Opens the thinking-level picker (Remote bare-/thinking parity). */
  async broadcastThinkingForm(): Promise<void> {
    const handle = await this.ensureHandle();
    this.broadcast({
      current:
        handle.client.getThinkingLevel?.() ??
        handle.provider.thinking ??
        this.configuredProvider()?.thinking ??
        DEFAULT_THINKING_LEVEL,
      levels: [
        ...(handle.client.getSupportedThinkingLevels?.() ??
          getSupportedThinkingLevels(handle.provider)),
      ],
      type: "thinking_form",
    });
  }

  /** Sets the thinking level on the live client and persists it. */
  async applyThinkingLevel(level: string, requestId?: string): Promise<void> {
    await this.runLockedTask(async () => {
      await this.applyThinkingLevelLocked(level, requestId);
    });
  }

  private async applyThinkingLevelLocked(level: string, requestId?: string): Promise<void> {
    const handle = await this.ensureHandle();
    const supported =
      handle.client.getSupportedThinkingLevels?.() ?? getSupportedThinkingLevels(handle.provider);
    if (!isValidThinkingLevel(level) || !supported.includes(level))
      throw new HttpError(ErrorCode.ParamsError, "Unsupported thinking level", 400);
    const previous =
      handle.client.getThinkingLevel?.() ?? handle.provider.thinking ?? DEFAULT_THINKING_LEVEL;
    const applied = this.sdkSession?.setThinking(level) ?? level;
    try {
      this.workspace = await this.stores.workspaces.updateSettings(this.workspaceId, {
        thinkingLevel: applied,
      });
    } catch (error) {
      this.sdkSession?.setThinking(previous);
      throw error;
    }
    this.broadcast({
      payload: { message: `Thinking level set to ${applied}`, phase: "thinking_changed" },
      type: "agent_status",
    });
    if (requestId !== undefined) {
      this.sendCommandResult(requestId, "thinking", true, { result: { level: applied } });
    }
  }

  // ─────────────────────────── Sandbox (Remote parity) ───────────────────────────

  private getSandbox(): Promise<Sandbox | null> {
    if (this.sandbox === null) {
      this.sandbox = createSandbox();
    }
    return this.sandbox;
  }

  private async disposeSandbox(): Promise<void> {
    const pending = this.sandbox;
    this.sandbox = null;
    const bashTool = this.resolvedHandle?.registry.getInstanceOf("Bash", BashTool);
    if (bashTool !== undefined) {
      bashTool.sandbox = null;
      bashTool.sandboxRequired = false;
    }
    await (await pending)?.dispose?.();
  }

  async updateSettings(patch: WorkspaceSettingsPatch) {
    // A foreground SDK loop already owns the workspace lock. Serialize mode
    // changes separately so the next tool check can see them during that loop.
    if (
      this.acceptingPermissionChanges &&
      patch.permissionMode &&
      Object.keys(patch).length === 1
    ) {
      return this.permissionLock.run(async () => {
        this.assertAcceptingTasks();
        if (this.approval)
          throw new HttpError(ErrorCode.OperationError, "Respond to the pending plan first", 409);
        const previous = this.workspace.permissionMode;
        const updated = await this.stores.workspaces.updateSettings(this.workspaceId, patch);
        return this.applySettings(updated, previous, patch);
      });
    }
    return this.runLockedTask(async () => {
      const enabled = patch.sandboxEnabled ?? this.workspace.sandboxEnabled;
      const changing = patch.sandboxEnabled !== undefined || patch.sandboxAutoAllow !== undefined;
      // Saving workspace preferences should not require a live model or start MCP servers.
      const bash = changing
        ? (await this.ensureHandle()).registry.getInstanceOf("Bash", BashTool)
        : undefined;
      if (patch.thinkingLevel) {
        const handle = await this.ensureHandle();
        const supported =
          patch.modelOverride === undefined
            ? (handle.client.getSupportedThinkingLevels?.() ??
              getSupportedThinkingLevels(handle.provider))
            : getSupportedThinkingLevels(buildProviderConfig(env, patch.modelOverride));
        if (!supported.some((level) => level === patch.thinkingLevel))
          throw new HttpError(ErrorCode.ParamsError, "Unsupported thinking level", 400);
      }
      let sandbox: Sandbox | null = null;
      if (changing && enabled) {
        sandbox = await this.getSandbox();
        if (!bash || !sandbox || !(await sandbox.available()))
          throw new HttpError(ErrorCode.OperationError, "Sandbox unavailable", 503);
      }
      const previous = this.workspace.permissionMode;
      const updated = await this.stores.workspaces.updateSettings(this.workspaceId, patch);
      if (changing && bash) {
        if (enabled) {
          bash.sandboxRequired = true;
          bash.sandboxConfig = {
            allowWrite: [this.workDir, tmpdir()],
            denyWrite: [],
            networkEnabled: false,
          };
          bash.sandbox = sandbox;
        } else await this.disposeSandbox();
      }
      return this.applySettings(updated, previous, patch);
    });
  }

  private async applySettings(
    updated: AgentWorkspaceModel,
    previous: AgentPermissionMode,
    patch: WorkspaceSettingsPatch,
  ) {
    this.workspace = updated;
    if (patch.shellEnabled !== undefined && this.resolvedHandle)
      this.syncShellPolicy(this.resolvedHandle);
    this.syncHandleChecker();
    if (patch.permissionMode && previous === "PLAN" && patch.permissionMode !== "PLAN") {
      this.hasExitedPlanMode = true;
      this.addContextReminder(
        buildPlanModeExitReminder(
          this.planFilePath,
          !!this.planFilePath && planExists({ planFilePath: this.planFilePath }),
        ),
      );
    }
    if (patch.permissionMode === "PLAN") await this.enterPlanMode();
    if (patch.permissionMode)
      this.broadcast({ mode: patch.permissionMode, type: "permission_mode" });
    return updated;
  }
  async handleSandboxCommand(args: string, requestId: string) {
    const arg = args.trim();
    if (["off", "auto", "manual"].includes(arg)) {
      try {
        await this.updateSettings({
          sandboxEnabled: arg !== "off",
          sandboxAutoAllow: arg === "auto",
        });
      } catch (error) {
        this.sendCommandResult(requestId, "sandbox", false, { error: asErrorString(error) });
        return;
      }
    }
    const enabled = this.workspace.sandboxEnabled;
    this.sendCommandResult(requestId, "sandbox", true, {
      result: {
        sandbox: enabled
          ? this.workspace.sandboxAutoAllow
            ? "ON + auto-allow"
            : "ON + manual"
          : "OFF",
        usage: "/sandbox <auto|manual|off>",
      },
    });
  }

  // ─────────────────────────── MCP reload (Remote parity) ───────────────────────────

  /** /mcp reload — re-reads the workspace MCP rows and reconnects in place. */
  async reloadMcpServers(): Promise<{ connected: number; tools: number; errors: string[] }> {
    return this.runLockedTask(async () => {
      return this.reloadMcpServersLocked();
    });
  }

  private async reloadMcpServersLocked(): Promise<{
    connected: number;
    tools: number;
    errors: string[];
  }> {
    await this.ensureHandle();
    const session = this.sdkSession;
    if (!session) throw new Error("Agent session is unavailable");
    const servers: MCPServerConfig[] = [];
    const errors: string[] = [];
    for (const row of await this.stores.mcp.listEnabled(this.workspaceId)) {
      const config = toYukinoMcpConfig(row);
      if (config === null) {
        errors.push(`${row.name}: ${UNSUPPORTED_MCP_SSE}`);
      } else {
        servers.push(config);
      }
    }
    return session.runHostOperation(async (handle, signal) => {
      signal.throwIfAborted();
      const manager = handle.mcpManager;
      if (!manager || !handle.mcpSource) throw new Error("MCP manager is unavailable");
      retractMcpInstructions(handle.conv, handle.mcpAnnounced);
      const result = await manager.reconnectAll(servers, handle.mcpSource);
      const policy = handle.registry.getPolicy();
      delete policy.allowlist;
      handle.registry.setPolicy(policy);
      decideAndApply(handle.registry, handle.provider.base_url, handle.provider.protocol);
      for (const entry of result.errors) {
        errors.push(`${entry.serverName}: ${String(entry.error)}`);
      }
      return {
        connected: manager.connectedServers().length,
        errors,
        tools: countMcpTools(handle.registry),
      };
    });
  }

  // ─────────────────────────── Images & @-completion (Remote parity) ───────────────────────────

  /** Uploads directory lives beside the workDir so git snapshots stay clean. */
  private uploadsDir(): string {
    return join(dirname(this.workDir), `${this.appId.toString()}.uploads`);
  }

  /** Stores a browser-uploaded image so @-expansion can attach it. */
  async handleImageUpload(
    upload: { clientId: string; name: string; dataBase64: string },
    reply: ReplyFn,
  ): Promise<void> {
    try {
      const bytes = Buffer.from(upload.dataBase64, "base64");
      if (bytes.length === 0) throw new Error("Uploaded image is empty.");
      if (bytes.length > MAX_UPLOAD_IMAGE_BYTES) {
        throw new Error(
          `Uploaded image is too large (${String(bytes.length)} bytes, limit ${String(MAX_UPLOAD_IMAGE_BYTES)}).`,
        );
      }
      const mediaType = await sniffMediaType(bytes);
      if (mediaType === null) {
        throw new Error("Uploaded file is not a recognized image (png, jpeg, gif, webp).");
      }
      const ext =
        mediaType === "image/png"
          ? ".png"
          : mediaType === "image/jpeg"
            ? ".jpg"
            : mediaType === "image/gif"
              ? ".gif"
              : ".webp";
      const dir = this.uploadsDir();
      await mkdir(dir, { recursive: true });
      const safeName = upload.name
        .replace(/[^a-zA-Z0-9._-]/gu, "_")
        .replace(/\.[^.]*$/u, "")
        .slice(0, 80);
      const filePath = join(dir, `upload-${randomUUID()}-${safeName || "image"}${ext}`);
      await writeFile(filePath, bytes, { mode: 0o600, flag: "wx" });
      reply({ clientId: upload.clientId, path: filePath, type: "image_saved" });
    } catch (error) {
      reply({
        clientId: upload.clientId,
        message: asErrorString(error),
        type: "image_error",
      });
    }
  }

  /** @-mention completion for the composer (Remote dropdown parity). */
  async sendFileCompletions(reply: ReplyFn, requestId: string, query: string): Promise<void> {
    const cache = this.fileCache;
    let files: string[];
    if (cache && Date.now() - cache.scannedAt < FILE_CACHE_TTL_MS) {
      files = cache.files;
    } else {
      this.fileScan ??= scanCwdFiles(this.workDir, undefined, this.lifetime.signal)
        .then((matches) => {
          this.fileCache = { files: matches, scannedAt: Date.now() };
          return matches;
        })
        .finally(() => {
          this.fileScan = undefined;
        });
      files = await this.fileScan.catch(() => []);
    }
    reply({
      matches: filterFileMatches(files, query),
      requestId,
      type: "file_complete_response",
    });
  }

  // ─────────────────────────── User bash (Remote parity) ───────────────────────────

  /** Runs a user "!command" through the Bash tool against the workspace. */
  private async admitted<T>(task: () => Promise<T>, signal?: AbortSignal, actor?: string) {
    const release = await this.turnGate.acquire(
      signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
      actor,
    );
    try {
      return await task();
    } finally {
      release();
    }
  }

  private async runUserBash(
    command: string,
    excludeFromContext: boolean,
    requestId: string,
    actorUserId?: string,
  ): Promise<void> {
    await this.runLockedTask(async () => {
      const handle = await this.ensureHandle();
      await this.ensureSession();
      if (command.length === 0) {
        this.sendCommandResult(requestId, excludeFromContext ? "!!" : "!", false, {
          error: `Enter a Bash command after ${excludeFromContext ? "!!" : "!"}.`,
        });
        return;
      }
      const bashTool = handle.registry.getInstanceOf("Bash", BashTool);
      if (!this.workspace.shellEnabled || bashTool === undefined) {
        this.sendCommandResult(requestId, "!", false, { error: "Bash tool is unavailable" });
        return;
      }
      const display = `${excludeFromContext ? "!!" : "!"}${command}`;
      await this.emitPersist(null, "user_message", {
        text: display,
        userBash: true,
        ...(actorUserId !== undefined && { actorUserId }),
      });
      const controller = new AbortController();
      this.userBashController = controller;
      const toolId = `user-bash_${randomUUID()}`;
      const started = Date.now();
      await this.emitPersist(null, "tool_use", {
        args: { command },
        toolId,
        toolName: "Bash",
      });
      let result: ToolResult;
      try {
        controller.signal.throwIfAborted();
        const executed = await this.sdkSession?.userBash(command, { excludeFromContext });
        if (!executed) throw new Error("Session unavailable");
        result = executed;
      } catch (error) {
        result = { isError: true, output: `Error: ${asErrorString(error)}` };
      }
      this.userBashController = null;
      const elapsed = (Date.now() - started) / 1000;
      const status = controller.signal.aborted
        ? "stopped"
        : (result.isError ?? false)
          ? "failed"
          : "completed";
      await this.emitPersist(null, "tool_result", {
        elapsed,
        isError: result.isError ?? false,
        output: result.output,
        toolId,
        toolName: "Bash",
      });
      await this.saveSnapshot();
      this.sendCommandResult(requestId, excludeFromContext ? "!!" : "!", true, {
        result: { elapsed, isError: result.isError ?? false, status },
      });
    });
  }

  // ─────────────── Subagent command flows (/review, agent-backed commands) ───────────────

  /**
   * Runs a command's prompt in a foreground subagent (Remote prompt-command
   * with `agent` parity): /review uses the built-in read-only reviewer, and
   * registry commands may declare any other named agent.
   */
  private async runCommandSubagent(
    handle: RuntimeHandle,
    turnId: string,
    agentName: string,
    prompt: string,
    displayText: string,
    abortSignal: AbortSignal,
  ): Promise<ToolResult> {
    // Per-turn checker exactly like executeTurn: the subagent's commands go
    // through the same permission and sandbox gates.
    const checker = this.createTurnChecker();
    const tool = handle.registry.get("Agent");
    if (!tool) throw new Error("Agent unavailable");
    const toolId = randomUUID();
    const args = {
      kind: "subagent",
      subagent_type: agentName,
      description: displayText,
      prompt,
      run_in_background: false,
    };
    const started = Date.now();
    this.broadcast({ type: "tool_use", payload: { toolId, toolName: "Agent", args } });
    handle.conv.addUserMessage(displayText);
    const result = await tool.execute(
      {
        cwd: handle.cwd,
        abortSignal,
        toolCallId: toolId,
        permissionChecker: checker,
        onPermissionRequest: this.buildPermissionCallback(checker, turnId),
      },
      args,
    );
    this.broadcast({
      type: "tool_result",
      payload: { toolId, toolName: "Agent", elapsed: (Date.now() - started) / 1000, ...result },
    });
    if (!result.isError && !abortSignal.aborted)
      handle.conv.addAssistantFull(result.output, [], []);
    return result;
  }

  /** Runs a subagent-backed command as its own turn with transcript entries. */
  private async runSubagentCommandFlow(
    agentName: string,
    prompt: string,
    displayText: string,
    commandName: string,
    requestId: string,
    actorUserId?: string,
  ): Promise<void> {
    if (this.isBusy && !this.operation.getStore()?.active) {
      this.sendCommandResult(requestId, commandName, false, {
        error: "A run is already in progress.",
      });
      return;
    }
    const controller = new AbortController();
    this.subagentCommandController = controller;
    await this.runLockedTask(async () => {
      await this.ensureHandle();
      const turnId = randomUUID();
      this.currentTurnId = turnId;
      try {
        await this.emitPersist(turnId, "user_message", {
          text: displayText,
          ...(actorUserId !== undefined && { actorUserId }),
        });
        const result = await this.admitted(
          async () =>
            this.sdkSession?.runHostOperation(async (runtime, signal) =>
              this.runCommandSubagent(
                runtime,
                turnId,
                agentName,
                prompt,
                displayText,
                AbortSignal.any([signal, controller.signal]),
              ),
            ),
          controller.signal,
          actorUserId,
        );
        if (!result) throw new Error("Agent session is unavailable");
        if (result.isError) {
          await this.saveSnapshot();
          throw new Error(result.output);
        }
        await this.saveSnapshot(undefined, {
          text: result.output,
          turnId,
          sequence: this.sequence + 1n,
        });
        this.sendCommandResult(requestId, commandName, true, {
          result: { message: `/${commandName} complete` },
        });
      } catch (error) {
        this.sendCommandResult(requestId, commandName, false, {
          error: asErrorString(error),
        });
      } finally {
        this.subagentCommandController = null;
        this.currentTurnId = null;
      }
    });
  }

  // ─────────────── Generic registry command dispatch (Remote parity) ───────────────

  /** Command context handed to library command handlers (Remote buildCommandContext parity). */
  private buildCommandContext(handle: RuntimeHandle, args: string): CommandContext {
    return {
      args,
      availableThinkingLevels: () =>
        handle.client.getSupportedThinkingLevels?.() ?? getSupportedThinkingLevels(handle.provider),
      cwd: handle.cwd,
      memoryList: () =>
        workspaceCapabilities(this.workspace).memoryEnabled
          ? createMemoryRuntime(this.workDir)
              .list()
              .map((file) => file.name)
          : [],
      model: handle.provider.model,
      permissionMode: () => toYukinoMode(this.workspace.permissionMode),
      thinkingLevel: () =>
        handle.client.getThinkingLevel?.() ?? handle.provider.thinking ?? DEFAULT_THINKING_LEVEL,
      tokenCount: () => [this.lastUsage.inputTokens, this.lastUsage.outputTokens] as const,
      toolCount: () => handle.registry.listTools().length,
    };
  }

  /**
   * Executes library-registry commands the server does not special-case:
   * prompt commands (ultracode, user commands, named workflows, inline
   * skills), direct fork-mode skill invocations, and local commands
   * (RemoteServer.handleSlashCommand generic dispatch parity).
   */
  private async dispatchRegistryCommand(
    handle: RuntimeHandle,
    name: string,
    args: string,
    requestId: string,
    actorUserId?: string,
  ): Promise<void> {
    const command = handle.cmdRegistry.find(name);
    if (command === undefined || !isExecutableCommand(command)) {
      this.sendCommandResult(requestId, name, false, {
        error: `Command /${name} is not supported by the server runtime`,
      });
      return;
    }
    if (command.type === "local") {
      const message = command.handler(this.buildCommandContext(handle, args));
      this.sendCommandResult(requestId, name, true, {
        result: { message, ...(command.markdown === true && { markdown: true }) },
      });
      return;
    }
    if (command.type === "skill_fork") {
      const skill = handle.skillCatalog?.get(name);
      if (skill === undefined) {
        this.sendCommandResult(requestId, name, false, { error: `Unknown skill: ${name}` });
        return;
      }
      await this.runSkillFork(handle, skill, args, requestId);
      return;
    }
    if (command.type === "prompt") {
      const prompt = command.handler(this.buildCommandContext(handle, args));
      const displayText = args.length > 0 ? `/${name} ${args}` : `/${name}`;
      if (command.agent !== undefined) {
        await this.runSubagentCommandFlow(
          command.agent,
          prompt,
          displayText,
          name,
          requestId,
          actorUserId,
        );
        return;
      }
      await this.runTurn({
        displayText,
        input: prompt,
        requestId,
        turnId: randomUUID(),
        ...(actorUserId !== undefined && { actorUserId }),
      });
      return;
    }
    this.sendCommandResult(requestId, name, false, {
      error: `Command /${name} is not supported by the server runtime`,
    });
  }

  /** /workflows — the library workflow-run CLI (Remote handleLocalUICommand parity). */
  private async runWorkflowCommand(
    handle: RuntimeHandle,
    args: string,
    requestId: string,
  ): Promise<void> {
    const service = getWorkflowService(handle.registry);
    if (service === undefined) {
      this.sendCommandResult(requestId, "workflows", false, {
        error: "Workflow service is not initialized",
      });
      return;
    }
    await this.runLockedTask(async () => {
      const turnId = randomUUID();
      const checker = this.createTurnChecker();
      try {
        const session = this.sdkSession;
        if (!session) throw new Error("Agent session is unavailable");
        const message = await this.admitted(() =>
          session.runHostOperation(async (runtime, signal) =>
            service.command(args, {
              cwd: runtime.cwd,
              sessionId: session.sessionId,
              abortSignal: signal,
              onPermissionRequest: this.buildPermissionCallback(checker, turnId),
              permissionChecker: checker,
            }),
          ),
        );
        await this.saveSnapshot();
        this.sendCommandResult(requestId, "workflows", true, { result: { message } });
      } catch (error) {
        this.sendCommandResult(requestId, "workflows", false, {
          error: asErrorString(error),
        });
      }
    });
  }

  // ─────────────────────────── Rewind (Remote parity) ───────────────────────────

  /** Sends the rewind checkpoint list for the browser picker. */
  async broadcastRewindList(): Promise<void> {
    const snapshots = await this.git.listSnapshots(this.workDir);
    if (snapshots.length === 0) {
      this.broadcast({ snapshots: [], type: "rewind_list" });
      return;
    }
    const points = await this.loadRewindPoints();
    const withConversation = new Set(points.map((point) => point.sha));
    this.broadcast({
      snapshots: snapshots.map((snapshot) => ({
        conversation: withConversation.has(snapshot.sha),
        date: snapshot.date,
        message: snapshot.message,
        sha: snapshot.sha,
      })),
      type: "rewind_list",
    });
  }

  /** Restores code and/or conversation to a checkpoint (Remote /rewind parity). */
  async handleRewindAction(
    sha: string,
    action: "code_and_conversation" | "conversation_only" | "code_only",
    requestId: string,
  ): Promise<void> {
    if (this.isBusy && !this.operation.getStore()?.active) {
      this.sendCommandResult(requestId, "rewind", false, {
        error: "Cannot rewind while a run is in progress.",
      });
      return;
    }
    await this.runLockedTask(async () => {
      await this.ensureHandle();
      const session = this.sdkSession;
      const points = await this.loadRewindPoints();
      const point = points.find((p) => p.sha === sha);
      if (action !== "code_only" && !point) {
        this.sendCommandResult(requestId, "rewind", false, {
          error: "No conversation checkpoint exists for this snapshot.",
        });
        return;
      }
      if (!session) throw new Error("Session unavailable");
      let undo: string | undefined;
      try {
        if (action !== "conversation_only") {
          const list = await this.git.listSnapshots(this.workDir);
          if (!list.some((item) => item.sha === sha)) throw new Error("Unknown snapshot");
          undo = (await this.git.snapshot(this.workDir, "Before rewind")) ?? list[0]?.sha;
          if (!(await this.git.rewindTo(this.workDir, sha))) throw new Error("Rewind failed");
        }
        if (point && action !== "code_only") {
          try {
            await session.newSession({ persist: false });
          } finally {
            await this.adoptSessionRuntime();
          }
          await session.runHostOperation(async (runtime) => {
            runtime.conv.appendMessages(point.messages);
            for (const name of point.activeSkills) {
              const skill = runtime.skillCatalog?.get(name);
              if (skill) runtime.activeSkills.set(name, skill.body);
            }
            this.restoreState(runtime, point.state);
          });
          this.syncHandleChecker();
          await this.reloadMcpServersLocked();
          const data = {
            activeSkills: point.activeSkills,
            context: { version: 2, messages: point.messages },
            runtimeMetadata: {
              ...point.state,
              rewoundTo: sha,
              rewindPoints: serializeRewindPoints(
                points.filter((p) => p.sequence <= point.sequence),
              ),
            },
          };
          await this.stores.sessions.rewind(this.sessionId, point.sequence, data);
          this.sequence = point.sequence;
          this.lastUsage = { inputTokens: 0, outputTokens: 0 };
          this.contextReminders = [];
          this.broadcast({
            highWatermark: point.sequence.toString(),
            sessionId: this.sessionId,
            type: "session_replaced",
          });
        }
      } catch (error) {
        const failed = undo && !(await this.git.rewindTo(this.workDir, undo));
        this.sendCommandResult(requestId, "rewind", false, {
          error: failed ? "File rollback failed, recovery snapshot " + undo : asErrorString(error),
        });
        void this.dispose();
        return;
      }
      if (undo) this.broadcast({ paths: [], revision: sha, type: "files_changed" });
      this.sendCommandResult(requestId, "rewind", true, {
        result: { action, rewoundTo: sha },
      });
    });
  }

  // ─────────────────────────── Skill fork (Remote parity) ───────────────────────────

  /** Runs a fork-mode skill in an isolated subagent (Remote handleSkillFork parity). */
  private async runSkillFork(
    handle: RuntimeHandle,
    skill: Skill,
    args: string,
    requestId: string,
  ): Promise<void> {
    await this.runLockedTask(async () => {
      await this.runSkillForkLocked(handle, skill, args, requestId);
    });
  }

  private async runSkillForkLocked(
    handle: RuntimeHandle,
    skill: Skill,
    args: string,
    requestId: string,
  ): Promise<void> {
    const controller = new AbortController();
    this.forkController = controller;
    this.broadcast({
      payload: { message: `Running skill "${skill.meta.name}" in fork mode…`, phase: "skill_fork" },
      type: "agent_status",
    });
    try {
      const forkHost: SkillForkHost = {
        activateSkill: (name, body) => {
          handle.activeSkills.set(name, body);
        },
        runSubagent: (prompt, abortSignal, context) =>
          spawnSubagent(
            {
              description: skill.meta.description,
              name: skill.meta.name,
              ...(skill.meta.model !== undefined && { model: skill.meta.model }),
            },
            prompt,
            handle.client,
            handle.registry,
            handle.provider,
            handle.cwd,
            undefined,
            (event) => {
              this.forwardSubagentSink(`fork-skill-${skill.meta.name}`, event);
            },
            undefined,
            context?.permissionChecker?.forCwd(handle.cwd) ?? handle.checker.forCwd(handle.cwd),
            {
              abortSignal: abortSignal ?? controller.signal,
              background: false,
              persist: false,
              onPermissionRequest:
                context?.onPermissionRequest ??
                this.buildPermissionCallback(handle.checker, this.currentTurnId),
            },
          ),
        snapshotParentMessages: (count: number) => {
          const messages = handle.conv.getMessages();
          return messages
            .slice(-count)
            .map((message) => `[${message.role}] ${contentToText(message.content)}`)
            .join("\n");
        },
      };
      const result = await this.admitted(
        async () =>
          this.sdkSession?.runHostOperation(async (_runtime, signal) =>
            runFork(skill, args, forkHost, AbortSignal.any([signal, controller.signal])),
          ),
        controller.signal,
      );
      if (result === undefined) throw new Error("Agent session is unavailable");
      await this.saveSnapshot(undefined, {
        text: result,
        turnId: this.currentTurnId ?? randomUUID(),
        sequence: this.sequence + 1n,
      });
      this.sendCommandResult(requestId, "skill", true, {
        result: { forked: skill.meta.name },
      });
    } catch (error) {
      this.sendCommandResult(requestId, "skill", false, {
        error: `Skill fork error: ${asErrorString(error)}`,
      });
    } finally {
      this.forkController = null;
    }
  }

  /** Maps a subagent progress event onto the activity broadcast state. */
  private forwardSubagentSink(toolCallId: string, event: SubagentProgressEvent): void {
    switch (event.type) {
      case "tool_use":
        this.handleSubagentEvent({
          background: false,
          role: "fork",
          toolCallId,
          toolId: event.toolId,
          toolName: event.toolName,
          type: "tool_use",
        });
        break;
      case "tool_result":
        this.handleSubagentEvent({
          background: false,
          role: "fork",
          toolCallId,
          toolId: event.toolId,
          type: "tool_result",
        });
        break;
      case "turn_complete":
        this.handleSubagentEvent({
          background: false,
          role: "fork",
          toolCallId,
          type: "turn_complete",
        });
        break;
      default:
        break;
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise !== undefined) return this.disposePromise;
    this.disposing = true;
    this.lifetime.abort();
    this.disposePromise = this.disposeResources();
    return this.disposePromise;
  }

  private async disposeResources(): Promise<void> {
    this.runCanceled = true;
    this.followUps = [];
    if (this.wakeupTimer !== null) {
      clearInterval(this.wakeupTimer);
      this.wakeupTimer = null;
    }
    if (this.teammateTimer !== null) {
      clearInterval(this.teammateTimer);
      this.teammateTimer = null;
    }
    if (this.unsubscribeTasks !== null) {
      this.unsubscribeTasks();
      this.unsubscribeTasks = null;
    }
    this.planDecision?.("deny");
    this.modelListController?.abort();
    this.subagentCommandController?.abort();
    this.forkController?.abort();
    this.userBashController?.abort();
    this.currentAbort?.abort();
    await this.sdkSession?.abort("all").catch(() => undefined);
    const sessionAtAbort = this.sessionId;
    if (sessionAtAbort.length > 0) {
      await this.broker.cancelSession(sessionAtAbort).catch(() => undefined);
    }

    await this.lock.drain();

    await this.sessionPromise?.catch(() => undefined);
    if (this.sessionId.length > 0) {
      await this.broker.cancelSession(this.sessionId).catch(() => undefined);
    }

    if (this.planApprovalTimer !== null) {
      clearTimeout(this.planApprovalTimer);
      this.planApprovalTimer = null;
    }
    this.modelListController?.abort();
    this.subagentCommandController?.abort();
    this.forkController?.abort();
    this.userBashController?.abort();
    if (this.handlePromise !== undefined) {
      const handle = await this.handlePromise.catch(() => undefined);
      if (handle !== undefined) {
        // Server addition: the library handle disposal does not fire hooks.
        await handle.hookEngine
          ?.fire("shutdown", { event: "shutdown" }, { cwd: handle.cwd })
          .catch(() => undefined);
        // RemoteServer.stop parity: handle.dispose() aborts the in-flight
        // loop, stops background tasks, disposes the team manager (which also
        // unsubscribes its permission listener), disconnects MCP servers, and
        // disposes the registry so LSP servers and other tool-owned child
        // processes do not outlive the workspace.
        await this.sdkSession?.dispose().catch(() => undefined);
      }
    }
    await this.acquiring?.catch(() => undefined);
    if (this.leaseTimer) {
      clearInterval(this.leaseTimer);
      await this.stores.lease?.release(this.workspaceId).catch(() => undefined);
    }
    await this.disposeSandbox().catch(() => undefined);
    this.resolvedHandle = null;
    this.subagentStates.clear();
    for (const connection of this.connections) {
      try {
        connection.close(1001, "runtime disposed");
      } catch {}
    }
    this.connections.clear();
  }

  async resolvePermission(interactionId: string, decision: PermissionDecision): Promise<boolean> {
    this.markActivity();
    const pending = this.broker
      .snapshot(this.sessionId)
      .find((interaction) => interaction.interactionId === interactionId);
    const resolved = await this.broker.resolvePermission(interactionId, decision);
    if (resolved && pending !== undefined) {
      this.broadcast({
        interactionId,
        outcome: decision === "deny" ? "denied" : "allowed",
        sessionId: pending.sessionId,
        type: "interaction_resolved",
      });
    }
    return resolved;
  }

  async resolveQuestion(interactionId: string, answers: QuestionAnswers): Promise<boolean> {
    this.markActivity();
    const pending = this.broker
      .snapshot(this.sessionId)
      .find((interaction) => interaction.interactionId === interactionId);
    const resolved = await this.broker.resolveQuestion(interactionId, answers);
    if (resolved && pending !== undefined) {
      this.broadcast({
        interactionId,
        outcome: "answered",
        sessionId: pending.sessionId,
        type: "interaction_resolved",
      });
    }
    return resolved;
  }

  getCommandCandidates(): CommandCandidate[] {
    // The live registry knows workspace-specific commands (named workflows,
    // wired skills, user commands); fall back to the static default registry
    // until the handle exists.
    return buildCommandCandidates(this.resolvedHandle?.cmdRegistry);
  }

  private async startNewSession(): Promise<string> {
    const session = await this.stores.sessions.createAndSetCurrent(this.workspaceId);
    this.workspace = { ...this.workspace, currentSessionId: session.id };
    this.sessionId = session.id;
    this.sequence = session.lastEventSequence;
    this.sessionPromise = Promise.resolve(session.id);
    return session.id;
  }

  private sendCommandResult(
    requestId: string,
    command: string,
    supported: boolean,
    detail: { result?: unknown; error?: string },
  ): void {
    this.broadcast({
      command,
      requestId,
      supported,
      type: "command_result",
      ...(detail.result !== undefined && { result: detail.result }),
      ...(detail.error !== undefined && { error: detail.error }),
    });
  }

  async handleCommand(input: string, requestId: string, actorUserId?: string): Promise<void> {
    if (!this.operation.getStore()?.active)
      return this.runLockedTask(() => this.handleCommand(input, requestId, actorUserId));
    const parsed = parseCommand(input);
    if (parsed === null) {
      this.sendCommandResult(requestId, input, false, {
        error: "Not a command",
      });
      return;
    }
    const { args } = parsed;
    const name = parsed.name.toLowerCase();
    if (name === "help") {
      this.sendCommandResult(requestId, name, true, {
        result: this.getCommandCandidates(),
      });
      return;
    }

    const handle = await this.ensureHandle();

    // Generic library-registry dispatch (RemoteServer.handleSlashCommand
    // parity): ultracode, user commands, named workflow commands, and direct
    // skill invocations execute from the handle's registry.
    if (!SERVER_SUPPORTED_COMMANDS.has(name)) {
      await this.dispatchRegistryCommand(handle, name, args, requestId, actorUserId);
      return;
    }

    if (name === "skill") {
      await this.runSkillCommand(handle, args, requestId, actorUserId);
      return;
    }
    if (name === "skills") {
      if (args.trim() === "reload") this.reloadSkills(handle);
      this.sendCommandResult(requestId, name, true, {
        result: handle.skillCatalog?.list() ?? [],
      });
      return;
    }
    if (name === "memory") {
      // Remote buildMemoryStatus parity: `/memory clear` wipes the workspace
      // memory store; the listing reports the auto-memory switch alongside.
      if (args.trim().toLowerCase() === "clear") {
        createMemoryRuntime(this.workDir).clear();
        this.sendCommandResult(requestId, name, true, {
          result: { cleared: true, message: "All memories cleared." },
        });
        return;
      }
      this.sendCommandResult(requestId, name, true, {
        result: {
          autoMemory: workspaceCapabilities(this.workspace).memoryEnabled ? "enabled" : "disabled",
          memories: createMemoryRuntime(this.workDir)
            .list()
            .map((file) => ({
              description: file.description,
              name: file.name,
              type: file.type,
            })),
        },
      });
      return;
    }
    if (name === "mcp") {
      if (args.trim().toLowerCase() === "reload") {
        const summary = await this.reloadMcpServers();
        this.sendCommandResult(requestId, name, true, { result: summary });
        return;
      }
      this.sendCommandResult(requestId, name, true, {
        result: {
          connected: handle.mcpManager?.connectedServers() ?? [],
          tools: countMcpTools(handle.registry),
        },
      });
      return;
    }
    if (name === "status") {
      this.sendCommandResult(requestId, name, true, {
        result: {
          contextTokens: currentContextTokens(handle.conv),
          contextWindow: handle.contextWindow,
          cwd: handle.cwd,
          mcpServers: handle.mcpManager?.connectedServers().length ?? 0,
          mcpTools: countMcpTools(handle.registry),
          memories: workspaceCapabilities(this.workspace).memoryEnabled
            ? createMemoryRuntime(this.workDir).list().length
            : "disabled",
          model: handle.provider.model,
          permissionMode: this.workspace.permissionMode,
          sandbox: handle.checker.sandboxEnabled
            ? this.workspace.sandboxAutoAllow
              ? "ON + auto-allow"
              : "ON + manual"
            : "OFF",
          sessionId: this.sessionId,
          skills: handle.skillCatalog?.list().length ?? 0,
          thinkingLevel: handle.client.getThinkingLevel?.() ?? handle.provider.thinking ?? null,
          tokens: this.lastUsage,
          toolCount: handle.registry.listTools().length,
        },
      });
      return;
    }
    if (name === "goal") {
      if (handle.goalManager === undefined) {
        this.sendCommandResult(requestId, name, false, { error: "Goal tracking is unavailable" });
        return;
      }
      const result = handleGoalCommand(handle.goalManager, args);
      await this.saveSnapshot();
      this.sendCommandResult(requestId, name, result.isError !== true, {
        ...(result.isError === true
          ? { error: result.message }
          : { result: { message: result.message } }),
      });
      if (result.prompt !== undefined) {
        await this.runTurn({
          input: result.prompt,
          requestId: randomUUID(),
          turnId: randomUUID(),
          ...(actorUserId !== undefined && { actorUserId }),
        });
      }
      return;
    }
    if (name === "plan") {
      const planPath = await this.enterPlanMode();
      this.sendCommandResult(requestId, name, true, {
        result: {
          message: `Entered plan mode (read-only). Plan file: ${planPath}`,
          planPath,
        },
      });
      if (args.trim().length > 0) {
        await this.runTurn({
          input: args.trim(),
          requestId: randomUUID(),
          turnId: randomUUID(),
          ...(actorUserId !== undefined && { actorUserId }),
        });
      }
      return;
    }
    if (name === "model") {
      if (args.trim().length > 0) {
        await this.applyModel(args.trim(), requestId);
      } else {
        await this.broadcastModelList();
        this.sendCommandResult(requestId, name, true, {
          result: { hint: "model picker broadcast" },
        });
      }
      return;
    }
    if (name === "thinking") {
      if (args.trim().length > 0) {
        await this.applyThinkingLevel(args.trim(), requestId);
      } else {
        await this.broadcastThinkingForm();
        this.sendCommandResult(requestId, name, true, {
          result: { hint: "thinking picker broadcast" },
        });
      }
      return;
    }
    if (name === "sandbox") {
      await this.handleSandboxCommand(args, requestId);
      return;
    }
    if (name === "worktree") {
      const worktrees = await this.git.listWorktrees(handle.cwd);
      this.sendCommandResult(requestId, name, true, { result: { worktrees } });
      return;
    }
    if (name === "workflows") {
      await this.runWorkflowCommand(handle, args, requestId);
      return;
    }
    if (name === "review") {
      const displayText = args.trim().length > 0 ? `/review ${args.trim()}` : "/review";
      await this.runSubagentCommandFlow(
        REVIEW_AGENT_NAME,
        buildReviewPrompt(args),
        displayText,
        "review",
        requestId,
        actorUserId,
      );
      return;
    }
    if (name === "clear") {
      await this.runLockedTask(async () => {
        // Remote /clear parity: stop background work before rotating the
        // session so no task or teammate keeps running (and notifying) into
        // the new session.
        await Promise.allSettled([
          handle.backgroundTaskManager.stopAll(),
          handle.teamManager.stopAll(),
        ]);
        try {
          await this.sdkSession?.newSession({ persist: false });
          this.planFilePath = "";
        } finally {
          await this.adoptSessionRuntime();
        }
        this.lastUsage = { inputTokens: 0, outputTokens: 0 };
        await this.reloadMcpServersLocked();
        this.subagentStates.clear();
        this.broadcast({ action: "state", payload: { list: [] }, type: "subagent" });
        try {
          await this.startNewSession();
        } catch (error) {
          void this.dispose();
          throw error;
        }
        // Remote clearConversation parity: plan state rotates with the session.
        this.planFilePath = "";
        this.hasExitedPlanMode = false;
        this.planApprovalPending = false;
        this.pendingPlanExecution = null;
        this.contextReminders = [];
        if (this.planApprovalTimer !== null) {
          clearTimeout(this.planApprovalTimer);
          this.planApprovalTimer = null;
        }
      });
      this.sendCommandResult(requestId, name, true, {
        result: { sessionId: this.sessionId },
      });
      for (const connection of this.connections) {
        await this.ready(connection);
      }
      this.broadcast({
        sessionId: this.sessionId,
        status: "idle",
        type: "runtime_status",
      });
      return;
    }
    if (name === "compact") {
      await this.runLockedTask(async () => {
        try {
          const result = await this.admitted(
            async () => this.sdkSession?.compact(args),
            undefined,
            actorUserId,
          );
          if (!result) throw new Error("Agent session is unavailable");
          await this.saveSnapshot();
          this.sendCommandResult(requestId, name, true, {
            result: { compacted: result.compacted, message: result.message },
          });
        } catch (error) {
          this.sendCommandResult(requestId, name, false, {
            error: asErrorString(error),
          });
        }
      });
      return;
    }
    if (name === "rewind") {
      await this.runRewindCommand(args, requestId);
      return;
    }
  }

  private reloadSkills(handle: RuntimeHandle) {
    if (!handle.skillCatalog) return;
    handle.skillCatalog.reload();
    wireSkillsToRegistry(handle.skillCatalog, handle.cmdRegistry, {
      activateSkill: (name, body) => handle.activeSkills.set(name, body),
    });
  }
  private async runSkillCommand(
    handle: RuntimeHandle,
    args: string,
    requestId: string,
    actorUserId?: string,
  ): Promise<void> {
    const trimmed = args.trim();
    if (trimmed === "reload") {
      this.reloadSkills(handle);
      this.sendCommandResult(requestId, "skill", true, {
        result: handle.skillCatalog?.list() ?? [],
      });
      return;
    }
    const [skillName = "", ...rest] = trimmed.split(/\s+/u);
    const skill = handle.skillCatalog?.get(skillName);
    if (skill === undefined) {
      this.sendCommandResult(requestId, "skill", false, {
        error: `Unknown skill: ${skillName}`,
      });
      return;
    }
    // Fork-mode skills run in an isolated subagent (Remote parity); inline
    // skills expand into a prompt for the main conversation.
    if (skill.meta.mode === "fork") {
      await this.runSkillFork(handle, skill, rest.join(" "), requestId);
      return;
    }
    const prompt = runInline(skill, rest.join(" "), {
      activateSkill: (activatedName, body) => handle.activeSkills.set(activatedName, body),
    });
    this.sendCommandResult(requestId, "skill", true, {
      result: { activated: skillName },
    });
    await this.runTurn({
      input: prompt,
      requestId,
      turnId: randomUUID(),
      ...(actorUserId && { actorUserId }),
    });
  }

  private async runRewindCommand(args: string, requestId: string): Promise<void> {
    const sha = args.trim();
    if (sha.length === 0) {
      // Remote parity: the structured snapshot list drives the browser picker;
      // the rewind_action message carries the chosen checkpoint back.
      await this.broadcastRewindList();
      this.sendCommandResult(requestId, "rewind", true, {
        result: { hint: "rewind picker broadcast" },
      });
      return;
    }
    await this.handleRewindAction(sha, "code_only", requestId);
  }
}
