import { lstatSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { AT_REF_LINE_RANGE_RE, AT_REF_RE, MAX_AT_REFS } from "@yukino.js/yukino/conversation";
import type { PermissionChecker, PermissionMode } from "@yukino.js/yukino/permissions";
import type { ToolRegistry } from "@yukino.js/yukino/tools";
import type { AgentPermissionMode } from "../generated/prisma/enums.js";
import type { AgentWorkspaceModel } from "../generated/prisma/models/AgentWorkspace.js";

export const toYukinoMode = (mode: AgentPermissionMode): PermissionMode => {
  switch (mode) {
    case "DEFAULT":
      return "default";
    case "ACCEPT_EDITS":
      return "acceptEdits";
    case "PLAN":
      return "plan";
    case "BYPASS_PERMISSIONS":
      return "bypassPermissions";
    case "DONT_ASK":
      return "default";
    default:
      throw new Error("Unknown permission mode");
  }
};

export function workspaceCapabilities(workspace: AgentWorkspaceModel) {
  const sandboxEnabled = workspace.sandboxEnabled;
  return {
    shellEnabled: workspace.shellEnabled,
    sandboxEnabled,
    sandboxAutoAllow: sandboxEnabled && workspace.sandboxAutoAllow,
    memoryEnabled: workspace.memoryEnabled,
    hooksEnabled: workspace.hooksEnabled,
  };
}

export function inWorkspace(root: string, raw: string): boolean {
  if (raw.startsWith("~") || raw.includes("\0")) return false;
  const rel = relative(root, resolve(root, raw));
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) return false;
  let path = root;
  for (const part of ["", ...rel.split(sep)]) {
    if (part.toLowerCase() === ".git") return false;
    path = resolve(path, part);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (st && !(st.isDirectory() || (st.isFile() && st.nlink === 1))) return false;
  }
  return true;
}

// Validate every prefix the SDK may select when splitting CJK prose from a mention.
export function validateMentions(text: string, root: string, uploads: string) {
  let count = 0;
  for (const m of text.matchAll(AT_REF_RE)) {
    if (++count > MAX_AT_REFS) break;
    const raw = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
    if (!raw) continue;
    const paths = [raw];
    if (m[5])
      for (const han of raw.matchAll(/\p{Script=Han}+/gu))
        if (han.index) paths.push(raw.slice(0, han.index));
    for (const candidate of paths) {
      const file = AT_REF_LINE_RANGE_RE.exec(candidate)?.[1] ?? candidate;
      if (inWorkspace(root, file)) continue;
      if (
        dirname(file) === uploads &&
        /^upload-[a-f0-9-]{36}-[\w.-]+\.(png|jpg|gif|webp)$/u.test(basename(file)) &&
        inWorkspace(uploads, file)
      )
        continue;
      throw new Error("File reference outside workspace");
    }
  }
}
const wrapped = new WeakSet<ToolRegistry>();
export function restrictTools(registry: ToolRegistry, checker: PermissionChecker, root: string) {
  if (wrapped.has(registry)) return;
  for (const key of ["canReadSearchPath", "canTraverseSearchPath"] as const) {
    const original = checker[key].bind(checker);
    checker[key] = (path) => inWorkspace(root, path) && original(path);
  }
  for (const name of ["ReadFile", "WriteFile", "EditFile", "Glob", "Grep"]) {
    const tool = registry.get(name);
    if (!tool) continue;
    const execute = tool.execute.bind(tool);
    tool.execute = async (ctx, args) => {
      const file = args.file_path ?? args.path ?? ".";
      const pattern = args.pattern;
      const plan =
        file === checker.planFilePath &&
        !!file &&
        checker.mode === "plan" &&
        typeof file === "string" &&
        inWorkspace(dirname(file), file);
      if (
        resolve(ctx.cwd) !== resolve(root) ||
        typeof file !== "string" ||
        (!plan && !inWorkspace(root, file)) ||
        (name === "Glob" &&
          typeof pattern === "string" &&
          (pattern.startsWith("~") ||
            isAbsolute(pattern) ||
            pattern.includes("..") ||
            pattern.includes("\\") ||
            pattern.includes(".git")))
      ) {
        return { isError: true, output: "Path denied by workspace policy" };
      }
      return execute({ ...ctx, permissionChecker: checker }, args);
    };
  }
  wrapped.add(registry);
}
