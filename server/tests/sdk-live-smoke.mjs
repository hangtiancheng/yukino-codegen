import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import WebSocket from "ws";

const base = process.env.SMOKE_BASE ?? "http://localhost:3000/api";
const account = `sdk_smoke_${Date.now()}`;
const password = `SdkSmoke_${crypto.randomUUID()}`;
let cookie = "";
async function post(path, body) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";", 1)[0];
  const json = await response.json();
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  assert.equal(json.code, 0, `${path}: ${json.message}`);
  return json.data;
}
await post("/user/register", { userAccount: account, userPassword: password, checkPassword: password });
await post("/user/login", { userAccount: account, userPassword: password });
const appId = await post("/app/add", { initPrompt: "SDK and CodeMode integration smoke" });
const endpoint = new URL(`${base}/app/${appId}/agent/ws`);
endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(endpoint, { headers: { Cookie: cookie } });
const messages = [];
socket.on("message", (data) => messages.push(JSON.parse(String(data))));
const waitFor = async (predicate, timeout = 60_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const failure = messages.find((message) => message.type === "error");
    assert.equal(failure, undefined, failure?.message);
    const match = messages.find(predicate);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for agent event");
};
try {
  await waitFor((message) => message.type === "ready");
  socket.send(JSON.stringify({
    type: "run", requestId: "sdk-live-smoke",
    input: 'Use the CodeMode tool exactly once. Execute this JavaScript inside CodeMode: return await tools.WriteFile({file_path: "sdk-smoke.txt", content: "SDK_CODEMODE_OK"}); Then reply with only SDK_CODEMODE_OK. Do not use Bash or any other tool. This is an integration test, not an app generation task.',
  }));
  await waitFor((message) => message.type === "event" && message.event.kind === "loop_complete");
  await waitFor((message) => message.type === "runtime_status" && message.status === "idle");
  const uses = messages.filter((message) => message.type === "event" && message.event.kind === "tool_use");
  assert.ok(uses.some((message) => message.event.payload.toolName === "CodeMode"), "Expected a real CodeMode invocation");
  const failures = messages.filter((message) => message.type === "event" && (message.event.kind === "error" || (message.event.kind === "tool_result" && message.event.payload.isError)));
  assert.deepEqual(failures, [], "Unexpected agent/tool error");
  const directory = resolve("tmp/code_output", String(appId));
  assert.equal(await readFile(resolve(directory, "sdk-smoke.txt"), "utf8"), "SDK_CODEMODE_OK");
  console.log("Live HTTP auth, WebSocket agent, ds-openai and CodeMode write passed");
} finally {
  socket.close();
  await post("/app/delete", { id: appId });
}
