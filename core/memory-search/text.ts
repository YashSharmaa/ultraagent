/**
 * Words and keys for memory search. A word is letters with their marks, or digits: a vowel sign,
 * a virama or a nukta is part of its word (as `core/memory/consolidate.ts` reads them), so
 * "मूंगफली" stays one word. A key names a wording, never a person, and is a plain FNV-1a hash,
 * because core takes no Node builtin and a key only has to tell wordings apart.
 */

export function wordsOf(text: string): readonly string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

const fnvPrime = 0x01_00_01_93;

function fnv(text: string, seed: number) {
  let hash = seed;
  for (const unit of new TextEncoder().encode(text)) {
    hash ^= unit;
    hash = Math.imul(hash, fnvPrime);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 64 bits from two seeds, over the wording as a person would read it. */
export function wordingKey(text: string) {
  const plain = text.normalize("NFKC").replaceAll(/\s+/gu, " ").trim();
  return `${fnv(plain, 0x81_1c_9d_c5)}${fnv(plain, 0x05_0c_5d_1f)}`;
}

/** The next day, for an ISO day: a day a fact holds "until" is a day it still holds. */
export function dayAfter(day: string) {
  const at = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(at)) return day;
  return new Date(at + 86_400_000).toISOString().slice(0, 10);
}
