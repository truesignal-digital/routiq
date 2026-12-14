import { defineConfig } from "vitest/config";

/**
 * Mutation testing (stryker.config.json) runs only the pure tests of the files
 * it mutates: no testcontainers Postgres, so a run takes seconds. The full
 * suite still runs in `pnpm test`.
 */
export default defineConfig({
  test: {
    include: ["src/commands/canonical-json.test.ts"],
    setupFiles: ["./mutation.setup.ts"],
  },
});
