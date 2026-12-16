/**
 * What a web tool handed a model, as far as a later question needs it: not the words, which
 * this product does not keep, and not a hash per word, which a long page would make into
 * thousands of tags. A fixed thousand bytes that can answer "was this in there?". A wrong yes
 * costs a person a question, about one word in a hundred on a very long page, and a wrong no
 * cannot happen.
 */
const digestBytes = 1024;
const digestBits = digestBytes * 8;
const probes = 4;

/**
 * The two seeds a token hashes from. With no key these are the fixed FNV-1a seeds, so an attacker
 * who knows the construction can search for a false piece offline. A key folds into the seeds, so
 * the same token lands somewhere nobody can predict without it, and finding a false piece needs
 * the key (decision SG6). The caller derives a per-conversation key from a deployment secret and
 * passes it on both the write and the read; a digest written under one key reads empty under
 * another. An empty key reproduces the unkeyed seeds exactly, so older callers are unchanged.
 */
function seedsFrom(key: string): readonly [number, number] {
  let first = 0x81_1c_9d_c5;
  let second = 0x1b_87_35_93;
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01_00_01_93);
    second = Math.imul(second ^ code, 0x01_00_0a_a1);
  }
  return [first >>> 0, second >>> 0];
}

/** Where a token lands. FNV-1a from the two seeds, and double hashing past that. */
function positions(token: string, seeds: readonly [number, number]) {
  let [first, second] = seeds;
  for (let index = 0; index < token.length; index += 1) {
    const code = token.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01_00_01_93);
    second = Math.imul(second ^ code, 0x01_00_0a_a1);
  }
  return Array.from(
    { length: probes },
    (_, probe) => ((first >>> 0) + probe * ((second | 1) >>> 0)) % digestBits
  );
}

export function digestOf(tokens: Iterable<string>, key = "") {
  const seeds = seedsFrom(key);
  const bytes = new Uint8Array(digestBytes);
  for (const token of tokens) {
    for (const position of positions(token, seeds)) {
      const byte = position >>> 3;
      bytes[byte] = (bytes[byte] ?? 0) | (1 << (position & 7));
    }
  }
  return btoa(String.fromCharCode(...bytes));
}

export function digestHolds(digest: string, token: string, key = "") {
  let binary: string;
  try {
    binary = atob(digest);
  } catch {
    // Unreadable, so nothing can be said about what it held. That errs towards asking.
    return true;
  }
  const seeds = seedsFrom(key);
  return positions(token, seeds).every((position) => {
    const byte = binary.charCodeAt(position >>> 3);
    return (byte & (1 << (position & 7))) !== 0;
  });
}
