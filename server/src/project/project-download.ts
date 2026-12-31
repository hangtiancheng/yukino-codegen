import { constants, existsSync, lstatSync } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import archiver, { type Archiver } from "archiver";
import { ErrorCode, HttpError } from "../common/index.js";

const EXCLUDED_NAMES = new Set([
  "node_modules",
  ".git",
  ".yukino",
  "dist",
  "build",
  ".DS_Store",
  ".env",
  ".npmrc",
  ".netrc",
  "target",
  ".mvn",
  ".idea",
  ".vscode",
]);

const EXCLUDED_EXTENSIONS = [".log", ".tmp", ".cache"];

export type DownloadEntry = Readonly<{
  archivePath: string;
  fullPath: string;
}>;

const isIncludedPart = (name: string): boolean =>
  !EXCLUDED_NAMES.has(name.toLowerCase()) &&
  !name.toLowerCase().startsWith(".env.") &&
  !name.includes("\\") &&
  !EXCLUDED_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension));

const assertProjectDir = (projectDir: string): void => {
  if (!existsSync(projectDir)) {
    throw new HttpError(ErrorCode.NotFoundError, "Project directory not found", 404);
  }
  if (!lstatSync(projectDir).isDirectory()) {
    throw new HttpError(ErrorCode.ParamsError, "Project path is not a directory");
  }
};

const listEntries = async (projectDir: string, currentDir: string): Promise<DownloadEntry[]> => {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const results = await Promise.all(
    entries
      .filter((entry) => isIncludedPart(entry.name))
      .map(async (entry) => {
        const fullPath = join(currentDir, entry.name);
        if (entry.isDirectory()) return listEntries(projectDir, fullPath);
        if (!entry.isFile() || (await lstat(fullPath)).nlink !== 1) return [];
        return [
          {
            archivePath: relative(projectDir, fullPath),
            fullPath,
          },
        ];
      }),
  );
  return results.flat();
};

export const listProjectDownloadEntries = async (projectDir: string): Promise<DownloadEntry[]> => {
  assertProjectDir(projectDir);
  return listEntries(projectDir, projectDir);
};

export const createProjectZipStream = async (projectDir: string): Promise<Archiver> => {
  const entries = await listProjectDownloadEntries(projectDir);
  const root = await realpath(projectDir);
  const archive = archiver("zip", { zlib: { level: 9 } });
  for (const entry of entries) {
    // Open only when archiver consumes this entry, even for large projects.
    const source = Readable.from(
      (async function* () {
        const path = await realpath(entry.fullPath);
        if (!path.startsWith(root + sep)) throw new Error("Invalid archive entry");
        const handle = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.nlink !== 1) throw new Error("Invalid archive entry");
          yield* handle.createReadStream({ autoClose: false });
        } finally {
          await handle.close();
        }
      })(),
      { objectMode: false },
    );
    source.once("error", (error) => archive.destroy(error));
    archive.append(source, { name: entry.archivePath });
  }
  // Finalization may block on backpressure until the HTTP response is reading.
  void archive.finalize().catch((error) => archive.destroy(error));
  return archive;
};
