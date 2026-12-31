import { resolveInvocationProvider } from "@yukino.js/yukino/bootstrap";
import { isValidThinkingLevel, type ProviderConfig } from "@yukino.js/yukino/config";
import { harnessDefaults } from "../config/harness.js";
import type { Env } from "../config/index.js";

export function buildProviderConfig(
  env: Env,
  modelOverride?: string | null,
  thinkingLevel?: string | null,
): ProviderConfig {
  const { provider } = harnessDefaults(env);
  const standalone = !env.AI_PROVIDER && env.AI_BASE_URL && env.AI_MODEL;
  const configured = standalone ? undefined : provider;
  const base_url = env.AI_BASE_URL ?? configured?.base_url;
  const model = env.AI_MODEL ?? configured?.model;
  if (!base_url || !model) {
    throw new Error(
      `Configure provider "${env.AI_PROVIDER ?? "default"}" in Yukino YAML or set AI_BASE_URL and AI_MODEL`,
    );
  }
  const protocol = env.AI_PROTOCOL ?? configured?.protocol ?? "openai-compat";
  if (
    configured &&
    (configured.base_url !== base_url || configured.protocol !== protocol) &&
    !env.AI_API_KEY
  )
    throw new Error("AI_API_KEY required for endpoint or protocol override");
  if (thinkingLevel != null && !isValidThinkingLevel(thinkingLevel))
    throw new Error("Invalid workspace thinking level");

  const inherited =
    configured?.base_url === base_url && configured.protocol === protocol ? configured : undefined;
  const key = env.AI_API_KEY ?? inherited?.api_key;
  const target: ProviderConfig = {
    ...(inherited?.model === model && inherited),
    name: configured?.name ?? env.AI_PROVIDER ?? "codegen",
    base_url,
    protocol,
    model,
    ...(key !== undefined && { api_key: key }),
    ...(env.AI_CONTEXT_WINDOW !== undefined && { context_window: env.AI_CONTEXT_WINDOW }),
    ...(env.AI_MAX_OUTPUT_TOKENS !== undefined && { max_output_tokens: env.AI_MAX_OUTPUT_TOKENS }),
  };
  // SDK model selection drops capabilities and limits belonging to another model.
  return resolveInvocationProvider([target], 0, {
    ...(modelOverride && { model: modelOverride }),
    ...(thinkingLevel && { thinking: thinkingLevel }),
  });
}
