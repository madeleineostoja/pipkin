import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { gitProjectKey } from "#lib/git";
import {
  readSubagentArchive,
  subagentArchiveDirectory,
} from "#subagents/archive";
import {
  parseTranscript,
  recordedProject,
  type Transcript,
} from "./transcript.ts";

export type SourceKind = "session" | "child";
export type Candidate = { path: string; kind: SourceKind };
export type Source = {
  candidate: Candidate;
  stamp: string;
  size: number;
  transcript: Transcript;
  child?: NonNullable<ReturnType<typeof readSubagentArchive>>;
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
  project: string,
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
  const childDir = subagentArchiveDirectory(agentDir, project);
  for (const directory of directories) {
    if (directory === childDir) {
      continue;
    }
    for await (const path of sessionFiles(directory)) {
      yield { path, kind: "session" };
    }
  }
  for await (const path of sessionFiles(childDir)) {
    yield { path, kind: "child" };
  }
}

export function sourceLoader(project: string) {
  const projectsByCwd = new Map<string, ReturnType<typeof gitProjectKey>>();
  return async (
    candidate: Candidate,
    onIneligible?: () => void,
  ): Promise<Source | undefined> => {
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
      if (candidate.kind === "child") {
        const child = readSubagentArchive(
          transcript.entries,
          transcript.header.id,
          project,
        );
        if (!child || !transcript.header.parentSession) {
          onIneligible?.();
          return undefined;
        }
        return { candidate, ...initial, transcript, child };
      }
      const { cwd } = transcript.header;
      let resolved = recordedProject(transcript);
      if (!resolved && isAbsolute(cwd)) {
        // Older Pi files have only the working directory. Resolve it for
        // readback without changing the original transcript.
        if (!projectsByCwd.has(cwd)) {
          projectsByCwd.set(cwd, gitProjectKey(cwd));
        }
        resolved = await projectsByCwd.get(cwd);
      }
      if (resolved !== project) {
        if (resolved) {
          onIneligible?.();
        }
        return undefined;
      }
      return { candidate, ...initial, transcript };
    } catch {
      return undefined;
    }
  };
}
