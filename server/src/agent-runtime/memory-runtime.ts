import { existsSync, lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import {
  DEFAULT_MEMORY_TYPE,
  MEMORY_DIR_NAME,
  MEMORY_INDEX_NAME,
  parseMemoryFrontmatter,
} from "@yukino.js/yukino/memory";
import { projectPath } from "@yukino.js/yukino/storage";

export type MemoryVo = Readonly<{
  name: string;
  description: string;
  type: string;
  path: string;
}>;

// MemoryManager.loadAll also writes a combined index in HOME.
export const createMemoryRuntime = (cwd: string) => {
  const dir = projectPath(cwd, MEMORY_DIR_NAME);
  function files() {
    if (!existsSync(dir)) return [];
    if (!lstatSync(dir).isDirectory()) throw new Error("Invalid project memory directory");
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => join(dir, entry.name));
  }
  return {
    list: (): MemoryVo[] =>
      files()
        .filter((path) => basename(path) !== MEMORY_INDEX_NAME)
        .map((path) => {
          const { name, description, type } = parseMemoryFrontmatter(readFileSync(path, "utf8"));
          return {
            path,
            name: name ?? basename(path, ".md"),
            description: description ?? "",
            type: type ?? DEFAULT_MEMORY_TYPE,
          };
        }),
    clear: () => {
      for (const file of files()) unlinkSync(file);
    },
  };
};
