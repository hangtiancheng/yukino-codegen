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
          context_window: 512000,
          max_output_tokens: 64000,
        },
      ],
    }),
  );
  return path;
}
describe("SDK provider configuration", () => {
  it("selects ds-openai by name and keeps its model limits and reasoning settings", async () => {
    const provider = buildProviderConfig(
      envSchema.parse({ AI_PROVIDER: "ds-openai", YUKINO_CONFIG_PATH: await config() }),
    );
    expect(provider).toMatchObject({
      name: "ds-openai",
      model: "configured-model",
      api_key: "fixture-key",
      thinking: "high",
      context_window: 512000,
      max_output_tokens: 64000,
    });
  });
  it("applies explicit environment and workspace overrides", async () => {
    const provider = buildProviderConfig(
      envSchema.parse({
        YUKINO_CONFIG_PATH: await config(),
        AI_PROVIDER: "ds-openai",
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
      api_key: "env-key",
    });
  });
  it("uses a standalone provider independently of configured credentials", async () => {
    expect(
      buildProviderConfig(
        envSchema.parse({
          YUKINO_CONFIG_PATH: await config(),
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
  it("uses the SDK default provider and rejects endpoint changes without a key", async () => {
    const path = await config();
    const env = envSchema.parse({ YUKINO_CONFIG_PATH: path });
    expect(buildProviderConfig(env).name).toBe("other");
    expect(() => buildProviderConfig({ ...env, AI_BASE_URL: "https://example.com" })).toThrow(
      "AI_API_KEY",
    );
    expect(() => buildProviderConfig(env, null, "arbitrary")).toThrow("thinking");
    expect(
      buildProviderConfig({ ...env, AI_PROVIDER: "ds-openai" }, "new").context_window,
    ).not.toBe(512000);
  });
  it("rejects ambiguous names and invalid deployment endpoints", async () => {
    const path = await config();
    const base = { name: "same", protocol: "openai-compat", model: "one" };
    await writeFile(
      path,
      JSON.stringify({
        providers: ["a", "b"].map((name) => ({ ...base, base_url: `https://${name}.example` })),
      }),
    );
    expect(() =>
      buildProviderConfig(envSchema.parse({ YUKINO_CONFIG_PATH: path, AI_PROVIDER: "same" })),
    ).toThrow("exactly once");
    expect(envSchema.safeParse({ AI_BASE_URL: "file:///local" }).success).toBe(false);
  });
  it("validates the explicit config path", () => {
    expect(() =>
      buildProviderConfig(
        envSchema.parse({
          YUKINO_CONFIG_PATH: "/missing/config.yaml",
          AI_BASE_URL: "https://example.com",
          AI_MODEL: "model",
        }),
      ),
    ).toThrow();
  });
});
