import { z } from "zod";
import { httpClient } from "@/shared/api/http-client-singleton";
import type { AppId } from "@/shared/schemas";

export const PERMISSION_MODES = [
  "DEFAULT",
  "ACCEPT_EDITS",
  "PLAN",
  "DONT_ASK",
  "BYPASS_PERMISSIONS",
] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const mcpTransports = ["stdio", "http"] as const;
export type McpTransport = (typeof mcpTransports)[number];

const mcpServerSchema = z.object({
  id: z.string(),
  name: z.string(),
  transport: z.enum([...mcpTransports, "sse"]),
  command: z.string().nullable(),
  args: z.array(z.string()).default([]),
  url: z.string().nullable(),
  hasHeaders: z.boolean(),
  hasEnv: z.boolean(),
  enabled: z.boolean(),
  status: z.string(),
  statusMessage: z.string().nullable(),
  lastCheckedTime: z.string().nullable().optional(),
});
export type McpServer = z.infer<typeof mcpServerSchema>;
const mcpServerListSchema = z.array(mcpServerSchema);

const mcpTestResultSchema = z.object({
  connected: z.boolean(),
  toolCount: z.number(),
  error: z.string().optional(),
});
export type McpTestResult = z.infer<typeof mcpTestResultSchema>;

export type McpCreateInput = {
  readonly name: string;
  readonly transport: McpTransport;
  readonly command?: string;
  readonly args?: string[];
  readonly url?: string;
  readonly env?: Record<string, string>;
  readonly headers?: Record<string, string>;
  readonly enabled?: boolean;
};

const settingsSchema = z.object({
  shellEnabled: z.boolean(),
  sandboxAutoAllow: z.boolean(),
  permissionMode: z.enum(PERMISSION_MODES).catch("DEFAULT"),
  sandboxEnabled: z.boolean(),
  memoryEnabled: z.boolean(),
  hooksEnabled: z.boolean(),
  modelOverride: z.string().nullable(),
});
export type AgentSettings = z.infer<typeof settingsSchema>;

export type SettingsPatch = Partial<{
  permissionMode: PermissionMode;
  sandboxEnabled: boolean;
  shellEnabled: boolean;
  sandboxAutoAllow: boolean;
  memoryEnabled: boolean;
  hooksEnabled: boolean;
  modelOverride: string | null;
}>;

const sessionSchema = z.object({
  id: z.string(),
  status: z.string(),
  lastEventSequence: z.string().optional(),
  createTime: z.string().optional(),
  updateTime: z.string().optional(),
  lastActiveTime: z.string().nullable().optional(),
});
export type AgentSession = z.infer<typeof sessionSchema>;
const sessionListSchema = z.array(sessionSchema);

const skillSchema = z.object({
  name: z.string(),
  description: z.string().default(""),
  mode: z.enum(["inline", "fork"]).catch("inline"),
  model: z.string().optional(),
});
export type AgentSkill = z.infer<typeof skillSchema>;
const skillListSchema = z.array(skillSchema);

const memorySchema = z.object({
  name: z.string(),
  description: z.string().default(""),
  type: z.string().default(""),
  path: z.string().default(""),
});
export type AgentMemoryFile = z.infer<typeof memorySchema>;
const memoryListSchema = z.array(memorySchema);

const base = (appId: AppId): string => `app/${appId}/agent`;

export const listMcpServers = (appId: AppId): Promise<McpServer[]> =>
  httpClient.request(
    { method: "GET", url: `${base(appId)}/mcp` },
    mcpServerListSchema,
  );

export const createMcpServer = (
  appId: AppId,
  body: McpCreateInput,
): Promise<McpServer> =>
  httpClient.request(
    { method: "POST", url: `${base(appId)}/mcp`, body },
    mcpServerSchema,
  );

export const deleteMcpServer = (appId: AppId, id: string): Promise<boolean> =>
  httpClient.request(
    { method: "DELETE", url: `${base(appId)}/mcp/${id}` },
    z.boolean(),
  );

export const testMcpServer = (
  appId: AppId,
  id: string,
): Promise<McpTestResult> =>
  httpClient.request(
    { method: "POST", url: `${base(appId)}/mcp/${id}/test` },
    mcpTestResultSchema,
  );

export const getAgentSettings = (appId: AppId): Promise<AgentSettings> =>
  httpClient.request(
    { method: "GET", url: `${base(appId)}/settings` },
    settingsSchema,
  );

export const updateAgentSettings = (
  appId: AppId,
  patch: SettingsPatch,
): Promise<AgentSettings> =>
  httpClient.request(
    { method: "PATCH", url: `${base(appId)}/settings`, body: patch },
    settingsSchema,
  );

export const listAgentSessions = (appId: AppId): Promise<AgentSession[]> =>
  httpClient.request(
    { method: "GET", url: `${base(appId)}/sessions` },
    sessionListSchema,
  );

export const resumeAgentSession = (
  appId: AppId,
  sessionId: string,
): Promise<AgentSession> =>
  httpClient.request(
    { method: "POST", url: `${base(appId)}/sessions/${sessionId}/resume` },
    sessionSchema,
  );

export const listAgentSkills = (appId: AppId): Promise<AgentSkill[]> =>
  httpClient.request(
    { method: "GET", url: `${base(appId)}/skills` },
    skillListSchema,
  );

export const reloadAgentSkills = (appId: AppId): Promise<AgentSkill[]> =>
  httpClient.request(
    { method: "POST", url: `${base(appId)}/skills/reload` },
    skillListSchema,
  );

export const listAgentMemory = (appId: AppId): Promise<AgentMemoryFile[]> =>
  httpClient.request(
    { method: "GET", url: `${base(appId)}/memory` },
    memoryListSchema,
  );

export const clearAgentMemory = (appId: AppId): Promise<boolean> =>
  httpClient.request(
    { method: "DELETE", url: `${base(appId)}/memory` },
    z.boolean(),
  );

export const setMcpEnabled = (appId: AppId, id: string, enabled: boolean) =>
  httpClient.request(
    { method: "PATCH", url: `${base(appId)}/mcp/${id}`, body: { enabled } },
    mcpServerSchema,
  );

export const installAgentSkill = (appId: AppId, source: string) =>
  httpClient.request(
    { method: "POST", url: `${base(appId)}/skills/install`, body: { source } },
    z.object({ ok: z.boolean(), output: z.string() }),
  );

export const hookEvents = [
  "session_start",
  "session_end",
  "turn_start",
  "turn_end",
  "pre_send",
  "post_receive",
  "pre_tool_use",
  "post_tool_use",
  "shutdown",
] as const;
const hookSchema = z.object({
  id: z.uuid(),
  event: z.enum(hookEvents),
  matcher: z.string().nullable(),
  command: z.string(),
  enabled: z.boolean(),
});
export type AgentHook = z.infer<typeof hookSchema>;

export const listHooks = (appId: AppId) =>
  httpClient.request(
    { method: "GET", url: `${base(appId)}/hooks` },
    z.array(hookSchema),
  );

export const saveHook = (
  appId: AppId,
  hook: Omit<AgentHook, "id">,
  id?: string,
) =>
  httpClient.request(
    {
      method: id ? "PATCH" : "POST",
      url: `${base(appId)}/hooks${id ? "/" + id : ""}`,
      body: { ...hook, matcher: hook.matcher ?? (id ? null : undefined) },
    },
    hookSchema,
  );

export const deleteHook = (appId: AppId, id: string) =>
  httpClient.request(
    { method: "DELETE", url: `${base(appId)}/hooks/${id}` },
    z.boolean(),
  );
