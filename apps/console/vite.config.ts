import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

const port = Number(process.env.CONSOLE_PORT ?? 5174);

// `changeOrigin` stays off: the Console server compares Origin and Host with its
// own address, so both must arrive as the browser sent them.
const target = process.env.CONSOLE_API_URL ?? "http://localhost:3002";
const proxy = {
  "/v1": { target, changeOrigin: false },
  "/health": { target, changeOrigin: false },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { assetsDir: "static" },
  resolve: {
    alias: {
      // Only the shared primitives: components/ui, components/brand, the error
      // banner, lib/utils, lib/theme, i18n/language and i18n/zod-error-map.
      "@": fileURLToPath(new URL("../web/src", import.meta.url)),
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
    dedupe: ["react", "react-dom", "react-hook-form", "react-i18next", "i18next", "zod", "@base-ui/react", "lucide-react"],
  },
  server: { port, strictPort: true, proxy },
  preview: { port, strictPort: true, proxy },
  test: {
    testTimeout: 15_000,
    ...(process.env.CI ? {} : { maxWorkers: "50%" }),
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
  },
});
