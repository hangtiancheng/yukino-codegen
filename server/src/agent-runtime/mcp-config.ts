import { type MCPServerConfig, MCPServerConfigSchema } from "@yukino.js/yukino/mcp";
import { z } from "zod";
import type { AgentMcpTransport } from "../generated/prisma/enums.js";
import type { AgentMcpServerModel } from "../generated/prisma/models/AgentMcpServer.js";
import { decryptStringMap, encryptStringMap } from "./mcp-crypto.js";
import type { CreateMcpInput, UpdateMcpInput } from "./stores.js";

const stringMapSchema = z.record(z.string().min(1), z.string());

export const mcpTransportSchema = z.enum(["stdio", "http", "sse"]);
export const UNSUPPORTED_MCP_SSE =
  "The current Yukino SDK no longer supports legacy SSE endpoints. Use a Streamable HTTP endpoint.";

export const mcpServerCreateSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-zA-Z0-9._-]+$/u),
    transport: mcpTransportSchema,
    command: z.string().min(1).max(1024).optional(),
    args: z.array(z.string().max(1024)).max(64).optional(),
    url: z.url().max(2048).optional(),
    headers: stringMapSchema.optional(),
    env: stringMapSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const { enabled: _, ...endpoint } = value;
    if (
      !MCPServerConfigSchema.safeParse(endpoint).success ||
      (value.url && !/^https?:\/\//iu.test(value.url))
    )
      ctx.addIssue({
        code: "custom",
        path: [value.transport === "stdio" ? "command" : "url"],
        message:
          value.transport === "sse"
            ? UNSUPPORTED_MCP_SSE
            : "Expected exactly one matching MCP endpoint",
      });
  });

export const mcpServerUpdateSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-zA-Z0-9._-]+$/u)
      .optional(),
    transport: mcpTransportSchema.optional(),
    command: z.string().min(1).max(1024).nullable().optional(),
    args: z.array(z.string().max(1024)).max(64).nullable().optional(),
    url: z.url().max(2048).nullable().optional(),
    headers: stringMapSchema.nullable().optional(),
    env: stringMapSchema.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "No fields to update",
  });

export type McpServerCreateInput = z.infer<typeof mcpServerCreateSchema>;
export type McpServerUpdateInput = z.infer<typeof mcpServerUpdateSchema>;

const dbTransport = (transport: z.infer<typeof mcpTransportSchema>): AgentMcpTransport =>
  transport === "stdio" ? "STDIO" : transport === "http" ? "HTTP" : "SSE";

const wireTransport = (transport: AgentMcpServerModel["transport"]): "stdio" | "http" | "sse" =>
  transport === "STDIO" ? "stdio" : transport === "HTTP" ? "http" : "sse";

export const toMcpCreateData = (
  workspaceId: bigint,
  input: McpServerCreateInput,
): CreateMcpInput => ({
  args: input.args ?? null,
  command: input.command ?? null,
  enabled: input.enabled ?? true,
  encryptedEnv: encryptStringMap(input.env),
  encryptedHeaders: encryptStringMap(input.headers),
  name: input.name,
  transport: dbTransport(input.transport),
  url: input.url ?? null,
  workspaceId,
});

export const toMcpUpdateData = (input: McpServerUpdateInput): UpdateMcpInput => ({
  ...(input.name !== undefined && { name: input.name }),
  ...(input.transport !== undefined && {
    transport: dbTransport(input.transport),
  }),
  ...(input.command !== undefined && { command: input.command }),
  ...(input.args !== undefined && { args: input.args }),
  ...(input.url !== undefined && { url: input.url }),
  ...(input.headers !== undefined && {
    encryptedHeaders: input.headers === null ? null : encryptStringMap(input.headers),
  }),
  ...(input.env !== undefined && {
    encryptedEnv: input.env === null ? null : encryptStringMap(input.env),
  }),
  ...(input.enabled !== undefined && { enabled: input.enabled }),
});

export const toMcpVo = (row: AgentMcpServerModel) => ({
  id: row.id,
  name: row.name,
  transport: wireTransport(row.transport),
  command: row.command,
  args: (row.args as string[] | null) ?? [],
  url: row.url,
  hasHeaders: row.encryptedHeaders !== null,
  hasEnv: row.encryptedEnv !== null,
  enabled: row.enabled,
  status: row.status,
  statusMessage: row.statusMessage,
  lastCheckedTime: row.lastCheckedTime,
});

export const toYukinoMcpConfig = (row: AgentMcpServerModel): MCPServerConfig | null => {
  const transport = wireTransport(row.transport);
  if (transport === "sse") return null;
  const headers = decryptStringMap(row.encryptedHeaders);
  const environment = decryptStringMap(row.encryptedEnv);
  const config = {
    name: row.name,
    transport,
    expand_env: false,
    inherit_env: false,
    ...(row.command !== null && { command: row.command }),
    ...(Array.isArray(row.args) && { args: row.args as string[] }),
    ...(row.url !== null && { url: row.url }),
    ...(headers !== undefined && { headers }),
    ...(environment !== undefined && { env: environment }),
  };
  return MCPServerConfigSchema.safeParse(config).success &&
    (!config.url || /^https?:\/\//iu.test(config.url))
    ? config
    : null;
};
