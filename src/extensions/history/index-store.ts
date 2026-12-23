import { createHash } from "node:crypto";
import manifest from "../../../package.json";
import { DatabaseSync } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { acquireFileLease } from "#lib/file-lease";

import { branchEvidence, branchPath, exchanges } from "./transcript.ts";
import type { Candidate, Source } from "./sources.ts";

export type IndexedSource = Candidate & {
  stamp: string;
  session: string;
  project: string | null;
  legacyCwd: string | null;
};

function input(body: string) {
  return body.length <= 4096
    ? body
    : body.slice(0, 2048) + "\n" + body.slice(-2048);
}
const model =
  "potion-base-8m@" + manifest.dependencies["@yarflam/potion-base-8m"];
function inputKey(body: string) {
  return createHash("sha256").update(input(body)).digest("hex");
}

export type Match = {
  path: string;
  tip: string;
  entry: string;
  digest: string;
  excerpt: string;
  kind: "dialogue" | "discussion" | "result" | "call" | "semantic";
};

export async function withIndexFiles<T>(
  directory: string,
  signal: AbortSignal | undefined,
  action: () => Promise<T>,
): Promise<T> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lease = await acquireFileLease(join(directory, "index.lock"), {
    timeoutMs: 30_000,
    signal,
  });
  try {
    return await action();
  } finally {
    await lease.release();
  }
}

