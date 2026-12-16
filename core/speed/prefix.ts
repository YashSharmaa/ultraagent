/**
 * The stable prompt beginning, guarded (decisions SPD2 and SPD3; research item 5, arXiv 2601.06007).
 * A vendor's cache reads a prompt's longest prefix it has seen, so whatever comes first must be the
 * same, byte for byte, on every call of a route: the tool list and the instructions, then anything
 * per person or per turn. "Don't Break the Cache" found the gain holds only when dynamic content
 * comes last; one timestamp in the instructions turns every call cold.
 *
 * Everything here reads a call's parts and returns offsets, kinds and counts, never the words, so
 * a guard's finding can be logged and counted without carrying anyone's message.
 */

/** One part of a call as the vendor sees it, in order. */
export interface PromptPart {
  /** `tools` and `instructions` are ours; a `message` is the conversation. */
  readonly kind: "tools" | "instructions" | "message";
  readonly text: string;
}

/** A rough token count, four characters a token, as the vendors' own guides estimate. */
function approxTokens(text: string) {
  return Math.ceil(text.length / 4);
}

/** FNV-1a over two lanes, 64 bits as hex. A label for a prefix, never a secret. */
export function digestOf(text: string) {
  let low = 0x81_1c_9d_c5;
  let high = 0x05_0c_5d_1f;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    low = Math.imul(low ^ code, 0x01_00_01_93) >>> 0;
    high = Math.imul(high ^ code ^ (low >>> 16), 0x01_00_01_93) >>> 0;
  }
  return `${high.toString(16).padStart(8, "0")}${low.toString(16).padStart(8, "0")}`;
}

/** Where two calls stop sharing a prefix, by part and character, and how much they share. */
export interface PrefixDivergence {
  readonly sharedChars: number;
  readonly sharedTokens: number;
  /** The first part that differs, or undefined when one call is a prefix of the other. */
  readonly partIndex: number | undefined;
  readonly partKind: PromptPart["kind"] | undefined;
  /** Characters into that part. */
  readonly offset: number | undefined;
}

/** How far two calls share their beginning. */
export function sharedPrefix(
  left: readonly PromptPart[],
  right: readonly PromptPart[]
): PrefixDivergence {
  let shared = 0;
  const parts = Math.min(left.length, right.length);
  for (let index = 0; index < parts; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!a || !b) break;
    if (a.kind === b.kind && a.text === b.text) {
      shared += a.text.length;
      continue;
    }
    let offset = 0;
    if (a.kind === b.kind) {
      const most = Math.min(a.text.length, b.text.length);
      while (offset < most && a.text[offset] === b.text[offset]) offset += 1;
    }
    shared += offset;
    return {
      sharedChars: shared,
      sharedTokens: Math.ceil(shared / 4),
      partIndex: index,
      partKind: a.kind,
      offset,
    };
  }
  return {
    sharedChars: shared,
    sharedTokens: Math.ceil(shared / 4),
    partIndex: undefined,
    partKind: undefined,
    offset: undefined,
  };
}

/** Something in our own parts that changes call to call, by kind, where. */
export interface CacheBreaker {
  readonly partIndex: number;
  readonly partKind: PromptPart["kind"];
  readonly offset: number;
  readonly pattern:
    | "timestamp"
    | "clock_time"
    | "date"
    | "uuid"
    | "long_number"
    | "long_hex";
}

const volatilePatterns: readonly [CacheBreaker["pattern"], RegExp][] = [
  ["timestamp", /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/gu],
  ["uuid", /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/giu],
  ["date", /\b\d{4}-\d{2}-\d{2}\b/gu],
  ["clock_time", /\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/gu],
  ["long_number", /\b\d{9,}\b/gu],
  ["long_hex", /\b[\da-f]{24,}\b/giu],
];

/**
 * Values in the tool list or the instructions that look like they change call to call. Messages are
 * not read: they are meant to change. A pattern only flags; `guardStablePrefix` is the proof.
 */
