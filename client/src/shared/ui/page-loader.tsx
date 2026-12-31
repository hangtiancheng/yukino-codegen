import { type ReactNode } from "react";
import { Spinner } from "@/shared/ui/spinner";

export function PageLoader(): ReactNode {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading"
      className="flex min-h-[40vh] w-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner className="size-5 text-primary" />
      <span>Loading…</span>
    </div>
  );
}
