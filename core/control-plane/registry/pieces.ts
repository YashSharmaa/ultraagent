/**
 * A job's and a routine's words by their pieces (registry batch 7b, the design's 3.3; decisions
 * PRG238 and PRG239): a sentence of ours is a seed's id with the values its slots take (`SeedPiece`),
 * filled from the view that reads it, so a kill or a row of that seed reaches every job and routine
 * that carries it, a restart's among them; a person's or a model's words are framed words of their
 * kind; and a row's words from before the cutover are a legacy piece, placed through the `*.legacy`
 * seeds alone. A row keeps its pieces as JSON (`storedPieceSchema`), and the store that wrote the row
 * reads them back (`piecesOfStored`, owner-listed), each value made again of the kind it was kept
 * under; `fill` checks every value again as a view fills a piece, so a piece read back from anywhere
 * can only ever place what its seed's slots take.
 *
 * `SeedPiece` keeps its id and values in ECMAScript private fields behind this module's key, as
 * `FramedWords` does, so no plain object passes for one: a piece is made by `seedPiece`, whose
 * values the type holds to the seed's slots where the id is written (`SlotValuesFor`), or by the
 * store's reader.
 *
 * What a row keeps is `KeptWords` (the cold check on batch 7b, decision PRG255): an opaque type over
 * the row's JSON, which only `storedOf` makes, of words checked by class, and a column's own read
 * (the schema's `$type`), so a JSON value written in code, a person's framed words or a legacy row's
 * spelt as a literal, compiles nowhere a row's words are read back; and `piecesOfStored`, which makes
 * them again, is held to the stores that wrote the rows (`keptWordsOwners`), its readers to the
 * files their lists name (`framedRelays`).
 */
import { z } from "zod";
import type { SlotValues, SlotValuesFor } from "./fill";
import { framedFromLegacy, framedFromRow, isFramedWords } from "./framed";
import type { FramedKind, FramedWords, KeptKind } from "./framed";
import { isSlotText, slotFromStore } from "./slot-text";
import type { SlotText } from "./slot-text";

/** The key this module hands the constructor. Never exported. */
const madeHere: unique symbol = Symbol("registry.pieces");

class SeedPieceError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "SeedPieceError";
  }
}

/** A message seed's id, as a piece names it. */
export type MessageSeedId = `message/${string}`;

