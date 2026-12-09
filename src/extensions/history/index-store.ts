import { DatabaseSync } from "node:sqlite";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { acquireFileLease } from "#lib/file-lease";

const indexFiles = ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm"];
import { branchEvidence, branchPath, evidenceDigest } from "./transcript.ts";
import type { Candidate, Source } from "./sources.ts";

export type IndexedSource = Candidate & {
  stamp: string;
  session: string | null;
};

type Match = {
  path: string;
  tip: string;
  entry: string;
  digest: string;
  excerpt: string;
};

export async function withIndexFiles<T>(
  directory: string,
  signal: AbortSignal | undefined,
  action: () => Promise<T>,
): Promise<T> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // Hold the existing OS-backed lease while files might be open. In
  // particular, rebuild must not replace a database with an active WAL writer.
  const lease = await acquireFileLease(join(directory, "index.lock"), {
    timeoutMs: 1000,
    signal,
  });
  try {
    return await action();
  } finally {
    await lease.release();
  }
}

export async function resetIndex(directory: string) {
  await withIndexFiles(directory, undefined, async () => {
    for (const name of indexFiles) {
      await rm(join(directory, name), { force: true });
    }
  });
}

export function openIndex(directory: string) {
  const db = new DatabaseSync(join(directory, indexFiles[0]!));
  try {
    db.exec("PRAGMA busy_timeout = 1000; PRAGMA journal_mode = WAL;");
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    // The index is derived. Rebuild the old schema rather than retaining child sources.
    db.exec(`
      BEGIN IMMEDIATE;
      ${
        version === 0
          ? `
        DROP TABLE IF EXISTS entries;
        DROP TABLE IF EXISTS evidence;
        DROP TABLE IF EXISTS sources;
      `
          : ""
      }
      PRAGMA user_version = 1;
      CREATE TABLE IF NOT EXISTS sources (
        path TEXT PRIMARY KEY, stamp TEXT NOT NULL, session TEXT
      );
      CREATE INDEX IF NOT EXISTS sources_by_session ON sources(session);
      CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY, path TEXT NOT NULL, tip TEXT NOT NULL,
        entry TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS entries_by_path ON entries(path);
      CREATE VIRTUAL TABLE IF NOT EXISTS evidence USING fts5(body, content='entries', content_rowid='id');
      CREATE TRIGGER IF NOT EXISTS entries_insert AFTER INSERT ON entries BEGIN
        INSERT INTO evidence(rowid, body) VALUES (new.id, new.body);
      END;
      CREATE TRIGGER IF NOT EXISTS entries_delete AFTER DELETE ON entries BEGIN
        INSERT INTO evidence(evidence, rowid, body) VALUES ('delete', old.id, old.body);
      END;
      COMMIT;
    `);
    return new HistoryIndex(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function indexBytes(directory: string) {
  const sizes = await Promise.all(
    indexFiles.map(
      async (name) =>
        (await stat(join(directory, name)).catch(() => undefined))?.size ?? 0,
    ),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

export class HistoryIndex {
  constructor(private readonly db: DatabaseSync) {}

  close() {
    this.db.close();
  }

  sources(): IndexedSource[] {
    return this.db.prepare("SELECT * FROM sources").all() as IndexedSource[];
  }

  source(path: string): IndexedSource | undefined {
    return this.db.prepare("SELECT * FROM sources WHERE path = ?").get(path) as
      | IndexedSource
      | undefined;
  }

  bySession(session: string): IndexedSource | undefined {
    const rows = this.db
      .prepare("SELECT * FROM sources WHERE session = ? LIMIT 2")
      .all(session) as IndexedSource[];
    return rows.length === 1 ? rows[0] : undefined;
  }

  remove(path: string) {
    this.transaction(() => this.removeRows(path));
  }

  replace(source: Source) {
    const {
      candidate: { path },
      stamp,
      transcript,
    } = source;
    this.transaction(() => {
      this.removeRows(path);
      this.db
        .prepare("INSERT INTO sources(path, stamp, session) VALUES (?, ?, ?)")
        .run(path, stamp, transcript.header.id);
      const append = this.db.prepare(
        "INSERT INTO entries(path, tip, entry, digest, body) VALUES (?, ?, ?, ?, ?)",
      );
      for (const tip of transcript.tips) {
        for (const entry of branchEvidence(branchPath(transcript, tip))) {
          append.run(path, tip, entry.id, evidenceDigest(entry), entry.text);
        }
      }
    });
  }

  search(expression: string, limit: number): Match[] {
    return this.db
      .prepare(
        `
      SELECT path, tip, entry, digest, snippet(evidence, 0, '', '', ' … ', 24) AS excerpt
      FROM evidence JOIN entries ON entries.id = evidence.rowid
      WHERE evidence MATCH ? ORDER BY rank, evidence.rowid LIMIT ?
    `,
      )
      .all(expression, limit) as Match[];
  }

  ignore(candidate: Candidate, stamp: string) {
    this.transaction(() => {
      this.removeRows(candidate.path);
      this.db
        .prepare(
          "INSERT INTO sources(path, stamp, session) VALUES (?, ?, NULL)",
        )
        .run(candidate.path, stamp);
    });
  }

  private removeRows(path: string) {
    this.db.prepare("DELETE FROM entries WHERE path = ?").run(path);
    this.db.prepare("DELETE FROM sources WHERE path = ?").run(path);
  }

  private transaction(change: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      change();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
