import { expect, it, vi } from "vitest";
import { httpClient } from "@/shared/api/http-client-singleton";
import { listUserPage, updateUserProfile } from "@/shared/api/user-api";
import { agentSequenceSchema } from "@/shared/schemas/agent-protocol";
import { userIdSchema } from "@/shared/schemas/branded-ids";
import { parseRuntimeEnv } from "@/shared/schemas/runtime-env";

it("keeps ID precision and uses the server role enum in mutations and filters", async () => {
  const id = userIdSchema.parse("9223372036854775807");
  const spy = vi.spyOn(httpClient, "request").mockResolvedValue(true);
  try {
    await updateUserProfile({ id, userRole: "admin" });
    await listUserPage({ current: 1, pageSize: 10, id, userRole: "user" });
    expect(spy.mock.calls.map(([options]) => options.body)).toEqual([
      { id, userRole: "ADMIN" },
      { id, current: 1, pageSize: 10, userRole: "USER" },
    ]);
  } finally {
    spy.mockRestore();
  }
});
it("rejects invalid cursor strings before replay and allows zero only as a cursor", () => {
  expect(agentSequenceSchema.parse("0")).toBe("0");
  expect(userIdSchema.safeParse("0").success).toBe(false);
  for (const value of ["-1", "01", "abc", "9223372036854775808"]) {
    expect(agentSequenceSchema.safeParse(value).success).toBe(false);
    expect(userIdSchema.safeParse(value).success).toBe(false);
  }
});
it("requires an HTTP base that can also be used to derive the socket URL", () => {
  expect(parseRuntimeEnv({}).VITE_API_BASE_URL).toBe("/api");
  for (const value of [
    "//example.com",
    "/api?q",
    "https://user@example.com",
    "ws://example.com",
    "https://",
  ]) {
    expect(() => parseRuntimeEnv({ VITE_API_BASE_URL: value })).toThrow();
  }
});
