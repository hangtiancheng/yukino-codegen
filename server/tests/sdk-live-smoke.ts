import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import WebSocket from "ws";
import { z } from "zod";
import type { AgentServerMessage } from "../src/agent-runtime/protocol.js";

type AgentEventMessage = Extract<AgentServerMessage, { type: "event" }>;

const envelopeSchema = z.object({
  code: z.number(),
  message: z.string(),
  data: z.unknown(),
});
const appIdSchema = z.string().min(1);
const toolUsePayloadSchema = z.looseObject({ toolName: z.string() });
const toolResultPayloadSchema = z.looseObject({ isError: z.boolean() });

const base = process.env.SMOKE_BASE ?? "http://localhost:3000/api";
const account = `sdk_smoke_${Date.now()}`;
const password = `SdkSmoke_${crypto.randomUUID()}`;
let cookie = "";

const post = async (path: string, body: unknown): Promise<unknown> => {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";", 1)[0];
  const json: unknown = await response.json();
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  const envelope = envelopeSchema.parse(json);
  assert.equal(envelope.code, 0, `${path}: ${envelope.message}`);
  return envelope.data;
};

await post("/user/register", {
  userAccount: account,
  userPassword: password,
  checkPassword: password,
});
await post("/user/login", { userAccount: account, userPassword: password });
const appId = appIdSchema.parse(
  await post("/app/add", { initPrompt: "SDK and CodeMode integration smoke" }),
);
const endpoint = new URL(`${base}/app/${appId}/agent/ws`);
endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(endpoint, { headers: { Cookie: cookie } });
const messages: AgentServerMessage[] = [];
// Frames are the server protocol messages; transcript payloads stay unknown and are narrowed below.
socket.on("message", (data) => {
  messages.push(JSON.parse(String(data)) as AgentServerMessage);
});

const isEventOfKind =
  (kind: string) =>
  (message: AgentServerMessage): message is AgentEventMessage =>
    message.type === "event" && message.event.kind === kind;

const waitFor = async (
  predicate: (message: AgentServerMessage) => boolean,
  timeout = 60_000,
): Promise<AgentServerMessage> => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const failure = messages.find((message) => message.type === "error");
    assert.equal(failure, undefined, failure?.message);
    const match = messages.find(predicate);
    if (match) return match;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error("Timed out waiting for agent event");
};

try {
  await waitFor((message) => message.type === "ready");
  socket.send(
    JSON.stringify({
      type: "run",
      requestId: "sdk-live-smoke",
      input:
        'Use the CodeMode tool exactly once. Execute this JavaScript inside CodeMode: return await tools.WriteFile({file_path: "sdk-smoke.txt", content: "SDK_CODEMODE_OK"}); Then reply with only SDK_CODEMODE_OK. Do not use Bash or any other tool. This is an integration test, not an app generation task.',
    }),
  );
  await waitFor(isEventOfKind("loop_complete"));
  await waitFor((message) => message.type === "runtime_status" && message.status === "idle");
  const uses = messages.filter(isEventOfKind("tool_use"));
  assert.ok(
    uses.some((message) => {
      const payload = toolUsePayloadSchema.safeParse(message.event.payload);
      return payload.success && payload.data.toolName === "CodeMode";
    }),
    "Expected a real CodeMode invocation",
  );
  const failures = messages.filter((message) => {
    if (message.type !== "event") return false;
    if (message.event.kind === "error") return true;
    if (message.event.kind !== "tool_result") return false;
    const payload = toolResultPayloadSchema.safeParse(message.event.payload);
    return payload.success && payload.data.isError;
  });
  assert.deepEqual(failures, [], "Unexpected agent/tool error");
  const directory = resolve("tmp/code_output", appId);
  assert.equal(await readFile(resolve(directory, "sdk-smoke.txt"), "utf8"), "SDK_CODEMODE_OK");
  console.log("Live HTTP auth, WebSocket agent, the configured provider and CodeMode write passed");
} finally {
  socket.close();
  await post("/app/delete", { id: appId });
}