const messageSeedIdPattern =
  /^message\/[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$/u;

/** One value a seed piece holds, as it was handed: no screened words, which a piece never keeps. */
type PieceValue = string | number | FramedWords | SlotText;

export class SeedPiece {
  readonly #id: MessageSeedId;
  readonly #values: SlotValues;

  private constructor(
    token: typeof madeHere,
    id: MessageSeedId,
    values: SlotValues
  ) {
    // Checked before any field is set, so a refused call hands no object out.
    if (token !== madeHere || new.target !== SeedPiece) {
      throw new SeedPieceError(
        "Only seedPiece and a store's reader make a piece."
      );
    }
    if (!messageSeedIdPattern.test(id)) {
      throw new SeedPieceError("A piece names a message seed.");
    }
    this.#id = id;
    this.#values = Object.freeze({ ...values });
  }

  /** The seed it fills. */
  get id(): MessageSeedId {
    return this.#id;
  }

  /** The values its slots take, checked by `fill` as a view fills it. */
  get values(): SlotValues {
    return this.#values;
  }

  /** The one way a piece is made: this module's own makers alone call it. */
  static made(
    token: typeof madeHere,
    id: MessageSeedId,
    values: SlotValues
  ): SeedPiece {
    const piece = new SeedPiece(token, id, values);
    Object.freeze(piece);
    return piece;
  }

  /** Whether a value is a seed piece, by its private field and never by its shape. */
  static holds(value: unknown): value is SeedPiece {
    return value instanceof Object && #id in value;
  }
}

/** The class, frozen with its prototype as this module loads, so no method can be swapped. */
const SealedSeedPiece = Object.freeze(
  (Object.freeze(SeedPiece.prototype), SeedPiece)
);

/** Whether a value is a seed piece one of this module's makers made. */
export function isSeedPiece(value: unknown): value is SeedPiece {
  return SealedSeedPiece.holds(value);
}

/**
 * A sentence of ours as a piece: the seed's id, and the values its slots take, held by the type to
 * that seed's slots where the id is written (a framed slot to framed words of its kinds, a trusted
 * one to slot text), as `RegistryView.text` holds them.
 */
export function seedPiece<const TId extends MessageSeedId>(
  id: TId,
  values?: SlotValuesFor<TId>
): SeedPiece {
  return SealedSeedPiece.made(madeHere, id, values ?? {});
}

/** What may stand between two pieces: nothing, white space, and no words of code's own. */
const pieceSeparators = ["", " ", "\n", "\n\n"] as const;
export type PieceSeparator = (typeof pieceSeparators)[number];

/** The kinds a job is asked and told in, and a routine's task: a person's words or a model's. */
export type AskedKind = Extract<FramedKind, "person" | "model">;

/** One piece of words, as code writes it: never a legacy row's. */
export type WrittenPiece<TKind extends KeptKind = AskedKind> =
  | {
      readonly framed: FramedWords<TKind>;
      /** Where its words were read, as a short code (`turn`, `start_task`), for a log. */
      readonly read?: string | undefined;
      readonly joined?: PieceSeparator | undefined;
    }
  | {
      readonly seed: SeedPiece;
      readonly joined?: PieceSeparator | undefined;
    };

/** A sentence of ours as a piece, which any field may carry. */
export interface SeedEntry {
  readonly seed: SeedPiece;
  readonly joined?: PieceSeparator | undefined;
}

/** A row's words from before the cutover as a piece, which only a store's reader makes. */
export interface LegacyEntry {
  readonly legacy: FramedWords<"legacy">;
  readonly joined?: PieceSeparator | undefined;
}

/** One piece as a store reads it back: a written one, or a row's words from before the cutover. */
export type Piece<TKind extends KeptKind = AskedKind> =
  | WrittenPiece<TKind>
  | {
      readonly legacy: FramedWords<"legacy">;
      readonly joined?: PieceSeparator | undefined;
    };

/** A field's words as code writes them: one piece at least. */
export type WrittenWords<TKind extends KeptKind = AskedKind> = readonly [
  WrittenPiece<TKind>,
  ...WrittenPiece<TKind>[],
];

/** What a job is asked and told, as code writes them (registry batch 7b, PRG238). */
export interface JobWords {
  readonly asked: WrittenWords;
  readonly told: WrittenWords;
}

/** A field's words as a store reads them back. */
export type PieceWords<TKind extends KeptKind = AskedKind> = readonly [
  Piece<TKind>,
  ...Piece<TKind>[],
];

// Kept as JSON ---------------------------------------------------------------------------------------

const keptKindSchema = z.enum(["person", "model", "outside", "record"]);
const separatorSchema = z.enum(pieceSeparators).optional();

/** A number, or a form's or an enum's string, as a seed piece keeps it. */
const plainValueSchema = z.union([z.number(), z.string()]);
/** Framed words of their kind, as a seed piece keeps them. */
const framedValueSchema = z.strictObject({
  framed: keptKindSchema,
  words: z.string(),
});
/** Slot text, kept as the store's read of it. */
const slotValueSchema = z.strictObject({
  slot: z.literal("store"),
  words: z.string(),
});

/** A seed piece's value as a row keeps it: a number, a form's or an enum's string, or words. */
const storedValueSchema = z.union([
  plainValueSchema,
  framedValueSchema,
  slotValueSchema,
]);

/** A message seed's id, read back. */
const messageSeedIdSchema = z.custom<MessageSeedId>(
  (value) => z.string().regex(messageSeedIdPattern).safeParse(value).success
);

/** One piece as a row keeps it. */
export const storedPieceSchema = z.union([
  z.strictObject({
    framed: keptKindSchema,
    words: z.string(),
    read: z.string().max(80).optional(),
    joined: separatorSchema,
  }),
  z.strictObject({
    seed: messageSeedIdSchema,
    values: z.record(z.string(), storedValueSchema),
    joined: separatorSchema,
  }),
  z.strictObject({ legacy: z.string(), joined: separatorSchema }),
]);
export type StoredPiece = z.infer<typeof storedPieceSchema>;

/** A field's pieces as a row keeps them: one at least. */
export const storedWordsSchema = z.array(storedPieceSchema).min(1);

/** The key this module's kept words are branded with. Never exported. */
const keptHere: unique symbol = Symbol("registry.kept");

/**
 * A field's pieces as a row keeps them (PRG255): opaque, so nothing but `storedOf`, of words this
 * module checked by class, and a column's own read make one, and a JSON value written in code passes
 * for none. At run time it is the very JSON the row keeps.
 */
export interface KeptWords {
  readonly [keptHere]: "kept";
}

/** The one reviewed cast of this module: kept words are, at run time, the very JSON a row keeps. */
function keptAs(stored: readonly StoredPiece[]): KeptWords {
  // SAFETY: every caller made these pieces itself, from words checked by class or read back from a
  // row through the schema, and the brand is the same array the column stores.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The brand is the same JSON; only this module makes one.
  return stored as unknown as KeptWords;
}

/** A field that keeps no words: a job's end cleared them, or there were none. */
export function nothingKept(): KeptWords {
  return keptAs([]);
}

/** The pieces kept words hold, read through the schema, or undefined where they hold none this reads. */
function keptPieces(kept: KeptWords) {
  const raw: unknown = kept;
  const read = storedWordsSchema.safeParse(raw);
  return read.success ? read.data : undefined;
}

/** How many pieces a field keeps: none where it keeps nothing this version reads. */
export function keptCount(kept: KeptWords): number {
  return keptPieces(kept)?.length ?? 0;
}

/**
 * Words as a row keeps them: well-formed, each half of an emoji a cut left alone as U+FFFD, which is
 * what a text column stores for one (the driver writes every string as UTF-8) and what Postgres
 * needs before jsonb takes it at all. Well-formed words are kept exactly as they are, so a worker
 * reads from a piece what ce0ef94e's text column read back (the cold check on batch 7b, PRG262).
 */
function keptWords(words: string) {
  return words.toWellFormed();
}

/** One value of a seed piece as a row keeps it. Screened words never stand in a piece. */
function storedValueOf(
  name: string,
  value: SlotValues[string]
): z.infer<typeof storedValueSchema> {
  const plain = plainValueSchema.safeParse(value);
  if (plain.success) {
    const words = z.string().safeParse(plain.data);
    return words.success ? keptWords(words.data) : plain.data;
  }
  if (isFramedWords(value)) {
    const kind = keptKindSchema.safeParse(value.kind);
    if (!kind.success) {
      throw new SeedPieceError(
        `The slot "${name}" of a piece holds legacy words.`
      );
    }
    return { framed: kind.data, words: keptWords(value.words) };
  }
  if (isSlotText(value)) {
    return { slot: "store", words: keptWords(value.words) };
  }
  throw new SeedPieceError(
    `The slot "${name}" of a piece holds a value no row keeps.`
  );
}

/**
 * The pieces as a row keeps them, from what code wrote. A legacy piece is never written: a row
 * written after the cutover cannot hold one, by this type and by the database's own check.
 */
export function storedOf<TKind extends KeptKind>(
  pieces: readonly WrittenPiece<TKind>[]
): KeptWords {
  return keptAs(
    pieces.map((piece): StoredPiece => {
      if ("seed" in piece) {
        if (!isSeedPiece(piece.seed)) {
          throw new SeedPieceError("A piece names a seed by seedPiece alone.");
        }
        return {
          seed: piece.seed.id,
          values: Object.fromEntries(
            Object.entries(piece.seed.values).map(([name, value]) => [
              name,
              storedValueOf(name, value),
            ])
          ),
          joined: piece.joined,
        };
      }
      if (!isFramedWords(piece.framed)) {
        throw new SeedPieceError("A written piece holds framed words.");
      }
      const kind = keptKindSchema.safeParse(piece.framed.kind);
      if (!kind.success) {
        throw new SeedPieceError("A written piece holds no legacy words.");
      }
      return {
        framed: kind.data,
        words: keptWords(piece.framed.words),
        read:
          piece.read === undefined
            ? undefined
            : keptWords(piece.read.slice(0, 80)),
        joined: piece.joined,
      };
    })
  );
}

/** One value of a seed piece made again from what a row kept. */
function valueOfStored(value: z.infer<typeof storedValueSchema>): PieceValue {
  const plain = plainValueSchema.safeParse(value);
  if (plain.success) return plain.data;
  const framed = framedValueSchema.safeParse(value);
  if (framed.success) {
    return framedFromRow(framed.data.framed, framed.data.words);
  }
  return slotFromStore(slotValueSchema.parse(value).words);
}

/** One piece made again from what a row kept. */
function pieceOfStored(piece: StoredPiece): Piece<KeptKind> {
  if ("seed" in piece) {
    return {
      seed: SealedSeedPiece.made(
        madeHere,
        piece.seed,
        Object.fromEntries(
          Object.entries(piece.values).map(([name, value]) => [
            name,
            valueOfStored(value),
          ])
        )
      ),
      joined: piece.joined,
    };
  }
  if ("legacy" in piece) {
    return { legacy: framedFromLegacy(piece.legacy), joined: piece.joined };
  }
  return {
    framed: framedFromRow(piece.framed, piece.words),
    read: piece.read,
    joined: piece.joined,
  };
}

/**
 * A field's pieces as the store that wrote the row reads them back (owner-listed): each framed value
 * made again of the kind it was kept under, a legacy row's words as legacy words, and each seed piece
 * with its values made again, which `fill` checks once more as a view fills it. The row's JSON is
 * read through its schema first, since a value can come round the column's type. Undefined when the
 * row holds no pieces this version reads, or none at all.
 */
export function piecesOfStored(
  stored: KeptWords
): PieceWords<KeptKind> | undefined {
  const [first, ...rest] = (keptPieces(stored) ?? []).map(pieceOfStored);
  return first === undefined ? undefined : [first, ...rest];
}

/**
 * The words of each piece a row keeps that holds them as they came, a change's say, as a store hands
 * them on as plain text (a code job's change file): a framed piece's words and a legacy row's. A
 * seed piece is ours, worded only by a view, and has none here. Nothing that reads the row as it
 * stands, a JSON value of any shape, comes out as anything but those words.
 */
export function plainWordsOf(stored: KeptWords): string[] {
  return (keptPieces(stored) ?? []).flatMap((piece) =>
    "framed" in piece ? [piece.words] : "legacy" in piece ? [piece.legacy] : []
  );
}

/**
 * The pieces a row keeps with words taken out of them ("forget X"): each written piece's words, and
 * each value of a seed piece that holds words, through `without`; a legacy row's piece that held
 * any of them goes whole, since no row written now may hold a legacy piece it did not, and one
 * that held none stays as it was.
 */
export function storedWithout(
  stored: KeptWords,
  without: (text: string) => string
): KeptWords {
  return keptAs(
    (keptPieces(stored) ?? []).flatMap((piece): StoredPiece[] => {
      if ("legacy" in piece) {
        return without(piece.legacy) === piece.legacy ? [piece] : [];
      }
      if ("framed" in piece) {
        return [{ ...piece, words: keptWords(without(piece.words)) }];
      }
      return [
        {
          ...piece,
          values: Object.fromEntries(
            Object.entries(piece.values).map(([name, value]) => [
              name,
              value instanceof Object
                ? { ...value, words: keptWords(without(value.words)) }
                : value,
            ])
          ),
        },
      ];
    })
  );
}

/** Whether framed words a row kept are of one of these kinds. */
function isOfKinds<TKind extends KeptKind>(
  words: FramedWords<KeptKind>,
  kinds: readonly TKind[]
): words is FramedWords<TKind> {
  return kinds.some((kind) => kind === words.kind);
}

/** A piece read back, where it holds words of these kinds, ours, or a legacy row's. */
function pieceOfKinds<TKind extends KeptKind>(
  piece: Piece<KeptKind>,
  kinds: readonly TKind[]
): Piece<TKind> | undefined {
  if (!("framed" in piece)) return piece;
  return isOfKinds(piece.framed, kinds)
    ? { framed: piece.framed, read: piece.read, joined: piece.joined }
    : undefined;
}

/**
 * A field read back (`piecesOfStored`), held to the kinds such a field holds: a job's words to a
 * person's or a model's, a routine's task to theirs, a model's or an app's, beside ours and a legacy
 * row's. Undefined where a piece is of another kind, which no writer of that field can write.
 */
export function piecesOfKinds<TKind extends KeptKind>(
  pieces: PieceWords<KeptKind> | undefined,
  kinds: readonly TKind[]
): PieceWords<TKind> | undefined {
  if (pieces === undefined) return undefined;
  const held = pieces.map((piece) => pieceOfKinds(piece, kinds));
  const [first, ...rest] = held.flatMap((piece) =>
    piece === undefined ? [] : [piece]
  );
  return first === undefined || held.length !== rest.length + 1
    ? undefined
    : [first, ...rest];
}

/** The kinds a job is asked and told in, as a field of its words is read back. */
export const askedKinds: readonly AskedKind[] = ["person", "model"];

/** A piece as one reading of it, its seed's values in their names' order, for a comparison. */
function canonicalPiece(piece: StoredPiece) {
  return "seed" in piece
    ? {
        seed: piece.seed,
        values: Object.entries(piece.values).toSorted(([left], [right]) =>
          left.localeCompare(right)
        ),
        joined: piece.joined,
      }
    : piece;
}

/**
 * Whether two rows' pieces are the same pieces, whatever order the database handed their keys back
 * in: each read through the schema, which builds every piece in one order, its values sorted.
 */
export function samePieces(left: KeptWords, right: KeptWords) {
  const one = keptPieces(left);
  const other = keptPieces(right);
  return (
    one !== undefined &&
    other !== undefined &&
    JSON.stringify(one.map(canonicalPiece)) ===
      JSON.stringify(other.map(canonicalPiece))
  );
}

/**
 * A field read back as words a new row may carry: every piece a written one. Undefined where one
 * is a legacy row's, which no row written since the cutover may hold (a restart of a job kept
 * before it, say, does not carry its words into a new job).
 */
export function writtenOf<TKind extends KeptKind>(
  pieces: PieceWords<TKind> | undefined
): WrittenWords<TKind> | undefined {
  if (pieces === undefined) return undefined;
  const written = pieces.flatMap((piece): WrittenPiece<TKind>[] =>
    "legacy" in piece ? [] : [piece]
  );
  const [first, ...rest] = written;
  return first === undefined || written.length !== pieces.length
    ? undefined
    : [first, ...rest];
}
