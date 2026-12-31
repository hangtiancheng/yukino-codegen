import { Redis } from "ioredis";
import { buildProviderConfig, createRuntimeManager } from "./agent-runtime/index.js";
import type { AppDependencies } from "./app.js";
import {
  createDatabaseHealthCheck,
  createModelProviderHealthCheck,
  createRedisHealthCheck,
} from "./app-health-checks.js";
import { type AppRepository, createAppRepository, createAppService } from "./app-module/index.js";
import { createDefaultShutdown } from "./app-shutdown.js";
import { createConfiguredStorage } from "./app-storage.js";
import { env } from "./config/index.js";
import { createPrismaClient } from "./database/index.js";
import { createStorageHealthCheck } from "./deployment/index.js";
import { createHealthService, createMetricsService } from "./observability/index.js";
import {
  createInMemoryRateLimitStore,
  createRateLimiter,
  createRedisRateLimitStore,
} from "./rate-limit/index.js";
import { createInMemorySessionStore, createRedisSessionStore } from "./session/index.js";
import { createUserRepository, createUserService } from "./user/index.js";
import { WorkspaceManager } from "./workspace/workspace-manager.js";

const createRedisClient = () =>
  env.REDIS_URL === undefined
    ? undefined
    : new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 5000 });

const createDefaultHealthChecks = (
  db: ReturnType<typeof createPrismaClient>,
  providerConfig: ReturnType<typeof buildProviderConfig>,
  redisClient: Redis | undefined,
  storageHealthProbe: ReturnType<typeof createConfiguredStorage>["healthProbe"],
) => [
  createDatabaseHealthCheck(db),
  ...(env.MODEL_PROVIDER_HEALTH_CHECK_ENABLED
    ? [createModelProviderHealthCheck(providerConfig, env.MODEL_PROVIDER_HEALTH_CHECK_TIMEOUT_MS)]
    : []),
  ...(redisClient ? [createRedisHealthCheck(redisClient)] : []),
  createStorageHealthCheck(storageHealthProbe),
];

export const createDefaultDependencies = (): AppDependencies => {
  const db = createPrismaClient();
  const redisClient = createRedisClient();
  const metricsService = createMetricsService();
  const appRepository: AppRepository = createAppRepository(db);
  const providerConfig = buildProviderConfig(env);
  const { healthProbe: storageHealthProbe } = createConfiguredStorage();
  const runtimeManager = createRuntimeManager({ db, metrics: metricsService });
  const workspaceManager = new WorkspaceManager({ workDirFor: runtimeManager.workDirFor });
  const baseShutdown = createDefaultShutdown({
    database: db,
    ...(redisClient !== undefined && { redisClient }),
  });

  return {
    appService: createAppService(appRepository),
    db,
    healthService: createHealthService(
      createDefaultHealthChecks(db, providerConfig, redisClient, storageHealthProbe),
    ),
    metricsService,
    runtimeManager,
    workspaceManager,
    runLimiter: createRateLimiter(
      redisClient ? createRedisRateLimitStore(redisClient) : createInMemoryRateLimitStore(),
      {
        namespace: "agent",
        maxRequests: env.LLM_RATE_LIMIT,
        windowSeconds: env.LLM_RATE_LIMIT_WINDOW_SECONDS,
      },
    ),
    sessionStore:
      redisClient === undefined
        ? createInMemorySessionStore()
        : createRedisSessionStore(redisClient),
    shutdown: async () => {
      const results = await Promise.allSettled([
        workspaceManager.dispose(),
        runtimeManager.disposeAll(),
      ]);
      await baseShutdown();
      for (const result of results) if (result.status === "rejected") throw result.reason;
    },
    userService: createUserService(createUserRepository(db)),
  };
};
