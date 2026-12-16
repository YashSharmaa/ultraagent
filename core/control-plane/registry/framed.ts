/**
 * The words a framed slot takes, by whose they are (registry batch 7b, the design's 3.3; decisions
 * PRG237 to PRG244): never a string, only `FramedWords` of the kinds the seed's front matter names
 * for that slot (`"request": { "framed": ["person", "model"] }`), which `pnpm registry:build` reads
 * into `framedSlotsById`, so a string, a template or a const code wrote does not compile in a
 * message seed's framed slot (`SlotValuesFor` in `fill.ts`), and `fill` refuses one at run time too,
 * with any framed words of a kind the slot does not take.
 *
 * The kinds: `person`, words a person wrote or said, minted where their turn's record is read;
 * `model`, words a model sent as a tool's arguments, minted where the call's input is read;
 * `outside`, a page's or an app's words, minted where they are read; `record`, words our store
 * kept about the job's own earlier work or the things it found, minted where the record is read;
 * and `legacy`, a row's words from before this batch, which only the stores' readers mint, placed
 * through the `*.legacy` seeds alone. Only person or model words fill what a job is asked and told;
 * no slot takes a kind code can make, since every source is a read, held to where it is read by
 * `local-registry/framed-sources` (`framedSourceOwners`, a list that only shrinks).
 *
 * The class keeps its words and kind in ECMAScript private fields, so no plain object passes for
 * one, and its constructor wants this module's own key, so no caller outside it can make one (as
 * `RegisteredText` and `SlotText` do, PRG23 and PRG101). The class, its prototype and every value
 * are frozen. The shapers below keep the kind and add no words of code's own.
 */
import { z } from "zod";
import { neutralizeTags, stripInvisible } from "../../safety/untrusted";

/** Whose words they are. */
export const framedKinds = [
  "person",
  "model",
  "outside",
  "record",
  "legacy",
] as const;
export type FramedKind = (typeof framedKinds)[number];

/** The kinds a row keeps words under: every kind but a legacy row's, which only its reader makes. */
export type KeptKind = Exclude<FramedKind, "legacy">;

/** The key this module hands the constructor. Never exported. */
const madeHere: unique symbol = Symbol("registry.framed");

class FramedWordsError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "FramedWordsError";
  }
}

export class FramedWords<TKind extends FramedKind = FramedKind> {
  readonly #words: string;
  readonly #kind: TKind;

  private constructor(token: typeof madeHere, words: string, kind: TKind) {
    // Checked before any field is set, so a refused call hands no object out.
    if (token !== madeHere || new.target !== FramedWords) {
      throw new FramedWordsError(
        "Only the place words come in makes framed words."
      );
    }
    if (
      !z.string().safeParse(words).success ||
      !framedKinds.some((known) => known === kind)
    ) {
      throw new FramedWordsError("Framed words are words of a known kind.");
    }
    this.#words = words;
    this.#kind = kind;
  }

  /** The words, as they were read. */
  get words(): string {
    return this.#words;
  }

  /** Whose words they are. */
  get kind(): TKind {
    return this.#kind;
  }

  /** Its words, so a log reads what the slot holds. A plain string fills no framed slot. */
  toString() {
    return this.#words;
  }

  /** The one way a value is made: this module's sources and shapers alone call it. */
  static made<TKind extends FramedKind>(
    token: typeof madeHere,
    words: string,
    kind: TKind
  ): FramedWords<TKind> {
    const value = new FramedWords(token, words, kind);
    Object.freeze(value);
    return value;
  }

  /** Whether a value is framed words, by its private field and never by its shape or prototype. */
  static holds(value: unknown): value is FramedWords {
    return value instanceof Object && #words in value;
  }

