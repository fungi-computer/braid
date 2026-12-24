import { hangLimits } from "../../tooling/repository/scripts/test-limits.mjs";
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    ...hangLimits,
    include: ["test/**/*.test.ts"],
    maxWorkers: 1,
  },
});
