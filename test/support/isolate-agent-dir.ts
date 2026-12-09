import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const agentDir = mkdtempSync(join(tmpdir(), "pipkin-test-agent-"));

process.env.PI_CODING_AGENT_DIR = agentDir;

const roles = join(agentDir, "pipkin", "agents");
mkdirSync(roles, { recursive: true });
writeFileSync(join(roles, "explore.md"), "Explore fixture instructions\n");
writeFileSync(join(roles, "review.md"), "Review fixture instructions\n");

afterAll(() => {
  if (previousAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
  rmSync(agentDir, { recursive: true, force: true });
});
