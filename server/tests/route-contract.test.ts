import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createApp } from "../src/app.js";

it("documents every mounted HTTP method and path, including WebSocket upgrades", async () => {
  // Route registration only. No handler runs and no infrastructure is opened.
  const { app } = createApp({} as Parameters<typeof createApp>[0]);
  const registered = new Set(
    app.routes
      .filter((route) => route.method !== "ALL")
      .map((route) => route.method + " " + route.path.replace(/^\/api(?=\/)/u, "")),
  );
  const contract = await readFile(new URL("../../AGENTS.md", import.meta.url), "utf8");
  const documented = [...contract.matchAll(/^\| `([A-Z]+ \/[^`]+)` \|/gmu)].map(
    ([, entry]) => entry,
  );
  expect(documented.sort()).toEqual([...registered].sort());
});
