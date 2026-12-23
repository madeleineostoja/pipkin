import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { gitProjectKey } from "#lib/git";
import { parseTranscript, type Transcript } from "./transcript.ts";

export type Candidate = { path: string };
export type Source = {
  candidate: Candidate;
  stamp: string;
  transcript: Transcript;
};

export async function fileStamp(path: string) {
  const item = await stat(path, { bigint: true }).catch(() => undefined);
  if (!item?.isFile()) {
    return undefined;
  }
  return [item.dev, item.ino, item.size, item.mtimeNs, item.ctimeNs].join(":");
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

export function legacyProjectResolver() {
  const projectsByCwd = new Map<string, ReturnType<typeof gitProjectKey>>();
  return async (cwd: string) => {
    if (!isAbsolute(cwd)) {
      return null;
    }
    let project = projectsByCwd.get(cwd);
    if (!project) {
      project = gitProjectKey(cwd);
      projectsByCwd.set(cwd, project);
    }
    return (await project) ?? null;
  };
}

export async function loadSource(
  candidate: Candidate,
  stamp: string,
): Promise<Source | undefined> {
  try {
    const transcript = parseTranscript(await readFile(candidate.path, "utf8"));
    if (transcript && stamp === (await fileStamp(candidate.path))) {
      return { candidate, stamp, transcript };
    }
  } catch {
    return undefined;
  }
}
