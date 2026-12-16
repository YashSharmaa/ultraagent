/**
 * The one boundary for outside text (decision SCV1, design section 3.1). Pure.
 *
 * Outside text reaches a model only as a `Screened` value, or as words our code wrote (`Ours`).
 * `Screened` carries the screen's verdict beside the words a model may read, so a sink can require
 * it at compile time and a reader can tell screened words from raw ones, which a plain `string`
 * never could. Its mark is minted only by the screen module (`agent/lib/messaging/screen.ts`):
 * the outside-text lint (`tools/oxlint/architecture/outside-policy.ts`) holds that, and the canary
 * suite (`tests/content-screen/outside-canary.test.ts`) proves what the type cannot.
 */
import { z } from "zod";
import type { ScreenStatus } from "./holds";
import { heldBackNotice } from "./screen";
import type { ScreenSource } from "../ports/content-screen";

/**
 * What the screen said of a text: `clean`; `injected`, parts held back; `unscreened`, handed over
 * openly with a note (WGD3); `off`, the screen does not run here (WGD2), so the words are as read.
 */
export type Verdict = "clean" | "injected" | "unscreened" | "off";

declare const screenedMark: unique symbol;
declare const oursMark: unique symbol;

/** Words a model may read of an outside text, with the screen's verdict on them. */
export interface Screened<T = string> {
  /** What a model may read: any held part already replaced by the screen's notice. */
  readonly value: T;
  readonly verdict: Verdict;
  readonly source: ScreenSource;
  /** The line for the model beside the words, where the verdict calls for one. */
  readonly note: string | undefined;
  readonly [screenedMark]: true;
}

/** Words our code wrote: a declaration, not a proof (risk R5); the canary suite is the proof. */
export type Ours = string & { readonly [oursMark]: true };

/** What a model may read: our own words, or a screened text. */
export type ModelText = Ours | Screened;

/** The screen's status as a verdict: undefined is a screen that did not run. */
export function verdictOf(status: ScreenStatus | undefined): Verdict {
  return status ?? "off";
}

/** The verdict as the screen's older status, where `off` is undefined. */
export function statusOf(verdict: Verdict): ScreenStatus | undefined {
  return verdict === "off" ? undefined : verdict;
}

/**
 * A screened value. Only the screen module mints one (the outside-text lint holds it): anywhere
 * else, a `Screened` comes from the screen or not at all.
 */
export function mintScreened<T>(fields: {
  readonly value: T;
  readonly verdict: Verdict;
  readonly source: ScreenSource;
  readonly note: string | undefined;
}): Screened<T> {
  // SAFETY: the mark exists only in the type, and this is the one place it is put on.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The mark exists only in the type; this is the one place it is put on.
  return fields as Screened<T>;
}

/** Whether these words came through the screen, as against our own. */
function isScreened(text: ModelText): text is Screened {
  return z.object({ verdict: z.string() }).safeParse(text).success;
}

/**
 * Our own words, with screened words in their holes: each `Screened` hole is put in as
 * `modelWords` gives it, notice first. A plain string is no hole: it has to be ours already.
 */
export function ours(
  parts: TemplateStringsArray,
  ...holes: readonly ModelText[]
): Ours {
  let out = parts[0] ?? "";
  for (const [index, hole] of holes.entries()) {
    out += `${modelWords(hole)}${parts[index + 1] ?? ""}`;
  }
  // SAFETY: every piece is a literal of ours or a hole of ours or screened words, by the holes' type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Every piece is ours or screened, by the holes' type.
  return out as Ours;
}

/**
 * The words a model is handed, the screen's notice first (TF25's `heldWordsOf`, generalised): a
 * held text starts with `heldBackNotice`, so no cut after it takes away the mark the judge reads;
 * an unscreened one starts with its note, as does one no screen read that carries the note saying
 * so (SBD3). Clean, off with no note and our own words are as they are.
 */
export function modelWords(text: ModelText): string {
  const own = z.string().safeParse(text);
  if (own.success) return own.data;
  if (!isScreened(text)) return String(text);
  if (text.verdict === "injected") {
    return text.value.startsWith(heldBackNotice)
      ? text.value
      : `${heldBackNotice}\n${text.value}`;
  }
  if (
    (text.verdict === "unscreened" || text.verdict === "off") &&
    text.note !== undefined
  ) {
    return `${text.note}\n${text.value}`;
  }
  return text.value;
}
