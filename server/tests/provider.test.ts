import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProviderConfig } from "../src/agent-runtime/provider.js";
import { envSchema } from "../src/config/env.schema.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function config() {
  const directory = await mkdtemp(join(tmpdir(), "codegen-provider-"));
  directories.push(directory);
  const path = join(directory, "config.yaml");
  await writeFile(
    path,
    JSON.stringify({
      default_provider: 0,
      providers: [
        {
          name: "other",
          protocol: "openai-compat",
          base_url: "https://other.example/v1",
          model: "other",
        },
        {
          name: "ds-openai",
          protocol: "openai-compat",
          base_url: "https://ds.example/v1",
          model: "configured-model",
          api_key: "fixture-key",
          thinking: "high",
          context_window: 1000000,
          max_output_tokens: 64000,
        },
      ],
    }),
  );
  return path;
}
describe("SDK provider configuration", () => {
  it("selects ds-openai by name and keeps its model limits and reasoning settings", async () => {
    const provider = buildProviderConfig(envSchema.parse({ YUKINO_CONFIG_PATH: await config() }));
    expect(provider).toMatchObject({
      name: "ds-openai",
      model: "configured-model",
      api_key: "fixture-key",
      thinking: "high",
      context_window: 1000000,
      max_output_tokens: 64000,
    });
  });
  it("applies explicit environment and workspace overrides", async () => {
    const provider = buildProviderConfig(
      envSchema.parse({
        YUKINO_CONFIG_PATH: await config(),
        AI_MODEL: "env-model",
        AI_MAX_OUTPUT_TOKENS: 4000,
        AI_API_KEY: "env-key",
      }),
      "workspace-model",
      "low",
    );
    expect(provider).toMatchObject({
      model: "workspace-model",
      thinking: "low",
      max_output_tokens: 4000,
      api_key: "env-key",
    });
  });
  it("supports a complete environment provider without reading a config file", () => {
    expect(
      buildProviderConfig(
        envSchema.parse({
          YUKINO_CONFIG_PATH: "/missing/config.yaml",
          AI_BASE_URL: "https://env.example/v1",
          AI_MODEL: "env-model",
          AI_API_KEY: "env-key",
        }),
      ),
    ).toMatchObject({ base_url: "https://env.example/v1", model: "env-model", api_key: "env-key" });
  });
  it("reports missing named providers rather than silently choosing a different one", async () => {
    const env = envSchema.parse({ YUKINO_CONFIG_PATH: await config(), AI_PROVIDER: "missing" });
    expect(() => buildProviderConfig(env)).toThrow('Configure provider "missing"');
  });
  it("validates CodeMode settings", () => {
    expect(envSchema.parse({}).AI_CODE_MODE).toBe("on");
    expect(envSchema.safeParse({ AI_CODE_MODE: "invalid" }).success).toBe(false);
    expect(envSchema.safeParse({ AI_CODE_MODE_INLINE_BUDGET: -1 }).success).toBe(false);
  });
});
