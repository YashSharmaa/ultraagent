/**
 * Okapi BM25 over a person's facts: the keyword search memory recall would have without vectors,
 * and the "before" every gain of the local embedder is measured against (MX6). It finds what
 * shares words with the question and nothing else, so "where am I based" misses "I live in
 * Bangalore", and Hinglish never meets Devanagari.
 */
import { wordsOf } from "./text";

const k1 = 1.2;
const b = 0.75;

/** One score a text, in the order given. */
export function bm25Scores(query: string, texts: readonly string[]) {
  const documents = texts.map((text) => wordsOf(text));
  const count = documents.length;
  if (count === 0) return [];
  const averageLength =
    documents.reduce((sum, words) => sum + words.length, 0) / count || 1;
  const holding = new Map<string, number>();
  for (const words of documents) {
    for (const word of new Set(words)) {
      holding.set(word, (holding.get(word) ?? 0) + 1);
    }
  }
  const asked = [...new Set(wordsOf(query))];
  return documents.map((words) => {
    const often = new Map<string, number>();
    for (const word of words) often.set(word, (often.get(word) ?? 0) + 1);
    let score = 0;
    for (const word of asked) {
      const times = often.get(word) ?? 0;
      if (times === 0) continue;
      const held = holding.get(word) ?? 0;
      const rarity = Math.log(1 + (count - held + 0.5) / (held + 0.5));
      score +=
        (rarity * times * (k1 + 1)) /
        (times + k1 * (1 - b + (b * words.length) / averageLength));
    }
    return score;
  });
}
