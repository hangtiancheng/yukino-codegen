import { z } from "zod";

const apiBaseUrlSchema = z
  .string()
  .refine((value) => {
    if (/[\\?#\s]/u.test(value) || value.startsWith("//")) return false;
    if (value.startsWith("/")) return true;
    if (!/^https?:\/\//iu.test(value) || !URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password;
  }, "VITE_API_BASE_URL must be a root-relative path or an HTTP(S) URL without credentials, query or fragment")
  .default("/api");

export const runtimeEnvSchema = z.object({
  VITE_API_BASE_URL: apiBaseUrlSchema,
});

export type RuntimeEnv = z.infer<typeof runtimeEnvSchema>;

export function parseRuntimeEnv(
  source: Readonly<Record<string, unknown>>,
): RuntimeEnv {
  return runtimeEnvSchema.parse(source);
}
