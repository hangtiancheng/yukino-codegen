import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import WebSocket from "ws";
import { z } from "zod";

const database = process.env.TEST_DATABASE_URL;
if (!database)
  throw new Error("Set TEST_DATABASE_URL to a dedicated, migrated PostgreSQL database");
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: "/dev/null",
  DATABASE_URL: database,
  NODE_ENV: "test",
  BASE_URL: "api",
  AI_MODEL: "offline",
  AI_BASE_URL: "http://127.0.0.1:1",
  MODEL_PROVIDER_HEALTH_CHECK_ENABLED: "false",
  CORS_ALLOWED_ORIGINS: "http://localhost:5173",
  STORAGE_DRIVER: "local",
  LLM_RATE_LIMIT: "1",
});
if (process.env.TEST_REDIS_URL) process.env.REDIS_URL = process.env.TEST_REDIS_URL;
else delete process.env.REDIS_URL;
const { createApp, createDefaultDependencies } = await import("../src/app.js");
const cwd = process.cwd();
const scratch = await mkdtemp(join(tmpdir(), "yukino-integration-"));
process.chdir(scratch);
const deps = createDefaultDependencies();
const { app, injectWebSocket, closeSockets } = createApp(deps);
const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
injectWebSocket(server);
await once(server, "listening");
const address = server.address();
assert(address && typeof address === "object");
const account = "integration_" + randomUUID();
const password = randomUUID();
let cookie = "";
const pendingRoutes = new Set(
  app.routes
    .filter((route) => route.method !== "ALL")
    .map((route) => route.method + " " + route.path),
);
const mark = (method: string, path: string) => {
  for (const route of pendingRoutes) {
    const pattern = new RegExp("^" + route.replace(/:[a-zA-Z]+/gu, "[^/]+") + "$", "u");
    if (pattern.test(method + " /api/" + path.split("?")[0])) pendingRoutes.delete(route);
  }
};
const request = async (
  path: string,
  body?: object,
  status = 200,
  method = body ? "POST" : "GET",
) => {
  const response = await app.request("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json", cookie },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal(response.status, status, path);
  mark(method, path);
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  const result = z
    .object({ code: z.number(), message: z.string(), data: z.unknown().optional() })
    .parse(await response.json());
  assert.equal(result.code === 0, status === 200, path);
  return result.data;
};
const viewerAccount = account + "_viewer";
let viewerId: string | undefined;
let id: bigint | undefined;
let appId: bigint | undefined;
try {
  await request("health");
  for (const path of ["management/health", "management/info", "management/prometheus"]) {
    const response = await app.request("/api/" + path);
    assert.equal(response.status, 200, path);
    mark("GET", path);
  }
  assert.equal(
    (await app.request("/api/health", { headers: { Origin: "https://unlisted.invalid" } })).status,
    403,
  );
  const credentials = { userAccount: account, userPassword: password };
  const registration = { ...credentials, checkPassword: password };
  await request("user/register", credentials, 400);
  await request("user/get/vo?id=1", undefined, 401);
  id = BigInt(z.string().parse(await request("user/register", registration)));
  await request("user/register", registration, 409);
  await request("user/login", { ...credentials, userPassword: "incorrect" }, 400);
  await request("user/login", credentials);
  assert(cookie);
  await request("user/get?id=" + id, undefined, 403);
  await deps.db.user.update({ where: { id }, data: { userRole: "ADMIN" } });
  const admin = await request("user/get?id=" + id);
  assert(admin && typeof admin === "object" && !("userPassword" in admin));
  const viewer = { userAccount: viewerAccount, userPassword: password };
  viewerId = z.string().parse(await request("user/add", viewer));
  await request("user/update", { id: viewerId, username: "Viewer", userRole: "USER" });
  await request("user/get/vo?id=" + viewerId);
  const page = z.object({ total: z.number() });
  assert.equal(
    page.parse(await request("user/list/page/vo", { id: viewerId, userRole: "USER" })).total,
    1,
  );
  appId = BigInt(z.string().parse(await request("app/add", { initPrompt: "offline test" })));
  const appRef = { id: String(appId) };
  const workspace = "app/" + appId + "/workspace/preview";
  const agent = "app/" + appId + "/agent/";
  await request("app/update", { ...appRef, appName: "Integration" });
  await request("app/admin/get/vo?id=" + appId);
  await request("app/admin/list/page/vo", appRef);
  await request("app/my/list/page/vo", appRef);
  await request("chat-history/admin/list/page/vo", { appId: String(appId) });
  await request("chat-history/app/" + appId);
  const root = deps.runtimeManager.workDirFor(appId);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "index.html"), "hello");
  const download = "app/download/" + appId;
  const zip = await app.request("/api/" + download, { headers: { cookie } });
  assert.equal(zip.status, 200);
  assert.equal(Buffer.from(await zip.arrayBuffer()).readUInt32LE(0), 0x04034b50);
  mark("GET", download);
  for (const suffix of [
    "bootstrap",
    "settings",
    "sessions",
    "skills",
    "mcp",
    "subagents",
    "memory",
    "teams",
    "teams/test/tasks",
    "hooks",
  ]) {
    await request(agent + suffix);
  }
  const settings = { memoryEnabled: true, hooksEnabled: true, shellEnabled: true };
  assert.equal(
    z.object({ shellEnabled: z.boolean() }).parse(await request(agent + "settings")).shellEnabled,
    false,
  );
  await request(agent + "settings", settings, 200, "PATCH");
  assert.deepEqual(
    z
      .object({ memoryEnabled: z.boolean(), hooksEnabled: z.boolean(), shellEnabled: z.boolean() })
      .parse(await request(agent + "settings")),
    settings,
  );
  await request(
    agent + "settings",
    { memoryEnabled: false, hooksEnabled: false, shellEnabled: false },
    200,
    "PATCH",
  );
  for (const [kind, payload] of [
    ["hooks", { event: "turn_end", command: "true", enabled: false }],
    ["mcp", { name: "test", transport: "stdio", command: "true", enabled: false }],
  ] as const) {
    const created = z.object({ id: z.uuid() }).parse(await request(agent + kind, payload));
    const item = agent + kind + "/" + created.id;
    await request(item, { enabled: false }, 200, "PATCH");
    await request(item, undefined, 200, "DELETE");
    await request(item, { enabled: true }, 404, "PATCH");
    if (kind === "mcp") await request(item + "/test", {}, 404);
  }
  await request(agent + "memory", undefined, 200, "DELETE");
  await request(agent + "skills/install", { source: "" }, 400);
  await request(agent + "skills/reload", {});
  await request(agent + "sessions/invalid/resume", {}, 400);
  const ownerCookie = cookie;
  cookie = "";
  await request("user/login", viewer);
  const viewerCookie = cookie;
  await request("app/get/vo?id=" + appId, undefined, 403);
  await request(workspace, undefined, 403);
  cookie = ownerCookie;
  await request("app/admin/update", { ...appRef, priority: 99 });
  cookie = viewerCookie;
  assert.equal(page.parse(await request("app/awesome/list/page/vo", appRef)).total, 1);
  await request("app/get/vo?id=" + appId);
  await request(workspace);
  await request(workspace, {}, 403);
  await request(agent + "settings", undefined, 403);
  await request(agent + "settings", settings, 403, "PATCH");
  await request(agent + "skills/install", { source: "test" }, 403);
  await request(agent + "hooks", { event: "turn_end", command: "true" }, 403);
  await request(agent + "mcp", { name: "test", transport: "stdio", command: "true" }, 403);
  await request(agent + "memory", undefined, 403, "DELETE");
  await request("chat-history/app/" + appId, undefined, 403);
  await request(download, undefined, 403);
  await request("app/delete", appRef, 403);
  await request("user/logout", {});
  cookie = viewerCookie;
  await request("user/get/login", undefined, 401);
  cookie = ownerCookie;
  await request("user/delete", { id: viewerId });
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/api/app/${appId}/agent/ws`, {
    headers: { cookie, origin: "http://localhost:5173" },
  });
  const messages = new Set<string>();
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Missing WebSocket responses: " + [...messages])),
      30000,
    );
    timer.unref();
    socket.on("error", reject);
    socket.on("message", (data) => {
      const msg = z
        .object({ type: z.string(), code: z.string().optional() })
        .parse(JSON.parse(data.toString()));
      messages.add(msg.code ?? msg.type);
      if (msg.type === "ready") {
        socket.send(JSON.stringify({ type: "hello", afterSequence: "0" }));
        for (const requestId of ["a", "b"])
          socket.send(JSON.stringify({ type: "run", requestId, input: "/help" }));
      }
      if (
        ["transcript_batch", "command_result", "rate_limited"].every((key) => messages.has(key))
      ) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  await ready;
  mark("GET", agent + "ws");
  const closed = once(socket, "close", { signal: AbortSignal.timeout(10000) });
  await request("app/admin/delete", { id: String(appId) });
  await closed;
  await deps.db.user.update({ where: { id }, data: { userRole: "USER" } });
  await request("user/get?id=" + id, undefined, 403);
  await deps.db.user.update({ where: { id }, data: { isDelete: true } });
  await request("user/get/login", undefined, 401);
  assert.deepEqual([...pendingRoutes], []);
  console.log(
    "All mounted routes, HTTP, session, role, WebSocket replay, rate limit and deletion checks passed",
  );
} finally {
  closeSockets();
  await deps.runtimeManager.disposeAll();
  if (appId) await deps.db.app.deleteMany({ where: { id: appId } });
  if (viewerId)
    await deps.db.user.deleteMany({ where: { id: BigInt(viewerId), userAccount: viewerAccount } });
  if (id) await deps.db.user.deleteMany({ where: { id, userAccount: account } });
  await deps.shutdown?.();
  server.close();
  process.chdir(cwd);
  await rm(scratch, { recursive: true, force: true });
}
