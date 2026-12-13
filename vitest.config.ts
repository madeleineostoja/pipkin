import { defineConfig } from "vitest/config";

const features = [
  "sandbox",
  "readonly",
  "context",
  "defaults",
  "ui",
  "reader",
  "personality",
  "guidance",
  "lsp",
  "processes",
  "babysit",
  "history",
  "web",
  "browser",
  "papercuts",
];
const setupFiles = ["./test/support/isolate-agent-dir.ts"];

export default defineConfig({
  test: {
    projects: [
      ...features.map((name) => ({
        test: {
          name,
          include: [`src/extensions/${name}/**/*.test.ts`],
          setupFiles,
          environment: "node",
          globals: false,
        },
      })),
      {
        test: {
          name: "lib",
          include: ["src/lib/**/*.test.ts"],
          setupFiles,
          environment: "node",
          globals: false,
        },
      },
      {
        test: {
          name: "bundle",
          include: ["test/bundle/**/*.test.ts"],
          setupFiles,
          environment: "node",
          globals: false,
          fileParallelism: false,
        },
      },
    ],
  },
});