export function findCacheBreakers(
  parts: readonly PromptPart[]
): readonly CacheBreaker[] {
  const found: CacheBreaker[] = [];
  parts.forEach((part, partIndex) => {
    if (part.kind === "message") return;
    const taken: [number, number][] = [];
    for (const [pattern, expression] of volatilePatterns) {
      for (const match of part.text.matchAll(expression)) {
        const start = match.index;
        const end = start + match[0].length;
        if (taken.some(([from, to]) => start < to && end > from)) continue;
        taken.push([start, end]);
        found.push({ partIndex, partKind: part.kind, offset: start, pattern });
      }
    }
  });
  return found.toSorted(
    (a, b) => a.partIndex - b.partIndex || a.offset - b.offset
  );
}

/** The leading run of our own parts, before the first message. */
function ownLead(parts: readonly PromptPart[]) {
  const end = parts.findIndex(({ kind }) => kind === "message");
  return end === -1 ? parts : parts.slice(0, end);
}

export type PrefixGuardReading =
  | { readonly stable: true; readonly sharedTokens: number }
  | {
      readonly stable: false;
      readonly reason: "message_before_own_parts" | "own_parts_differ";
      readonly divergence: PrefixDivergence;
    };

/**
 * The guard (SPD2): two calls of one route, from two different people or turns, must share every
 * one of our own parts byte for byte, and those parts must all come before the first message.
 */
function ownCount(parts: readonly PromptPart[]) {
  return parts.filter(({ kind }) => kind !== "message").length;
}

export function guardStablePrefix(
  left: readonly PromptPart[],
  right: readonly PromptPart[]
): PrefixGuardReading {
  const divergence = sharedPrefix(ownLead(left), ownLead(right));
  if (
    ownLead(left).length !== ownCount(left) ||
    ownLead(right).length !== ownCount(right)
  ) {
    return { stable: false, reason: "message_before_own_parts", divergence };
  }
  if (
    divergence.partIndex !== undefined ||
    ownLead(left).length !== ownLead(right).length
  ) {
    return { stable: false, reason: "own_parts_differ", divergence };
  }
  return { stable: true, sharedTokens: divergence.sharedTokens };
}

export interface WarmablePrefix {
  readonly parts: readonly PromptPart[];
  readonly tokens: number;
  readonly digest: string;
}

export type WarmableReading =
  | { readonly warmable: true; readonly prefix: WarmablePrefix }
  | {
      readonly warmable: false;
      readonly reason:
        | "too_few_people"
        | "nothing_shared"
        | "below_cache_floor"
        | "breaker_inside";
    };

/**
 * The prefix a warmer may send (SPD4): our own parts, before any message, identical across calls
 * from at least two different people, at whole-part boundaries, so it holds nobody's words by
 * construction; above the vendor's cache floor; with nothing in it that looks per call.
 */
export function warmablePrefix(
  samples: readonly {
    readonly person: string;
    readonly parts: readonly PromptPart[];
  }[],
  floorTokens: number
): WarmableReading {
  if (new Set(samples.map(({ person }) => person)).size < 2) {
    return { warmable: false, reason: "too_few_people" };
  }
  const leads = samples.map(({ parts }) => ownLead(parts));
  const first = leads[0] ?? [];
  let count = 0;
  while (
    count < first.length &&
    leads.every(
      (lead) =>
        lead[count]?.kind === first[count]?.kind &&
        lead[count]?.text === first[count]?.text
    )
  ) {
    count += 1;
  }
  const parts = first.slice(0, count);
  if (parts.length === 0) return { warmable: false, reason: "nothing_shared" };
  if (findCacheBreakers(parts).length > 0) {
    return { warmable: false, reason: "breaker_inside" };
  }
  const tokens = parts.reduce((sum, { text }) => sum + approxTokens(text), 0);
  if (tokens < floorTokens) {
    return { warmable: false, reason: "below_cache_floor" };
  }
  return {
    warmable: true,
    prefix: {
      parts,
      tokens,
      digest: digestOf(
        parts.map(({ kind, text }) => `${kind}\n${text}`).join("\n\u0000")
      ),
    },
  };
}
