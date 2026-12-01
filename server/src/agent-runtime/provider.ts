import { loadConfig, type ProviderConfig, type ThinkingLevel } from "@yukino.js/yukino";
import type { Env } from "../config/index.js";

export const buildProviderConfig = (
  env: Env,
  modelOverride?: string | null,
  thinkingLevel?: string | null,
): ProviderConfig => {
  const explicit = env.AI_BASE_URL && env.AI_MODEL;
  const configured = explicit
    ? undefined
    : loadConfig(env.YUKINO_CONFIG_PATH, { allowEmptyProviders: true }).providers.find(
        (provider) => provider.name === env.AI_PROVIDER,
      );
  const base_url = env.AI_BASE_URL ?? configured?.base_url;
  const model = modelOverride || env.AI_MODEL || configured?.model;
  if (!base_url || !model) {
    throw new Error(
      `Configure provider "${env.AI_PROVIDER}" in ~/.yukino/config.yaml or set AI_BASE_URL and AI_MODEL`,
    );
  }
  return {
    ...configured,
    name: configured?.name ?? env.AI_PROVIDER,
    base_url,
    model,
    protocol: env.AI_PROTOCOL ?? configured?.protocol ?? "openai-compat",
    ...(env.AI_API_KEY !== undefined && { api_key: env.AI_API_KEY }),
    ...(env.AI_CONTEXT_WINDOW !== undefined && { context_window: env.AI_CONTEXT_WINDOW }),
    ...(env.AI_MAX_OUTPUT_TOKENS !== undefined && { max_output_tokens: env.AI_MAX_OUTPUT_TOKENS }),
    ...(thinkingLevel && { thinking: thinkingLevel as ThinkingLevel }),
  };
};
