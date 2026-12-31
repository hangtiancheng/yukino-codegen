import { randomBytes } from "node:crypto";
import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { WorkspaceLockRegistry } from "../src/agent-runtime/workspace-lock.js";
import { idSchema } from "../src/common/id.schema.js";
import { envSchema } from "../src/config/env.schema.js";
import { createHealthService, createMetricsService } from "../src/observability/index.js";
import {
  createProjectZipStream,
  listProjectDownloadEntries,
} from "../src/project/project-download.js";

it("rejects lossy and out-of-range database IDs", () => {
  expect(idSchema.parse("9223372036854775807")).toBe(9223372036854775807n);
  for (const value of [
    0,
    "01",
    "9223372036854775808",
    9223372036854775808n,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    expect(idSchema.safeParse(value).success).toBe(false);
  }
});

it("requires isolated deployment origins, a 32-byte key and distinct listeners", () => {
  const production = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://localhost/test",
    REDIS_URL: "redis://localhost",
    STORAGE_DRIVER: "minio",
    STORAGE_MINIO_SECRET_KEY: "test",
    STORAGE_MINIO_ACCESS_KEY: "test",
    MCP_SECRET_KEY: randomBytes(32).toString("base64"),
    PREVIEW_PUBLIC_URL: "https://preview.example.net",
    CORS_ALLOWED_ORIGINS: "https://app.example.com",
  };
  expect(envSchema.safeParse(production).success).toBe(true);
  for (const patch of [
    { PREVIEW_PUBLIC_URL: production.CORS_ALLOWED_ORIGINS },
    { PREVIEW_PUBLIC_URL: "invalid" },
    { CORS_ALLOWED_ORIGINS: "*" },
    { MCP_SECRET_KEY: "invalid" },
    { PORT: 3001 },
    { REDIS_URL: undefined },
  ]) {
    expect(envSchema.safeParse({ ...production, ...patch }).success).toBe(false);
  }
});

it("serializes lifecycle changes after failures without losing queued tasks", async () => {
  const locks = new WorkspaceLockRegistry();
  const tasks: number[] = [];
  const first = locks.run("one", async () => {
    tasks.push(1);
    throw new Error("cancelled");
  });
  const second = locks.run("one", async () => {
    tasks.push(2);
    await Promise.resolve();
    tasks.push(3);
  });
  await expect(first).rejects.toThrow("cancelled");
  await Promise.all([
    second,
    locks.run("one", async () => {
      tasks.push(4);
    }),
  ]);
  expect(tasks).toEqual([1, 2, 3, 4]);
});

it("streams ZIPs beyond the high-water mark and skips credentials and links", async () => {
  const root = await mkdtemp(join(tmpdir(), "yukino-download-"));
  try {
    const secret = join(root, ".env.local");
    await writeFile(secret, "private");
    await link(secret, join(root, "alias"));
    await symlink(secret, join(root, "link"));
    await writeFile(join(root, "source.bin"), randomBytes(512 * 1024));
    const entries = await listProjectDownloadEntries(root);
    expect(entries.map((entry) => entry.archivePath)).toEqual(["source.bin"]);
    const bytes = await buffer(await createProjectZipStream(root));
    expect(bytes.length).toBeGreaterThan(500 * 1024);
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    expect(bytes.readUInt32LE(bytes.length - 22)).toBe(0x06054b50);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("distinguishes disabled health probes from successful and failed probes", async () => {
  const service = createHealthService([
    { name: "database", probe: async () => "up" },
    {
      name: "storage",
      probe: async () => {
        throw new Error("offline");
      },
    },
  ]);
  expect(await service.check()).toEqual({
    status: "down",
    checks: { database: "up", storage: "down", redis: "disabled", modelProvider: "disabled" },
  });
});

it("escapes Prometheus labels and terminates the final sample", () => {
  const metrics = createMetricsService();
  metrics.recordAiError({ errorType: 'a"b\nc\\d', modelRole: "agent" });
  const content = metrics.render();
  expect(content).toContain('error_type="a\\"b\\nc\\\\d"');
  expect(content.endsWith("\n")).toBe(true);
});
