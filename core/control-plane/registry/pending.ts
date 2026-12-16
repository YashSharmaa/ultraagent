/**
 * A note a turn is told that the registry does not word yet (registry batch 5, decisions PRG156 and
 * PRG163): the media pipeline's context, its files' framed words with its own notes about them
 * (`core/media`, the uploads' and the originals' notes in `agent/lib/media`), whose sentences batch
 * 5b moves into `config/prompts/note/`. A pending note is made here alone, by the one source below,
 * from the words that pipeline read and wrote, and never from a string where a turn's notes are put
 * together: so no other words written in code become a turn's note by this road. Which files may
 * call the source, and that none calls it with words written where it is called, is the lint's
 * (`local-registry/no-written-turn-note`, `pendingNoteOwners`, a list that only shrinks). The class
 * keeps its words in an ECMAScript private field, so no plain object passes for one, and its
 * constructor wants this module's own key, as `RegisteredText` and `SlotText` do (PRG23, PRG93).
 * The class, its prototype and every note are frozen.
 */
import { z } from "zod";

/** The key this module hands the constructor. Never exported. */
const madeHere: unique symbol = Symbol("registry.pending-note");

class PendingNoteError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "PendingNoteError";
  }
}

export class PendingNote {
  readonly #words: string;

  private constructor(token: typeof madeHere, words: string) {
    // Checked before any field is set, so a refused call hands no object out.
    if (token !== madeHere || new.target !== PendingNote) {
      throw new PendingNoteError(
        "Only the media pipeline's source makes a pending note."
      );
    }
    if (!z.string().safeParse(words).success) {
      throw new PendingNoteError(
        "A pending note is the words the media pipeline made."
      );
    }
    this.#words = words;
  }

  /** The words, as the pipeline made them. */
  get words() {
    return this.#words;
  }

  /** The one way a note is made: this module's source alone calls it. */
  static made(token: typeof madeHere, words: string): PendingNote {
    const note = new PendingNote(token, words);
    Object.freeze(note);
    return note;
  }

  /** Whether a value is a pending note, by its private field and never by its shape or prototype. */
  static holds(value: unknown): value is PendingNote {
    return value instanceof Object && #words in value;
  }
}

/** The class, frozen with its prototype as this module loads, so no method can be swapped. */
const SealedPendingNote = Object.freeze(
  (Object.freeze(PendingNote.prototype), PendingNote)
);

/** Whether a value is a pending note the media pipeline's source made. */
export function isPendingNote(value: unknown): value is PendingNote {
  return SealedPendingNote.holds(value);
}

/**
 * The media pipeline's context as a turn's pending note: a file's framed words with the pipeline's
 * own note about it, an undelivered file's note, a video's or a link's, as the pipeline made them.
 */
export function pendingFromMedia(words: string): PendingNote {
  return SealedPendingNote.made(madeHere, words);
}
