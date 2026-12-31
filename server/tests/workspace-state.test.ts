import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMORY_DIR_NAME } from "@yukino.js/yukino/memory";
import { projectPath } from "@yukino.js/yukino/storage";
import { SharedTaskStore, teamDir } from "@yukino.js/yukino/teams";
import { afterEach, expect, it } from "vitest";
import { createGitRuntime } from "../src/agent-runtime/git-runtime.js";
import { createMemoryRuntime } from "../src/agent-runtime/memory-runtime.js";
import { listTeamTasks } from "../src/agent-runtime/team-runtime.js";

const dirs: string[] = [];
async function workDir() {
  const dir = await mkdtemp(join(tmpdir(), "workspace-state-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
it("reads the same team store as the harness", async () => {
  const dir = await workDir();
  new SharedTaskStore(teamDir(dir, "research")).write({
    todos: [{ subject: "first", description: "", owner: "", blocks: [], blockedBy: [] }],
  });
  expect(listTeamTasks(dir, "research")).toMatchObject([{ title: "first" }]);
});
it("keeps memory listing and deletion local to each workspace", async () => {
  const a = await workDir(),
    b = await workDir();
  for (const cwd of [a, b]) {
    const dir = projectPath(cwd, MEMORY_DIR_NAME);
    await mkdir(dir, { recursive: true });
    dirs.push(dir);
    await writeFile(join(dir, "note.md"), "Example");
  }
  const memory = createMemoryRuntime(a);
  expect(memory.list()).toHaveLength(1);
  memory.clear();
  expect(memory.list()).toEqual([]);
  expect(createMemoryRuntime(b).list()).toHaveLength(1);
});
it("returns the initial checkpoint and removes later tracked files on rewind", async () => {
  const dir = await workDir();
  const git = createGitRuntime();
  await writeFile(join(dir, "first"), "a");
  const sha = await git.snapshot(dir, "initial");
  if (!sha) throw new Error("no checkpoint");
  await writeFile(join(dir, "later"), "b");
  await git.snapshot(dir, "add");
  expect(await git.rewindTo(dir, sha)).toBe(true);
  await expect(readFile(join(dir, "later"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(dir, "first"), "utf8")).toBe("a");
});
