// Builds the canvas-sdk demo in production mode, for measuring large pages (CANVAS-SDK-PLAN.md,
// step 9): React's development build spends seconds of its own on a page of thousands of layers.
//   npx vite build --config vite.probe.config.ts && npx vite preview --config vite.probe.config.ts --port 1481
//   then open /demo/canvas-sdk.html?large=10000&only=large
import { mergeConfig } from "vite";
import base from "./vite.config";

export default async (env: { command: "build" | "serve"; mode: string }) =>
  mergeConfig(await (base as (e: typeof env) => Promise<object>)(env), {
    build: { target: "esnext", outDir: "/tmp/canvas-demo-build", emptyOutDir: true, rollupOptions: { input: "demo/canvas-sdk.html" } },
  });
