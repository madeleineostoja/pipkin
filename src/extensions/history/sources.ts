import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { gitProjectKey } from "#lib/git";
import {
  parseTranscript,
  recordedProject,
  type Transcript,
} from "./transcript.ts";

export type Candidate = { path: string };
export type Source = {
  candidate: Candidate;
  legacyCwd: string | null;
  stamp: string;
  size: number;
  transcript: Transcript;
};

export async function fileStat(path: string) {
  const item = await stat(path, { bigint: true }).catch(() => undefined);
  if (!item?.isFile()) {
    return undefined;
  }
  return {
    stamp: [item.dev, item.ino, item.size, item.mtimeNs, item.ctimeNs].join(
      ":",
    ),
    size: Number(item.size),
  };
}

async function* sessionFiles(directory: string) {
  for (const item of await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  )) {
    if (item.isFile() && item.name.endsWith(".jsonl")) {
      yield join(directory, item.name);
    }
  }
}

export async function* candidates(
  agentDir: string,
  sessionDir?: string,
  activeFile?: string,
): AsyncGenerator<Candidate> {
  const native = join(agentDir, "sessions");
  const directories = new Set(
    (await readdir(native, { withFileTypes: true }).catch(() => []))
      .filter((item) => item.isDirectory())
      .map((item) => join(native, item.name)),
  );
  if (sessionDir) {
    directories.add(sessionDir);
  }
  if (activeFile) {
    directories.add(dirname(activeFile));
  }
  for (const directory of directories) {
    for await (const path of sessionFiles(directory)) {
      yield { path };
    }
  }
}

export function sourceLoader(project: string) {
  const projectsByCwd = new Map<string, ReturnType<typeof gitProjectKey>>();
  async function belongs(cwd: string) {
    if (!isAbsolute(cwd)) {
      return false;
    }
    if (!projectsByCwd.has(cwd)) {
      projectsByCwd.set(cwd, gitProjectKey(cwd));
    }
    return (await projectsByCwd.get(cwd)) === project;
  }
  async function load(
    candidate: Candidate,
    onIneligible?: (cwd: string | null) => void,
  ): Promise<Source | undefined> {
    try {
      const initial = await fileStat(candidate.path);
      if (!initial) {
        return undefined;
      }
      const transcript = parseTranscript(
        await readFile(candidate.path, "utf8"),
      );
      if (
        !transcript ||
        initial.stamp !== (await fileStat(candidate.path))?.stamp
      ) {
        return undefined;
      }
      const { cwd } = transcript.header;
      const recorded = recordedProject(transcript);
      const legacyCwd = recorded ? null : cwd;
      if (recorded ? recorded !== project : !(await belongs(cwd))) {
        onIneligible?.(legacyCwd);
        return undefined;
      }
      return { candidate, ...initial, transcript, legacyCwd };
    } catch {
      return undefined;
    }
  }
  return { load, belongs };
}