export function openIndex(directory: string, project?: string) {
  const db = new DatabaseSync(join(directory, "index.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout = 1000; PRAGMA journal_mode = WAL;");
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    // The index is derived. Rebuild the old schema rather than retaining child sources.
    db.exec(`
      BEGIN IMMEDIATE;
      ${
        version !== 6
          ? `
        DROP TABLE IF EXISTS entries;
        DROP TABLE IF EXISTS evidence;
        DROP TABLE IF EXISTS sources;
        DROP TABLE IF EXISTS vectors;
      `
          : ""
      }
      PRAGMA user_version = 6;
      CREATE TABLE IF NOT EXISTS vectors (key TEXT PRIMARY KEY, model TEXT NOT NULL, vector BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (
        path TEXT PRIMARY KEY, stamp TEXT NOT NULL, session TEXT NOT NULL, project TEXT, legacyCwd TEXT
      );
      CREATE INDEX IF NOT EXISTS sources_by_session ON sources(session);
      CREATE INDEX IF NOT EXISTS sources_by_project ON sources(project);
      CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY, path TEXT NOT NULL, tip TEXT NOT NULL,
        entry TEXT NOT NULL, digest TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, embedding TEXT
      );
      CREATE INDEX IF NOT EXISTS entries_by_embedding ON entries(embedding) WHERE embedding IS NOT NULL;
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
    return new HistoryIndex(db, project);
  } catch (error) {
    db.close();
    throw error;
  }
}

export class HistoryIndex {
  private readonly projectFilter: string;
  private readonly projectParams: string[];

  constructor(
    private readonly db: DatabaseSync,
    project?: string,
  ) {
    this.projectFilter =
      project === undefined ? "" : " AND sources.project = ?";
    this.projectParams = project === undefined ? [] : [project];
  }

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
      .prepare(
        `SELECT * FROM sources WHERE session = ?${this.projectFilter} LIMIT 2`,
      )
      .all(session, ...this.projectParams) as IndexedSource[];
    return rows.length === 1 ? rows[0] : undefined;
  }

  remove(path: string) {
    this.transaction(() => this.removeRows(path));
  }

  setProject(path: string, project: string | null) {
    this.db
      .prepare("UPDATE sources SET project = ? WHERE path = ?")
      .run(project, path);
  }

  replace(source: Source, project: string | null, legacyCwd: string | null) {
    const {
      candidate: { path },
      stamp,
      transcript,
    } = source;
    this.transaction(() => {
      this.removeRows(path);
      this.db
        .prepare(
          "INSERT INTO sources(path, stamp, session, project, legacyCwd) VALUES (?, ?, ?, ?, ?)",
        )
        .run(path, stamp, transcript.header.id, project, legacyCwd);
      const append = this.db.prepare(
        "INSERT INTO entries(path, tip, entry, digest, kind, body, embedding) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      const seen = new Set<string>();
      for (const tip of transcript.tips) {
        for (const { items, key } of exchanges(
          branchEvidence(branchPath(transcript, tip)),
        )) {
          // Shared prefixes can occur on many tips. Keep one real branch for each exchange.
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          const dialogue = items.filter((item) => item.dialogue);
          for (const entry of items) {
            if (entry.dialogue) {
              append.run(
                path,
                tip,
                entry.id,
                key,
                "dialogue",
                entry.dialogue,
                dialogue.length === 1 ? inputKey(entry.dialogue) : null,
              );
            }
            if (entry.calls || !entry.dialogue) {
              append.run(
                path,
                tip,
                entry.id,
                key,
                entry.calls ? "call" : "result",
                entry.text,
                null,
              );
            }
          }
          if (dialogue.length > 1) {
            const body = dialogue.map((item) => item.dialogue).join("\n");
            append.run(
              path,
              tip,
              dialogue[0]!.id,
              key,
              "discussion",
              body,
              inputKey(body),
            );
          }
        }
      }
    });
  }

  pruneVectors() {
    this.db
      .prepare(
        "DELETE FROM vectors WHERE model <> ? OR NOT EXISTS (SELECT 1 FROM entries WHERE embedding=vectors.key)",
      )
      .run(model);
  }

  inputs() {
    const rows = this.db
      .prepare(
        `SELECT embedding AS key, vector, CASE WHEN vector IS NULL THEN body END AS body
 FROM sources JOIN entries USING(path) LEFT JOIN vectors ON vectors.key=embedding
 WHERE embedding IS NOT NULL${this.projectFilter} GROUP BY embedding`,
      )
      .all(...this.projectParams) as {
      key: string;
      vector: Uint8Array | null;
      body: string | null;
    }[];
    return rows.map(({ key, vector, body }) => ({
      key,
      vector: vector
        ? new Float32Array(
            vector.buffer,
            vector.byteOffset,
            vector.byteLength / 4,
          )
        : undefined,
      text: body ? input(body) : "",
    }));
  }

  commitVectors(vectors: Map<string, Float32Array>) {
    if (!vectors.size) {
      return;
    }
    this.transaction(() => {
      const insert = this.db.prepare(
        "INSERT OR REPLACE INTO vectors SELECT ?, ?, ? WHERE EXISTS(SELECT 1 FROM entries WHERE embedding=?)",
      );
      for (const [key, v] of vectors) {
        insert.run(key, model, v, key);
      }
    });
  }

  semanticCandidates() {
    return this.db
      .prepare(
        `SELECT path,tip,entry,digest,embedding,'' AS excerpt,'semantic' AS kind
 FROM sources JOIN entries USING(path) WHERE embedding IS NOT NULL${this.projectFilter} ORDER BY path,entries.id`,
      )
      .all(...this.projectParams) as (Match & { embedding: string })[];
  }

  search(expression: string, limit: number): Match[] {
    return this.db
      .prepare(
        `
      WITH matches AS MATERIALIZED (
        SELECT path, tip, entry, digest, kind, snippet(evidence, 0, '', '', ' … ', 24) AS excerpt,
          CASE kind WHEN 'dialogue' THEN 0 WHEN 'discussion' THEN 1 WHEN 'result' THEN 2 ELSE 3 END AS priority,
          rank AS score, entries.id
        FROM evidence JOIN entries ON entries.id = evidence.rowid JOIN sources USING(path)
        WHERE evidence MATCH ?${this.projectFilter}
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY path, digest ORDER BY priority, score, id) AS position FROM matches
      )
      SELECT path, tip, entry, digest, kind, excerpt FROM ranked WHERE position = 1
      ORDER BY priority, score, path, id LIMIT ?
    `,
      )
      .all(expression, ...this.projectParams, limit) as Match[];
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
