import { defineConfig } from "vitest/config";

/** The package's tests with fast-check seeded, for `pnpm mutation` (stryker.config.json). */
export default defineConfig({
  test: {
    setupFiles: ["./mutation.setup.ts"],
  },
});
