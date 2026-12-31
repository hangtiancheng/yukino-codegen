import { AlertTriangle, WandSparkles, X } from "lucide-react";
import type { ReactNode } from "react";
import { Button, LoadingButton } from "@/shared/ui";
import type { PreviewRuntimeError } from "./build-error-context";

export type PreviewErrorPanelProps = Readonly<{
  canFix: boolean;
  error: PreviewRuntimeError | undefined;
  fixing: boolean;
  onClear: () => void;
  onFix: () => void;
}>;

export function PreviewErrorPanel({
  canFix,
  error,
  fixing,
  onClear,
  onFix,
}: PreviewErrorPanelProps): ReactNode {
  if (error === undefined) return null;
  return (
    <aside className="flex max-h-[40dvh] shrink-0 flex-col rounded-xl border border-destructive/30 bg-destructive/5 p-3 shadow-soft">
      <div className="flex min-h-0 items-start justify-between gap-3">
        <div className="flex min-h-0 min-w-0 flex-col">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-destructive">
            <AlertTriangle className="size-4" aria-hidden="true" />
            Preview Error
          </h2>
          <p className="mt-2 overflow-auto text-sm wrap-anywhere whitespace-pre-wrap text-foreground">
            {error.message}
          </p>
          {error.stack !== undefined ? (
            <pre className="mt-2 max-h-24 overflow-auto text-xs whitespace-pre-wrap text-muted-foreground">
              {error.stack}
            </pre>
          ) : null}
        </div>
        <Button variant="ghost" size="sm" onClick={onClear}>
          <X className="size-4" aria-hidden="true" />
          Clear
        </Button>
      </div>
      {canFix ? (
        <LoadingButton
          className="mt-3 shrink-0 self-start"
          size="sm"
          isLoading={fixing}
          onClick={onFix}
        >
          <WandSparkles className="size-4" aria-hidden="true" />
          Fix with AI
        </LoadingButton>
      ) : null}
    </aside>
  );
}
