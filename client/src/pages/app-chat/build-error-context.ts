export type PreviewRuntimeError = Readonly<{
  message: string;
  stack?: string;
}>;

// Keep the headline and the last diagnostics from long npm logs within the run limit.
const shorten = (text: string) =>
  text.length <= 20_000
    ? text
    : text.slice(0, 2000) + "\n…\n" + text.slice(-17_990);

export const buildPreviewFixPrompt = (error: PreviewRuntimeError): string =>
  [
    "Fix the generated React app error below. Inspect the current project, make the smallest correct change, and keep all unrelated behavior intact.",
    "",
    `Error: ${shorten(error.message)}`,
    ...(error.stack === undefined ? [] : ["", "Stack:", shorten(error.stack)]),
  ].join("\n");
