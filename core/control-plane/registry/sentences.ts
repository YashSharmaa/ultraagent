/**
 * Locked sentences (decision PRG53). In a behaviour-class tool seed every sentence of its words, the
 * description and each parameter's text, is a promise line: a row may not drop, reword, reorder or
 * move it, nor put a sentence of its own between two of them. The one way a sentence opens is a
 * mark in the seed's front matter, `tunable: [{ sentence, reason }]`, reviewed by deploy: a row
 * may reword or drop a marked sentence, and put new sentences where marked ones stand. No word in
 * a sentence decides whether it is held (fail closed, not by words): an unmarked sentence is locked
 * whatever it says. The space between two sentences is not compared.
 */
import type {
  ArtifactWords,
  Seed,
  ToolOverlay,
  TunableSentence,
} from "./types";

/**
 * A text's sentences, in order: a sentence ends at `.`, `!` or `?` (with any closing quote or
 * bracket) before white space. A split that is not a sentence's end ("e.g. a fare") only makes two
 * locked pieces of one, which hold as tightly, since nothing may stand between two locked pieces.
 */
export function sentencesOf(text: string): readonly string[] {
  return text
    .trim()
    .split(/(?<=[.!?]["'’”)\]]*)\s+/u)
    .filter((sentence) => sentence !== "");
}

/** Whether a seed's sentences are locked: a tool seed in the behaviour class. */
function locksSentences(seed: Pick<Seed, "kind" | "class">) {
  return seed.kind === "tool" && seed.class === "behaviour";
}

/** Each text of a tool's words by where it stands: the description, then each parameter's path. */
function placesOf(
  words: Pick<ArtifactWords, "body" | "tool">
): ReadonlyMap<string, string> {
  return new Map([
    ["description", words.body],
    ...Object.entries(words.tool?.parameters ?? {}).map(
      ([path, text]): [string, string] => [`parameter ${path}`, text]
    ),
  ]);
}

type Piece =
  | { readonly locked: true; readonly sentence: string }
  | { readonly locked: false };

/** The seed's sentences of one text, a run of marked ones folded into one open place. */
function patternOf(text: string, open: ReadonlySet<string>) {
  const pieces: Piece[] = [];
  for (const sentence of sentencesOf(text)) {
    if (!open.has(sentence)) pieces.push({ locked: true, sentence });
    else if (pieces.at(-1)?.locked !== false) pieces.push({ locked: false });
  }
  return pieces;
}

/** Whether the candidate's sentences are the pattern: locked ones as they are, open places any. */
function matches(pattern: readonly Piece[], sentences: readonly string[]) {
  // reach[j]: the first j sentences are matched by the pieces read so far.
  let reach = Array.from(
    { length: sentences.length + 1 },
    (_, index) => index === 0
  );
  for (const piece of pattern) {
    const next = Array.from({ length: sentences.length + 1 }, () => false);
    for (let at = 0; at <= sentences.length; at += 1) {
      if (!reach[at]) continue;
      if (piece.locked) {
        if (sentences[at] === piece.sentence) next[at + 1] = true;
      } else {
        for (let end = at; end <= sentences.length; end += 1) next[end] = true;
      }
    }
    reach = next;
  }
  return reach[sentences.length] === true;
}

/** The sentences a row may not change: every locked sentence of every text of the seed. */
export function lockedSentencesOf(
  seed: Pick<Seed, "kind" | "class" | "body" | "tool" | "tunable">
): readonly string[] {
  if (!locksSentences(seed)) return [];
  const open = new Set((seed.tunable ?? []).map((mark) => mark.sentence));
  return [...placesOf(seed).values()]
    .flatMap((text) => sentencesOf(text))
    .filter((sentence) => !open.has(sentence));
}

/** What a diff marks as a promise: the seed's promise lines and, in a behaviour-class tool, every locked sentence. */
export function heldTextsOf(
  seed: Pick<Seed, "kind" | "class" | "body" | "tool" | "tunable" | "promise">
): readonly string[] {
  return [...seed.promise, ...lockedSentencesOf(seed)];
}

/**
 * Why a candidate changes a locked sentence of its seed. Empty means every locked sentence stands
 * where it stood, word for word. A text the candidate leaves out counts as emptied.
 */
export function lockedSentenceIssues(
  seed: Pick<Seed, "kind" | "class" | "body" | "tool" | "tunable">,
  candidate: Pick<ArtifactWords, "body" | "tool">
): readonly string[] {
  if (!locksSentences(seed)) return [];
  const open = new Set((seed.tunable ?? []).map((mark) => mark.sentence));
  const theirs = placesOf(candidate);
  const issues: string[] = [];
  for (const [place, text] of placesOf(seed)) {
    const pattern = patternOf(text, open);
    const sentences = sentencesOf(theirs.get(place) ?? "");
    if (matches(pattern, sentences)) continue;
    const missing = pattern.flatMap((piece) =>
      piece.locked && !sentences.includes(piece.sentence)
        ? [piece.sentence]
        : []
    );
    issues.push(
      ...(missing.length > 0
        ? missing.map(
            (sentence) =>
              `${place}: the locked sentence "${sentence.slice(0, 80)}" is changed or gone; only a sentence the seed marks tunable may change by a row.`
          )
        : [
            `${place}: its locked sentences keep their order, with nothing new between them except where the seed marks a sentence tunable.`,
          ])
    );
  }
  return issues;
}

/**
 * Why a seed's tunable marks do not stand. A mark is a whole sentence of the seed's words, with a
 * reason, on a behaviour-class tool, and never on a sentence a promise line holds.
 */
export function tunableMarkIssues(
  seed: Pick<Seed, "kind" | "class" | "body" | "tool" | "promise"> & {
    readonly tunable: readonly TunableSentence[];
  }
): readonly string[] {
  if (seed.tunable.length === 0) return [];
  if (!locksSentences(seed)) {
    return [
      "Only a tool seed in the behaviour class marks a sentence tunable.",
    ];
  }
  const sentences = new Set(
    [...placesOf(seed).values()].flatMap((text) => sentencesOf(text))
  );
  return seed.tunable.flatMap((mark) => [
    ...(sentences.has(mark.sentence)
      ? []
      : [
          `The tunable mark "${mark.sentence.slice(0, 80)}" is not a whole sentence of the words.`,
        ]),
    ...(mark.reason.trim() === ""
      ? [`The tunable mark "${mark.sentence.slice(0, 80)}" gives no reason.`]
      : []),
    ...(seed.promise.some((line) => line.includes(mark.sentence))
      ? [
          `The sentence "${mark.sentence.slice(0, 80)}" is a promise line, so it cannot be tunable.`,
        ]
      : []),
  ]);
}

/**
 * Why an overlay hides a field whose words hold a locked sentence: hiding it would drop them, so
 * in a behaviour-class tool only a field whose every sentence is marked tunable may be hidden.
 */
export function hiddenLockedIssues(
  seed: Pick<Seed, "kind" | "class" | "tool" | "tunable">,
  overlay: ToolOverlay
): readonly string[] {
  if (!locksSentences(seed)) return [];
  const open = new Set((seed.tunable ?? []).map((mark) => mark.sentence));
  const parameters = Object.entries(seed.tool?.parameters ?? {});
  return Object.entries(overlay).flatMap(([path, field]) => {
    if (field.hide !== true) return [];
    const locked = parameters.some(
      ([at, text]) =>
        (at === path || at.startsWith(`${path}.`)) &&
        sentencesOf(text).some((sentence) => !open.has(sentence))
    );
    return locked
      ? [
          `${path}: its words hold a locked sentence, so it cannot be hidden by a row.`,
        ]
      : [];
  });
}
