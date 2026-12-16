/**
 * The words a trusted slot takes (decision PRG101, registry batch 3): never a string, only a
 * `SlotText`, which the named data sources below make, each from what it read. A string literal,
 * a template literal or a const code changed afterwards (`values.line = "..."`,
 * `Object.assign(values, ...)`, `line += "..."`) is a string, so it does not compile where a seed
 * declares a trusted slot (`SlotValuesFor` in `fill.ts`), and `fill` refuses one at run time too,
 * for a value that came round the type by `any` or a cast.
 *
 * Which code may call which source is the lint's (`local-registry/no-written-slot-text`): a source
 * is imported only where its data is read, and never called with words written in code. The class
 * keeps its words in an ECMAScript private field, so no plain object passes for one, and its
 * constructor wants this module's own key, so no caller outside it can make one (as `RegisteredText`
 * and the registry's view do, PRG23 and PRG93). The class, its prototype and every value are frozen.
 */
import { z } from "zod";

/** The data sources a trusted slot's words may come from. */
const slotSources = [
  // What the person wrote in their own chat, as stored with their turn.
  "person",
  // A store's read of what was kept for them (the draft writer's style note).
  "store",
  // The clock, where they are: a day, or the days from it.
  "clock",
  // The control plane's own reviewed words (the product's name).
  "control-plane",
  // The code machine's workspace layout (a path on the job's machine).
  "workspace",
  // An eval's own case file, which only an eval or a script reads (decision PRG84).
  "eval-case",
] as const;
export type SlotSource = (typeof slotSources)[number];

/** The key this module hands the constructor. Never exported. */
const madeHere: unique symbol = Symbol("registry.slot-text");

class SlotTextError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "SlotTextError";
  }
}

export class SlotText {
  readonly #words: string;
  readonly #source: SlotSource;

  private constructor(
    token: typeof madeHere,
    words: string,
    source: SlotSource
  ) {
    // Checked before any field is set, so a refused call hands no object out.
    if (token !== madeHere || new.target !== SlotText) {
      throw new SlotTextError("Only a named data source makes slot text.");
    }
    if (!z.string().safeParse(words).success || !slotSources.includes(source)) {
      throw new SlotTextError("Slot text is words from a named data source.");
    }
    this.#words = words;
    this.#source = source;
  }

  /** The words, as the source read them. */
  get words() {
    return this.#words;
  }

  /** Which source made it. */
  get source() {
    return this.#source;
  }

  /** Its words, so a log or a template reads what the slot holds. A plain string fills nothing. */
  toString() {
    return this.#words;
  }

  /** The one way a value is made: this module's sources alone call it. */
  static made(
    token: typeof madeHere,
    words: string,
    source: SlotSource
  ): SlotText {
    const value = new SlotText(token, words, source);
    Object.freeze(value);
    return value;
  }

  /** Whether a value is slot text, by its private field and never by its shape or prototype. */
  static holds(value: unknown): value is SlotText {
    return value instanceof Object && #words in value;
  }
}

/** The class, frozen with its prototype as this module loads, so no method can be swapped. */
const SealedSlotText = Object.freeze(
  (Object.freeze(SlotText.prototype), SlotText)
);

const made = (words: string, source: SlotSource) =>
  SealedSlotText.made(madeHere, words, source);

/** Whether a value is slot text a named source made. */
export function isSlotText(value: unknown): value is SlotText {
  return SealedSlotText.holds(value);
}

/** What the person wrote in their own chat, read from their turn or its record. */
export function slotFromPerson(words: string): SlotText {
  return made(words, "person");
}

/** What a store kept for them, as it was read. */
export function slotFromStore(words: string): SlotText {
  return made(words, "store");
}

/** A day, or the days from it, from the clock where they are. */
export function slotFromClock(words: string): SlotText {
  return made(words, "clock");
}

/** The control plane's own reviewed words, such as the product's name. */
export function slotFromControlPlane(words: string): SlotText {
  return made(words, "control-plane");
}

/** A path in the code machine's workspace, from its layout. */
export function slotFromWorkspace(words: string): SlotText {
  return made(words, "workspace");
}

/** An eval's own case file: only an eval or a script reads one (decision PRG84). */
export function slotFromEvalCase(words: string): SlotText {
  return made(words, "eval-case");
}
