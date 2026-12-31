import { z } from "zod";

export const aiEnvSchema = z.object({
  YUKINO_CONFIG_PATH: z.string().trim().min(1).optional(),
  AI_PROVIDER: z.string().trim().min(1).optional(),
  AI_API_KEY: z.string().trim().min(1).optional(),
  AI_BASE_URL: z.url({ protocol: /^https?$/u }).optional(),
  AI_CONTEXT_WINDOW: z.coerce.number().int().min(1).optional(),
  AI_MAX_ITERATIONS: z.coerce.number().int().min(0).default(0),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1).optional(),
  AI_MODEL: z.string().trim().min(1).optional(),
  AI_PROTOCOL: z.enum(["anthropic", "openai", "openai-compat"]).optional(),
});
