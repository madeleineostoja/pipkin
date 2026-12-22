import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["evals/**/*.eval.ts"],
    fileParallelism: false,
    pool: "forks",
    testTimeout: 240_000,
  },
});
