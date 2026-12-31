import { Sparkles } from "lucide-react";
import { type KeyboardEvent, type ReactNode } from "react";
import { cn } from "cn";
import { LoadingButton } from "@/shared/ui";
import { quickPrompts } from "./quick-prompts";

import { MAX_PROMPT_LENGTH as MAX_LENGTH } from "@/shared/schemas";

export type PromptComposerProps = {
  readonly prompt: string;
  readonly submitting: boolean;
  readonly onPromptChange: (value: string) => void;
  readonly onSubmit: () => void;
};

export function PromptComposer({
  prompt,
  submitting,
  onPromptChange,
  onSubmit,
}: PromptComposerProps): ReactNode {
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (
      !event.nativeEvent.isComposing &&
      event.key === "Enter" &&
      !event.shiftKey
    ) {
      event.preventDefault();
      if (!submitting) onSubmit();
    }
  };

  return (
    <section className="mx-auto w-full">
      <div
        className={cn(
          "rounded-2xl border border-border/80 bg-card shadow-card transition-[border-color,box-shadow] duration-200 focus-within:border-primary/40 focus-within:shadow-glow",
        )}
      >
        <textarea
          value={prompt}
          onChange={(event) => onPromptChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Describe the app you want to generate…"
          rows={5}
          maxLength={MAX_LENGTH}
          className="w-full resize-none bg-transparent px-4 pt-3.5 text-base leading-relaxed outline-none placeholder:text-muted-foreground/70 md:text-[15px]"
          aria-label="App description"
        />
        <div className="flex items-center justify-between gap-3 px-3 pb-3">
          <p className="px-1 text-[11px] text-muted-foreground/70 tabular-nums">
            {prompt.length > 0 ? (
              <>
                {prompt.length.toLocaleString()} / {MAX_LENGTH.toLocaleString()}
              </>
            ) : (
              "Enter to generate · Shift+Enter for a new line"
            )}
          </p>
          <LoadingButton
            className="min-h-10 rounded-full px-4 sm:min-h-0"
            size="sm"
            isLoading={submitting}
            onClick={onSubmit}
          >
            {/* <ArrowUp className="size-4" aria-hidden="true" /> */}
            Generate
          </LoadingButton>
        </div>
      </div>
      <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
        <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] font-medium tracking-wide text-muted-foreground/80 uppercase">
          <Sparkles className="size-3 text-primary/70" aria-hidden="true" />
          Try
        </span>
        {quickPrompts.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={() => onPromptChange(item.prompt)}
            className="rounded-full border border-border/80 bg-card/60 px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
          >
            {item.label}
          </button>
        ))}
      </div>
    </section>
  );
}
