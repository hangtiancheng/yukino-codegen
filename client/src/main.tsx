import { createRoot } from "react-dom/client";
import { AppProviders, AppRoot } from "@/app";
import { RootErrorFallback } from "@/shared/ui";
import "./index.css";
import { ReactErrorBoundary } from "@yukino.js/sentry/react";
import { init, isInitialized } from "@yukino.js/sentry";

const sentryDsn: unknown = import.meta.env.VITE_SENTRY_DSN;
if (typeof sentryDsn === "string" && sentryDsn.trim() && !isInitialized()) {
  init({
    dsn: sentryDsn,
    projectId: "yukino-codegen",
    debug: import.meta.env.DEV,
  });
}

const rootElement = document.getElementById("root");

if (rootElement) {
  createRoot(rootElement).render(
    <ReactErrorBoundary
      fallback={(error) => <RootErrorFallback error={error} />}
    >
      <AppProviders>
        <AppRoot />
      </AppProviders>
    </ReactErrorBoundary>,
  );
}
