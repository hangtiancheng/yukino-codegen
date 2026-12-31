import type { ReactNode } from "react";

type RootErrorFallbackProps = {
  readonly error: Error;
};

export function RootErrorFallback({
  error,
}: RootErrorFallbackProps): ReactNode {
  return (
    <div
      role="alert"
      className="flex h-full w-full items-center justify-center bg-background p-8"
    >
      <div className="max-w-md rounded-lg border border-border bg-card p-6 shadow-sm">
        <h1 className="mb-2 text-xl font-semibold text-foreground">
          Something went wrong
        </h1>
        <p className="text-sm text-muted-foreground">{error.message}</p>
      </div>
    </div>
  );
}
