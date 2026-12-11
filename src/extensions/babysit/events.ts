import { spawn } from "node:child_process";
import type { Target } from "./state";

const subscriptions = [
  "review.submitted",
  "state.changed",
  "head.changed",
  "merge_conflict",
  "check_suite.status.changed",
]
  .map((name) => `com.github.pull_request.${name}.v1`)
  .join(",");

export type Listen = (options: {
  cwd: string;
  target: Target;
  signal: AbortSignal;
  connected(connected: boolean): void;
  wake(): void;
}) => Promise<void>;

// gh owns subscription reuse, reconnection, and renewal. Killing this listener
// must not delete a subscription another client may be using.
export const listen: Listen = ({ cwd, target, signal, connected, wake }) => {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const child = spawn(
      "gh",
      [
        "event",
        "listen",
        "--resource",
        target.url,
        "--event",
        subscriptions,
        "--follow",
        "--jq",
        '"refresh"',
      ],
      {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
      },
    );
    let hardStop: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      child.kill("SIGTERM");
      hardStop = setTimeout(() => child.kill("SIGKILL"), 4_000);
      hardStop.unref?.();
    };
    signal.addEventListener("abort", stop, { once: true });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (signal.aborted) {
        return;
      }
      // gh prints this status on the first attach and on reconnect. Buffer at
      // most one partial line; CLI errors are not model or transcript content.
      const lines = (stderr + chunk).split("\n");
      stderr = lines.pop()!.slice(-256);
      for (const line of lines) {
        if (
          /^Listening for events(?: on a new subscription)?\.$/.test(
            line.trim(),
          )
        ) {
          connected(true);
          wake();
        } else if (line.includes("reconnecting")) {
          connected(false);
        }
      }
    });
    child.stdout.on("data", () => {
      if (!signal.aborted) {
        wake();
      }
    });
    // close also follows a spawn error (e.g. a removed executable).
    child.on("error", () => {});
    child.once("close", () => {
      clearTimeout(hardStop);
      signal.removeEventListener("abort", stop);
      if (!signal.aborted) {
        connected(false);
      }
      resolve();
    });
  });
};
