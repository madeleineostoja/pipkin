import { setImmediate } from "node:timers/promises";
import type { HistoryIndex, Match } from "./index-store.ts";

export async function similarities(
  purpose: string,
  inputs: ReturnType<HistoryIndex["inputs"]>,
  signal?: AbortSignal,
) {
  const { embed, cosineSimilarity } = await import("@yarflam/potion-base-8m");
  const [query] = await embed([purpose]);
  if (!query?.some(Boolean)) {
    throw new Error("No usable query vector");
  }
  const scores = new Map<string, number>();
  const vectors = new Map<string, Float32Array>();
  for (let i = 0; i < inputs.length; i += 32) {
    await setImmediate(undefined, { signal });
    const batch = inputs.slice(i, i + 32);
    const missing = batch.filter((item) => !item.vector);
    const fresh = await embed(missing.map((item) => item.text));
    missing.forEach((item, n) => vectors.set(item.key, fresh[n]!));
    for (const { key, vector } of batch) {
      const v = vector ?? vectors.get(key)!;
      if (v.length !== query.length || !v.every(Number.isFinite)) {
        throw new Error("Invalid embedding");
      }
      scores.set(key, cosineSimilarity(query, v));
    }
  }
  return { scores, vectors };
}

export function fuse(
  lexical: Match[],
  candidates: ReturnType<HistoryIndex["semanticCandidates"]>,
  scores: Map<string, number>,
  limit: number,
) {
  if (candidates.some((item) => !scores.has(item.embedding))) {
    throw new Error("Dialogue changed during semantic search");
  }
  const similarity = (item: (typeof candidates)[number]) =>
    scores.get(item.embedding) ?? 0;
  const semantic = candidates
    .filter((item) => similarity(item) > 0)
    .sort((a, b) => similarity(b) - similarity(a))
    .slice(0, limit);
  // Keep the lexical anchor (including exact tool-result links) when both lists agree.
  const combined = new Map<string, { match: Match; score: number }>();
  for (const list of [lexical, semantic]) {
    list.forEach((match, i) => {
      const key = match.path + "\0" + match.digest;
      const hit = combined.get(key) ?? { match, score: 0 };
      hit.score += 1 / (60 + i + 1);
      combined.set(key, hit);
    });
  }
  return [...combined.values()]
    .sort((a, b) => b.score - a.score)
    .map((hit) => hit.match);
}