  /** The words of framed words, by the private field: a value that came round the type throws. */
  static wordsOf(value: FramedWords): string {
    if (!(value instanceof Object && #words in value)) {
      throw new FramedWordsError("These are not framed words.");
    }
    return value.#words;
  }

  /** The kind of framed words, by the private field: a value that came round the type throws. */
  static kindOf<TKind extends FramedKind>(value: FramedWords<TKind>): TKind {
    if (!(value instanceof Object && #kind in value)) {
      throw new FramedWordsError("These are not framed words.");
    }
    return value.#kind;
  }
}

/** The class, frozen with its prototype as this module loads, so no method can be swapped. */
const SealedFramedWords = Object.freeze(
  (Object.freeze(FramedWords.prototype), FramedWords)
);

function made<TKind extends FramedKind>(words: string, kind: TKind) {
  return SealedFramedWords.made(madeHere, words, kind);
}

/** Whether a value is framed words one of this module's sources made. */
export function isFramedWords(value: unknown): value is FramedWords {
  return SealedFramedWords.holds(value);
}

// Sources: each imported only where its words come in (`framedSourceOwners`). ------------------------

/** What a person wrote or said, read from their turn's record. */
export function framedFromPerson(words: string): FramedWords<"person"> {
  return made(words, "person");
}

/** What a model sent as a tool's arguments, read from the call's input. */
export function framedFromModel(words: string): FramedWords<"model"> {
  return made(words, "model");
}

/** A page's or an app's words, read where they came in. */
export function framedFromOutside(words: string): FramedWords<"outside"> {
  return made(words, "outside");
}

/** What our store kept about the job's own earlier work, or the things it found, as it was read. */
export function framedFromRecord(words: string): FramedWords<"record"> {
  return made(words, "record");
}

/** The kinds a row keeps words under. */
const keptKinds: readonly KeptKind[] = ["person", "model", "outside", "record"];

/**
 * Words a row kept under their kind, read back by the store that wrote the row: the kind it kept
 * them under, never one a caller names otherwise. A kind that is not one of the kept four is
 * refused, so no read makes legacy words this way.
 */
export function framedFromRow<TKind extends KeptKind>(
  kind: TKind,
  words: string
): FramedWords<TKind> {
  if (!keptKinds.some((known) => known === kind)) {
    throw new FramedWordsError("A row keeps words of a known kind.");
  }
  return made(words, kind);
}

/**
 * A row's words from before registry batch 7b, as the migration kept them (`{ "legacy": ... }`),
 * read back by the store that holds the row, and placed through the `*.legacy` seeds alone. No
 * writer takes them, and no row written after the cutover can hold one.
 */
export function framedFromLegacy(words: string): FramedWords<"legacy"> {
  return made(words, "legacy");
}

// Reviewed shapers: each keeps the kind, and adds no words of code's own. --------------------------

/** What may stand between two framed words joined into one: no words of code's own, a mark at most. */
const framedSeparators = ["", " ", "\n", "\n\n", "; ", ", "] as const;
export type FramedSeparator = (typeof framedSeparators)[number];

/** The first `most` characters, as a cut always took them. */
export function framedCut<TKind extends FramedKind>(
  value: FramedWords<TKind>,
  most: number
): FramedWords<TKind> {
  return made(framedWordsOf(value).slice(0, most), framedKindOf(value));
}

/** Trimmed at both ends. */
export function framedTrimmed<TKind extends FramedKind>(
  value: FramedWords<TKind>
): FramedWords<TKind> {
  return made(framedWordsOf(value).trim(), framedKindOf(value));
}

/** With no double quote left in it, as a trip's title stands in the expense script's `--title`. */
export function framedUnquoted<TKind extends FramedKind>(
  value: FramedWords<TKind>
): FramedWords<TKind> {
  return made(framedWordsOf(value).replaceAll('"', ""), framedKindOf(value));
}

/** With no full stop or exclamation mark at its end, as a reminder's title is said after "Remind them:". */
export function framedWithoutEndMarks<TKind extends FramedKind>(
  value: FramedWords<TKind>
): FramedWords<TKind> {
  return made(framedWordsOf(value).replace(/[.!]+$/u, ""), framedKindOf(value));
}

/** In double quotes, as a stood claim is said back. */
export function framedQuoted<TKind extends FramedKind>(
  value: FramedWords<TKind>
): FramedWords<TKind> {
  return made(`"${framedWordsOf(value)}"`, framedKindOf(value));
}

/**
 * Each value the person sealed (a file's password, WS-02) put out of the words as `[sealed]`, as
 * the request a code job keeps always had it.
 */
export function framedSealed<TKind extends FramedKind>(
  value: FramedWords<TKind>,
  sealed: readonly string[]
): FramedWords<TKind> {
  return made(
    sealed
      .filter((one) => one !== "")
      .reduce(
        (words, one) => words.replaceAll(one, "[sealed]"),
        framedWordsOf(value)
      ),
    framedKindOf(value)
  );
}

/**
 * Words of one kind joined as one, with nothing between them but white space, a `; ` or a `, `, so
 * a run of one person's messages, a list of claims or a pick's price and facts fills one slot as the
 * code once joined it.
 */
export function framedJoined<TKind extends FramedKind>(
  values: readonly [FramedWords<TKind>, ...FramedWords<TKind>[]],
  separator: FramedSeparator
): FramedWords<TKind> {
  if (!framedSeparators.some((known) => known === separator)) {
    throw new FramedWordsError(
      "Framed words join by nothing, white space, a semicolon or a comma."
    );
  }
  const [first] = values;
  const kind = framedKindOf(first);
  for (const value of values) {
    if (framedKindOf(value) !== kind) {
      throw new FramedWordsError("Only framed words of one kind join.");
    }
  }
  return made(values.map(framedWordsOf).join(separator), kind);
}

/**
 * Someone else's words, ready to sit in front of a model, as `asUntrustedData` makes them: their
 * invisible characters stripped and anything shaped like a tag made into one that is not, as a
 * routine's kept state, a chain's leg and a second look always placed them. The same two steps,
 * in the same order (`tests/registry/framed-provenance.test.ts` holds the two equal).
 */
export function framedAsData<TKind extends FramedKind>(
  value: FramedWords<TKind>
): FramedWords<TKind> {
  return made(
    neutralizeTags(stripInvisible(framedWordsOf(value))),
    framedKindOf(value)
  );
}

/** The words of a value checked to be framed words, at run time as well as by the type. */
function framedWordsOf(value: FramedWords) {
  return SealedFramedWords.wordsOf(value);
}

/** The kind of a value checked to be framed words. */
function framedKindOf<TKind extends FramedKind>(
  value: FramedWords<TKind>
): TKind {
  return SealedFramedWords.kindOf(value);
}
