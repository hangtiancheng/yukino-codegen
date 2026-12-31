import { isAbsolute } from "node:path";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import resolve from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";
import type { RollupOptions } from "rollup";

export default {
  input: "./src/index.ts",
  output: {
    file: "dist/index.js",
    format: "esm",
    sourcemap: true,
  },
  external: (id, importer) =>
    !!importer && !id.startsWith(".") && !isAbsolute(id) && !id.startsWith("\0"),
  plugins: [
    resolve({ extensions: [".ts", ".js"] }),
    commonjs(),
    json(),
    typescript({
      tsconfig: "./tsconfig.json",
      noEmitOnError: true,
      include: ["src/**/*.ts"],
      compilerOptions: {
        module: "ESNext",
        moduleResolution: "bundler",
        declaration: false,
        sourceMap: true,
      },
    }),
  ],
} satisfies RollupOptions;
