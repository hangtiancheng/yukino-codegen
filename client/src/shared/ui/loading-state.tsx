import { type ReactNode } from "react";
import { cn } from "cn";
import { Spinner } from "@/shared/ui/spinner";

export type LoadingStateProps = {
  readonly label?: string;
  readonly className?: string;
};

export function LoadingState({
  label = "Loading content",
  className,
}: LoadingStateProps): ReactNode {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex min-h-32 flex-col items-center justify-center gap-3 rounded-xl border border-dashed text-sm text-muted-foreground",
        className,
      )}
    >
      <Spinner className="size-6 text-primary" />
      <span>{label}</span>
    </div>
  );
}
