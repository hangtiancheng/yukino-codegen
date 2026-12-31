import { z } from "zod";
import { aiEnvSchema } from "./ai.schema.js";

const originSchema = z
  .url({ protocol: /^https?$/u })
  .refine(
    (value) => URL.canParse(value) && new URL(value).origin === value,
    "Expected a bare HTTP(S) origin",
  );
const baseEnvSchema = z.object({
  BASE_URL: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/u)
    .default("api"),
  PROMPT_MAX_LENGTH: z.coerce.number().int().min(1).max(50_000).default(4096),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .min(1)
    .default(
      "http://localhost:3000,http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173",
    )
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.union([z.literal("*"), originSchema])).min(1)),
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/u }).optional(),
  MODEL_PROVIDER_HEALTH_CHECK_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  MODEL_PROVIDER_HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().int().min(500).default(5_000),
  MCP_SECRET_KEY: z
    .base64()
    .length(44)
    .refine(
      (v) =>
        Buffer.from(v, "base64").length === 32 && Buffer.from(v, "base64").toString("base64") === v,
    )
    .default("c3dpZnR5LWNvZGVnZW4tZGV2LW1jcC1zZWNyZXQhISE="),
  AGENT_TURN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(2147483647).default(1800000),
  AGENT_WORKSPACE_IDLE_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .default(15 * 60 * 1000),
  AGENT_WS_MAX_MESSAGE_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(512 * 1024),
  AGENT_MAX_CONCURRENT_TURNS: z.coerce.number().int().min(1).default(4),
  AGENT_MAX_CONNECTIONS_PER_WORKSPACE: z.coerce.number().int().min(1).default(8),
  AGENT_TURN_CLAIM_STALE_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .default(30 * 60 * 1000),
  GIT_SNAPSHOT_AUTHOR_NAME: z.string().min(1).default("Yukino Agent"),
  GIT_SNAPSHOT_AUTHOR_EMAIL: z.string().min(1).default("agent@yukino.local"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  STORAGE_DRIVER: z.enum(["local", "minio"]).default("local"),
  STORAGE_LOCAL_PUBLIC_BASE_URL: z.string().min(1).default("http://localhost:3000/storage"),
  STORAGE_LOCAL_ROOT_DIR: z.string().min(1).default("tmp/storage"),
  STORAGE_MINIO_ACCESS_KEY: z.string().min(1).optional(),
  STORAGE_MINIO_BUCKET: z.string().min(1).default("yukino-codegen"),
  STORAGE_MINIO_ENDPOINT: z.string().min(1).default("localhost"),
  STORAGE_MINIO_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
  STORAGE_MINIO_PUBLIC_BASE_URL: z.string().min(1).default("http://localhost:9000/yukino-codegen"),
  STORAGE_MINIO_REGION: z.string().min(1).optional(),
  STORAGE_MINIO_SECRET_KEY: z.string().min(1).optional(),
  STORAGE_MINIO_USE_SSL: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  PREVIEW_PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  PREVIEW_HOST: z.string().min(1).default("127.0.0.1"),
  PREVIEW_PUBLIC_URL: originSchema.optional(),
  WORKSPACE_BUILD_TIMEOUT_MS: z.coerce.number().int().min(1000).max(2147483647).default(300_000),
  LLM_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
  LLM_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),
  REDIS_URL: z.url({ protocol: /^rediss?$/u }).optional(),
  REQUEST_BODY_LIMIT_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(1024 * 1024),
  SESSION_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .default(60 * 60 * 24 * 7),
});

export const envSchema = baseEnvSchema.extend(aiEnvSchema.shape).superRefine((value, ctx) => {
  if (value.PORT === value.PREVIEW_PORT)
    ctx.addIssue({
      code: "custom",
      path: ["PREVIEW_PORT"],
      message: "API and preview ports must differ",
    });
  if (value.NODE_ENV !== "production") return;
  if (value.CORS_ALLOWED_ORIGINS.includes("*")) {
    ctx.addIssue({
      code: "custom",
      message: "CORS_ALLOWED_ORIGINS must not include wildcard origins in production",
      path: ["CORS_ALLOWED_ORIGINS"],
    });
  }
  if (!value.DATABASE_URL)
    ctx.addIssue({
      code: "custom",
      path: ["DATABASE_URL"],
      message: "DATABASE_URL is required in production",
    });
  if (!value.PREVIEW_PUBLIC_URL || value.CORS_ALLOWED_ORIGINS.includes(value.PREVIEW_PUBLIC_URL)) {
    ctx.addIssue({
      code: "custom",
      path: ["PREVIEW_PUBLIC_URL"],
      message: "Use a separate preview origin in production",
    });
  }
  if (value.MCP_SECRET_KEY === "c3dpZnR5LWNvZGVnZW4tZGV2LW1jcC1zZWNyZXQhISE=") {
    ctx.addIssue({
      code: "custom",
      message: "MCP_SECRET_KEY must be overridden in production",
      path: ["MCP_SECRET_KEY"],
    });
  }
  if (value.REDIS_URL === undefined) {
    ctx.addIssue({
      code: "custom",
      message: "REDIS_URL must be configured in production",
      path: ["REDIS_URL"],
    });
  }
  if (value.STORAGE_DRIVER === "local") {
    ctx.addIssue({
      code: "custom",
      message: "STORAGE_DRIVER must not use local storage in production",
      path: ["STORAGE_DRIVER"],
    });
  }
  if (value.STORAGE_MINIO_ACCESS_KEY === undefined) {
    ctx.addIssue({
      code: "custom",
      message: "STORAGE_MINIO_ACCESS_KEY must be configured in production",
      path: ["STORAGE_MINIO_ACCESS_KEY"],
    });
  }
  if (value.STORAGE_MINIO_SECRET_KEY === undefined) {
    ctx.addIssue({
      code: "custom",
      message: "STORAGE_MINIO_SECRET_KEY must be configured in production",
      path: ["STORAGE_MINIO_SECRET_KEY"],
    });
  }
});

export type Env = z.infer<typeof envSchema>;
