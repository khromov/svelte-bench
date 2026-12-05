import type { Model } from "./models.ts";

function tokens(value: string): string[] {
  return value.split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * How well `query` matches `target` as a subsequence, or null when it doesn't: consecutive
 * characters and matches at the start of a word score higher, skipped characters lower.
 */
export function subsequenceScore(query: string, target: string): number | null {
  let score = 0;
  let at = 0;
  let previous = -2;
  for (const char of query) {
    const found = target.indexOf(char, at);
    if (found < 0) return null;
    score += 1;
    if (found === previous + 1) score += 5;
    if (found === 0 || /[^a-z0-9]/.test(target[found - 1] ?? "")) score += 8;
    score -= Math.min(found - at, 10) * 0.2;
    previous = found;
    at = found + 1;
  }
  return score;
}

/**
 * Models ordered by relevance to a query. Exact ID and token matches outweigh fuzzy similarity,
 * so "14b" can't be outranked by a nearby but wrong size such as "24b".
 */
export function searchModels(models: readonly Model[], rawQuery: string): Model[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...models];
  const queryTokens = tokens(query);
  const scored: { model: Model; score: number; index: number }[] = [];

  models.forEach((model, index) => {
    const id = model.id.toLowerCase();
    const description = model.description.toLowerCase();
    const haystack = `${id} ${model.name.toLowerCase()} ${description}`;
    let score = 0;
    for (const part of query.split(/\s+/)) {
      const partScore = subsequenceScore(part, haystack);
      if (partScore === null) return;
      score += partScore;
    }

    if (id === query) score += 10_000;
    else if (id.includes(query)) score += 5_000;
    if (id.startsWith(query)) score += 1_500;

    const idTokens = tokens(id);
    const descriptionTokens = tokens(description);
    for (const token of queryTokens) {
      if (idTokens.includes(token)) score += 4_000;
      else if (id.includes(token)) score += 1_000;
      else if (descriptionTokens.includes(token)) score += 250;
    }
    // Prefer shorter IDs when relevance is otherwise equal.
    score -= Math.floor(id.length / 20);
    scored.push({ model, score, index });
  });

  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((entry) => entry.model);
}
