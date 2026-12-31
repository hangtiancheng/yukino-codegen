/// <reference types="vite/client" />
import { loadEnv } from "vite";

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { sentryPlugin } from "@yukino.js/sentry/vite";

export default defineConfig(({ mode }) => {
  const { VITE_SENTRY_DSN, API_PROXY_TARGET } = loadEnv(mode, process.cwd(), [
    "VITE_",
    "API_PROXY_TARGET",
  ]);
  return {
    plugins: [
      react(),
      tailwindcss(),
      VITE_SENTRY_DSN ? sentryPlugin({ dsn: VITE_SENTRY_DSN }) : false,
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            react: ["react", "react-dom/client", "react-router-dom"],
            validation: ["zod"],
            components: ["@base-ui/react"],
          },
        },
        onwarn(warning, warn) {
          // zod's prose comments mention `@__PURE__`, which Rollup flags as an
          // annotation in an uninterpretable position; not actionable downstream.
          if (
            warning.code === "INVALID_ANNOTATION" &&
            warning.id?.includes("node_modules/")
          ) {
            return;
          }
          warn(warning);
        },
      },
    },
    server: {
      proxy: {
        "/api": {
          target: API_PROXY_TARGET || "http://localhost:3000",
          changeOrigin: true,
          ws: true,
        },
      },
    },
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
  };
});
