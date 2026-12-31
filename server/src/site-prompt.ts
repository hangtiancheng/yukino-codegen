import { readFileSync } from "node:fs";

const template = readFileSync(
  new URL("../prompts/site-generator-system-prompt.md", import.meta.url),
  "utf8",
);

export function sitePrompt(directory: string): string {
  return template.replaceAll("{{OUTPUT_DIR}}", () => directory);
}
