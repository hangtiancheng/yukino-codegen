import type { ProviderConfig } from "@yukino.js/yukino/config";
import { ConversationManager } from "@yukino.js/yukino/conversation";
import { createClient } from "@yukino.js/yukino/llm";
import type { Redis } from "ioredis";
import type { PrismaDatabaseClient } from "./database/index.js";
import type { HealthCheck } from "./observability/index.js";

export const createDatabaseHealthCheck = (db: PrismaDatabaseClient): HealthCheck => ({
  name: "database",
  probe: async () => {
    try {
      await db.$queryRaw`SELECT 1`;
      return "up";
    } catch {
      return "down";
    }
  },
});

export const createRedisHealthCheck = (redisClient: Redis): HealthCheck => ({
  name: "redis",
  probe: async () => {
    try {
      await redisClient.ping();
      return "up";
    } catch {
      return "down";
    }
  },
});

const withTimeout = async (
  operation: (signal: AbortSignal) => Promise<unknown>,
  timeoutMs: number,
): Promise<void> => {
  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () => reject(new Error("Model provider health check timed out")),
      timeoutMs,
    );
  });
  try {
    await Promise.race([operation(controller.signal), timeoutPromise]);
  } finally {
    controller.abort();
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
};

const probeModelProvider = async (
  providerConfig: ProviderConfig,
  signal: AbortSignal,
): Promise<void> => {
  const client = await createClient(
    { ...providerConfig, max_output_tokens: 32 },
    "You are a health probe. Reply with ok.",
  );
  const conversation = new ConversationManager();
  conversation.addUserMessage("Reply with ok.");
  for await (const event of client.stream(conversation, [], signal)) {
    if (event.type === "stream_end" && event.stopReason === "end_turn") return;
  }
  throw new Error("Incomplete provider response");
};

export const createModelProviderHealthCheck = (
  providerConfig: ProviderConfig,
  timeoutMs: number,
): HealthCheck => {
  let active: Promise<"up" | "down"> | undefined;
  const check = async (): Promise<"up" | "down"> => {
    try {
      await withTimeout((signal) => probeModelProvider(providerConfig, signal), timeoutMs);
      return "up";
    } catch {
      return "down";
    }
  };
  return {
    name: "modelProvider",
    probe: () =>
      (active ??= check().finally(() => {
        active = undefined;
      })),
  };
};
