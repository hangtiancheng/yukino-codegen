import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  createAgentWorktree,
  removeAgentWorktree,
  type WorktreeResult,
} from "@yukino.js/yukino/worktree";
import { env } from "../config/index.js";

const run = promisify(execFile);

const authorArgs = (): string[] => [
  "-c",
  `user.name=${env.GIT_SNAPSHOT_AUTHOR_NAME}`,
  "-c",
  `user.email=${env.GIT_SNAPSHOT_AUTHOR_EMAIL}`,
];

const git = async (cwd: string, args: string[]): Promise<string> => {
  const { stdout } = await run("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
};

const isGitRepo = (dir: string): boolean => existsSync(join(dir, ".git"));

export type GitSnapshot = Readonly<{
  sha: string;
  message: string;
  date: string;
}>;

export type GitRuntimeApi = Readonly<{
  createWorktree: (slug: string, gitRoot?: string) => Promise<WorktreeResult>;
  ensureRepo: (dir: string) => Promise<boolean>;
  listSnapshots: (dir: string, limit?: number) => Promise<readonly GitSnapshot[]>;
  listWorktrees: (dir: string) => Promise<readonly string[]>;
  removeWorktree: (path: string, branch: string, gitRoot: string) => Promise<void>;
  rewindTo: (dir: string, sha: string) => Promise<boolean>;
  snapshot: (dir: string, message: string) => Promise<string | undefined>;
}>;

export const createGitRuntime = (): GitRuntimeApi => {
  const ensureRepo = async (dir: string): Promise<boolean> => {
    if (!existsSync(dir)) return false;
    if (isGitRepo(dir)) return true;
    try {
      await git(dir, ["init"]);
      await git(dir, [...authorArgs(), "add", "-A"]);
      await git(dir, [
        ...authorArgs(),
        "commit",
        "-m",
        "chore: initial project snapshot",
        "--allow-empty",
      ]);
      return true;
    } catch {
      return false;
    }
  };

  const snapshot = async (dir: string, message: string): Promise<string | undefined> => {
    const first = !isGitRepo(dir);
    if (!(await ensureRepo(dir))) return undefined;
    try {
      await git(dir, [...authorArgs(), "add", "-A"]);
      const status = await git(dir, ["status", "--porcelain"]);
      if (status.length === 0) return first ? git(dir, ["rev-parse", "HEAD"]) : undefined;
      await git(dir, [...authorArgs(), "commit", "-m", message]);
      return git(dir, ["rev-parse", "HEAD"]);
    } catch {
      return undefined;
    }
  };

  const listSnapshots = async (
    dir: string,
    limit = 50,
  ): Promise<ReadonlyArray<{ sha: string; message: string; date: string }>> => {
    if (!isGitRepo(dir)) return [];
    try {
      const log = await git(dir, ["log", `-n${String(limit)}`, "--pretty=format:%H%x1f%s%x1f%cI"]);
      if (log.length === 0) return [];
      return log.split("\n").map((line) => {
        const [sha = "", message = "", date = ""] = line.split("\u001f");
        return { date, message, sha };
      });
    } catch {
      return [];
    }
  };

  const rewindTo = async (dir: string, sha: string): Promise<boolean> => {
    if (!isGitRepo(dir)) return false;
    try {
      if (!/^[0-9a-f]{40,64}$/u.test(sha)) return false;
      await git(dir, ["restore", "--source=" + sha, "--staged", "--worktree", "--", "."]);
      await git(dir, [...authorArgs(), "add", "-A"]);
      await git(dir, [...authorArgs(), "commit", "-m", `chore: rewind to ${sha}`, "--allow-empty"]);
      return true;
    } catch {
      return false;
    }
  };

  /** /worktree parity: raw `git worktree list` lines for the workspace repo. */
  const listWorktrees = async (dir: string): Promise<readonly string[]> => {
    if (!isGitRepo(dir)) return [];
    try {
      const output = await git(dir, ["worktree", "list"]);
      return output.length === 0 ? [] : output.split("\n");
    } catch {
      return [];
    }
  };

  return {
    createWorktree: (slug: string, gitRoot?: string) => createAgentWorktree(slug, gitRoot),
    ensureRepo,
    listSnapshots,
    listWorktrees,
    removeWorktree: (path: string, branch: string, gitRoot: string) =>
      removeAgentWorktree(path, branch, gitRoot),
    rewindTo,
    snapshot,
  };
};

export type GitRuntime = ReturnType<typeof createGitRuntime>;
