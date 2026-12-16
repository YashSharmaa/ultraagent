/**
 * A template's slots filled by code (design 2.1). Templates have typed slots and no conditionals:
 * every condition that chooses a sentence stays in code, reviewed by deploy. An `untrusted` slot
 * takes only words that already passed the screen, a `Screened` value as the outside-text boundary
 * hands it on (SCV1), and is placed as `modelWords` gives it, notice first: the caller screens and
 * fill only places, so no raw outside text is framed here and a plain string there is refused
 * (PRG25). A `reply-word` slot places one word code picked out of our own reply exactly as code
 * hands it, and only for the seeds and slots `replyWordSlots` lists (PRG30, PRG36); a `framed` slot
 * places outside words code cleaned as code hands them, only for the pairs `framedSlots` lists (PRG82).
 * A `trusted` slot takes slot text, words a named data source made (PRG101), within the length and
 * form its seed declares, and never a screened value or a plain string (PRG96); a number and an enum
 * are checked against their type; a `language` slot takes a language's code and places the
 * runtime's English name for it, and a `port-read` slot what a port read within its length and
 * form, each only for the pairs `portReadSlots` lists (PRG214); a missing or extra value is refused
 * rather than left as `{{...}}`. Since registry batch 7b (PRG237) a message seed's framed slot names
 * the kinds of words it takes, and takes `FramedWords` of those kinds alone, by the type where the
 * id is written (`framedSlotsById`) and here at run time; an `id`, an `instant` and an `address`
 * slot take a value of a form that holds no words (PRG240); and a seed's id typed as a wide string
 * takes no values at all, so no values reach a seed the type cannot name (PRG241).
 */
import { z } from "zod";
import { modelWords } from "../../content-screen/outside";
import type { Screened } from "../../content-screen/outside";
import { isFramedWords } from "./framed";
import type { FramedWords } from "./framed";
import type { framedSlotsById } from "./framed-slots";
import { isSlotText } from "./slot-text";
import type { SlotText } from "./slot-text";
import { mayTakeFramed, mayTakePortRead, mayTakeReplyWord } from "./types";
import type { Slots, TrustedSlotsOf } from "./types";

/**
 * A slot's value: a number, an enum's, a reply-word's or a note's framed string, a value of a form,
 * outside words the screen already read, a trusted slot's words from a named data source
 * (`SlotText`, PRG101), or a message seed's framed words of their kind (`FramedWords`, PRG237).
 */
type SlotValue = string | number | Screened | SlotText | FramedWords;

export type SlotValues = Readonly<Record<string, SlotValue>>;

/** The trusted slots of an artifact, each taking slot text alone (PRG101). */
type TrustedValuesOf<TId extends string> = [TrustedSlotsOf<TId>] extends [never]
  ? unknown
  : Readonly<Record<TrustedSlotsOf<TId>, SlotText>>;

type FramedById = typeof framedSlotsById;

/** One artifact's framed slots, each taking framed words of the kinds its seed names (PRG237). */
type FramedNeedsOf<TId extends string> = TId extends keyof FramedById
  ? {
      readonly [TSlot in keyof FramedById[TId]]: FramedWords<
        FramedById[TId][TSlot] extends readonly (infer TKind)[]
          ? Extract<TKind, FramedWords["kind"]>
          : never
      >;
    }
  : unknown;

/** A union's members as one intersection, so values for any of several ids hold for each. */
type EveryOf<T> = (T extends unknown ? (value: T) => void : never) extends (
  value: infer TAll
) => void
  ? TAll
  : never;

/** The framed slots of every artifact an id may be, held together (PRG237). */
export type FramedValuesFor<TId extends string> = EveryOf<FramedNeedsOf<TId>>;

/**
 * The values one artifact is filled with: where its seed declares a trusted slot, that slot takes
 * a `SlotText` and nothing else, so a string literal, a template literal or a const code wrote or
 * changed does not compile there (decision PRG101), the list the type reads being `trustedSlots`;
 * where a message seed declares a framed slot, it takes `FramedWords` of the kinds the seed names
 * and nothing else (`framedSlotsById`, PRG237). An id the type knows only as a wide string takes no
 * values, so nothing the type cannot read reaches a seed's slots (PRG241).
 */
export type SlotValuesFor<TId extends string> = string extends TId
  ? never
  : SlotValues & TrustedValuesOf<TId> & FramedValuesFor<TId>;

export class RegistryFillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryFillError";
  }
}

/**
 * A value of the right kind that its slot cannot hold: past the length its seed declares, or
 * outside its form (PRG96, PRG214). A caller that has words of its own seed for a value too long or
 * malformed to place (an older picture's note with no path) catches this one alone, so a refusal of
 * any other kind, a plain string where slot text goes among them, is never a quiet change of words.
 */
export class RegistrySlotBoundsError extends RegistryFillError {
  constructor(message: string) {
    super(message);
    this.name = "RegistrySlotBoundsError";
  }
}

/** Whether a value came through the screen: its words with the screen's verdict beside them. */
function isScreened(value: SlotValue): value is Screened {
  return (
    !isSlotText(value) &&
    z.object({ value: z.string(), verdict: z.string() }).safeParse(value)
      .success
  );
}

/** What each declared form of a trusted slot's value lets through, all of it (PRG96). */
const trustedForms = {
  // Anything, within its length.
  text: /^[^\0]*$/u,
  // One line: no line break and no other control character.
  line: /^[^\p{Cc}]*$/u,
  // A day: on a calendar, `2026-11-26`, or written out, `Wednesday, 25 November 2026`.
  day: /^(?:\d{4}-\d{2}-\d{2}|(?:[A-Z][a-z]{2,8}, )?\d{1,2} [A-Z][a-z]{2,8} \d{4})$/u,
  // The booking field's calendar (`core/conformal/fields.ts`): a day a line, its weekday beside it.
  "day-calendar":
    /^\d{4}-\d{2}-\d{2}(?: [A-Z][a-z]{2,8}(?: \((?:today|tomorrow)\))?)?(?:\n\d{4}-\d{2}-\d{2} [A-Z][a-z]{2,8}(?: \((?:today|tomorrow)\))?)*$/u,
  // A path in the code machine's workspace.
  "workspace-path": /^\/workspace\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u,
} as const;

type TrustedCap = Extract<Slots[string], { trusted: unknown }>["trusted"];

/**
 * What each form of a `port-read` slot lets through, all of it (PRG214): no line and no other
 * control character in either, so no sentence. A media type is RFC 6838's restricted names, a type
 * and its subtype, with any parameters in RFC 9110's form (`text/csv; charset=utf-8`), so a space
 * stands only before a parameter; a path starts at the root and has no white space at all, as the
 * route model reads one out of a tool's own words.
 */
const portReadForms = {
  "media-type":
    /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}(?:[ \t]*;[ \t]*[!#$%&'*+.^_`|~0-9A-Za-z-]+=(?:[!#$%&'*+.^_`|~0-9A-Za-z-]+|"[!#$%&'()*+,./:;<=>?@[\]^_`{|}~0-9A-Za-z-]*"))*$/u,
  path: /^\/[^\s\p{Cc}]*$/u,
} as const;

type PortReadCap = Extract<
  Slots[string],
  { "port-read": unknown }
>["port-read"];

/**
 * What each form a value may take with no words in it lets through (PRG240): an id or a key, with no
 * white space and no control character; a time as `toISOString` writes it; and a web address, with
 * no white space. Who made the value does not matter, since no sentence can stand in one.
 */
const valueForms = {
  id: /^[^\s\p{Cc}]{1,200}$/u,
  instant: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u,
  address: /^https?:\/\/[^\s\p{Cc}]{1,2000}$/u,
} as const;

/** A value of one of the forms that hold no words, or a refusal. */
function formWords(
  name: string,
  form: keyof typeof valueForms,
  value: SlotValue
) {
  const given = z.string().safeParse(value);
  if (!given.success || !valueForms[form].test(given.data)) {
    throw new RegistryFillError(
      `The slot "${name}" takes a value of the form "${form}", with no words in it.`
    );
  }
  return given.data;
}

/**
 * A message seed's framed slot's words (PRG237): framed words of a kind the seed names for it, from
 * the place they were read, and only where the list allows framed words; a string is refused, as is
 * framed words of another kind, so code's own words never stand there as a person's or a model's.
 */
function framedWords(
  name: string,
  kinds: readonly FramedWords["kind"][],
  value: SlotValue,
  artifact: string | undefined
) {
  if (!mayTakeFramed(artifact, name)) {
    throw new RegistryFillError(
      `The slot "${name}" of ${artifact ?? "an unnamed artifact"} may not take framed words.`
    );
  }
  if (!isFramedWords(value)) {
    throw new RegistryFillError(
      `The slot "${name}" takes framed words of ${kinds.join(" or ")}, not a string.`
    );
  }
  if (!kinds.includes(value.kind)) {
    throw new RegistryFillError(
      `The slot "${name}" takes framed words of ${kinds.join(" or ")}, not of ${value.kind}.`
    );
  }
  return value.words;
}

/** A language's code, as a port reads one off its request: two or three lower-case letters. */
const languageCode = /^[a-z]{2,3}$/u;

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

/**
 * A `language` slot's words: the runtime's own English name for the code (its locale data), or the
 * code where that names none, as the speech adapter wrote it before the registry. A value that is
 * not a code is refused, so nothing but a language's name or its code stands there (PRG214).
 */
function languageWords(
  name: string,
  value: SlotValue,
  artifact: string | undefined
) {
  if (!mayTakePortRead(artifact, name)) {
    throw new RegistryFillError(
      `The slot "${name}" of ${artifact ?? "an unnamed artifact"} may not take a language's code.`
    );
  }
  const code = z.string().safeParse(value);
  if (!code.success) {
    throw new RegistryFillError(
      `The slot "${name}" takes a language's code, as a port read it.`
    );
  }
  if (!languageCode.test(code.data)) {
    throw new RegistrySlotBoundsError(
      `The slot "${name}" takes a language's code, two or three lower-case letters.`
    );
  }
  return languageNames.of(code.data) ?? code.data;
}

/**
 * A `port-read` slot's words: what the port read, exactly as it read it, within the length and the
 * form its seed declares, and only where the list allows one (PRG214). Slot text is refused here,
 * as a plain string is in a trusted slot, so the two kinds never stand in for each other.
 */
function portReadWords(
  name: string,
  cap: PortReadCap,
  value: SlotValue,
  artifact: string | undefined
) {
  if (!mayTakePortRead(artifact, name)) {
    throw new RegistryFillError(
      `The slot "${name}" of ${artifact ?? "an unnamed artifact"} may not take what a port read.`
    );
  }
  const read = z.string().safeParse(value);
  if (!read.success) {
    throw new RegistryFillError(
      `The slot "${name}" takes what a port read off its request.`
    );
  }
  if (read.data.length > cap.maxLength) {
    throw new RegistrySlotBoundsError(
      `The slot "${name}" takes at most ${String(cap.maxLength)} characters.`
    );
  }
  if (!portReadForms[cap.form].test(read.data)) {
    throw new RegistrySlotBoundsError(
      `The slot "${name}" takes a value of the form "${cap.form}".`
    );
  }
  return read.data;
}

/**
 * A trusted slot's words, held to the length and form its seed declares: past either, the fill
 * fails closed, so code cannot put a paragraph of its own where a seed takes a greeting (PRG96).
 */
function cappedWords(name: string, cap: TrustedCap, words: string) {
  if (words.length > cap.maxLength) {
    throw new RegistrySlotBoundsError(
      `The slot "${name}" takes at most ${String(cap.maxLength)} characters.`
    );
  }
  if (!trustedForms[cap.form].test(words)) {
    throw new RegistrySlotBoundsError(
      `The slot "${name}" takes words of the form "${cap.form}".`
    );
  }
  return words;
}

function slotText(
  name: string,
  spec: Slots[string],
  value: SlotValue,
  artifact: string | undefined
) {
  if (spec === "number") {
    const number = z.number().safeParse(value);
    if (!number.success) {
      throw new RegistryFillError(`The slot "${name}" takes a number.`);
    }
    return String(number.data);
  }
  if (spec === "untrusted") {
    if (!isScreened(value)) {
      throw new RegistryFillError(
        `The slot "${name}" takes words the screen has read, not a plain string.`
      );
    }
    return modelWords(value);
  }
  // A trusted slot takes words a named data source made, never a string: one that came round the
  // type, by `any` or a cast, is refused here (PRG101).
  if (spec instanceof Object && "trusted" in spec) {
    if (!isSlotText(value)) {
      throw new RegistryFillError(
        `The slot "${name}" takes words from a named data source (slot text), not a string.`
      );
    }
    return cappedWords(name, spec.trusted, value.words);
  }
  if (spec === "language") return languageWords(name, value, artifact);
  if (spec instanceof Object && "port-read" in spec) {
    return portReadWords(name, spec["port-read"], value, artifact);
  }
  if (spec instanceof Object && "framed" in spec) {
    return framedWords(name, spec.framed, value, artifact);
  }
  if (spec === "id" || spec === "instant" || spec === "address") {
    return formWords(name, spec, value);
  }
  const words = z.string().safeParse(value);
  if (!words.success) {
    throw new RegistryFillError(`The slot "${name}" takes our own words.`);
  }
  // A reply's word goes in as code hands it, in the seed's own quotes, as it always did: only where
  // the list allows it, so no other seed can take unscreened words through this kind (PRG36).
  if (spec === "reply-word") {
    if (!mayTakeReplyWord(artifact, name)) {
      throw new RegistryFillError(
        `The slot "${name}" of ${artifact ?? "an unnamed artifact"} may not take a reply's word.`
      );
    }
    return words.data;
  }
  // Outside words code cleaned and the seed frames, placed as code hands them (PRG82): only where
  // the list allows it, so no other seed can take unscreened words through this kind.
  if (spec === "framed") {
    if (!mayTakeFramed(artifact, name)) {
      throw new RegistryFillError(
        `The slot "${name}" of ${artifact ?? "an unnamed artifact"} may not take framed words.`
      );
    }
    return words.data;
  }
  if (!spec.enum.includes(words.data)) {
    throw new RegistryFillError(
      `The slot "${name}" takes one of ${spec.enum.join(", ")}.`
    );
  }
  return words.data;
}

/**
 * The text with every slot filled. Every declared slot used in it needs a value, and no more.
 * `artifact` is the id the words belong to, which a `reply-word` slot is checked against.
 */
export function fillTemplate(
  text: string,
  slots: Slots,
  values: SlotValues = {},
  artifact?: string
) {
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(slots, name)) {
      throw new RegistryFillError(`There is no slot "${name}".`);
    }
  }
  return text.replaceAll(
    /\{\{\s*([^{}\s]+)\s*\}\}/gu,
    (_whole, name: string) => {
      const spec = Object.hasOwn(slots, name) ? slots[name] : undefined;
      if (spec === undefined) {
        throw new RegistryFillError(`The slot {{${name}}} is not declared.`);
      }
      const value = Object.hasOwn(values, name) ? values[name] : undefined;
      if (value === undefined) {
        throw new RegistryFillError(`The slot "${name}" has no value.`);
      }
      return slotText(name, spec, value, artifact);
    }
  );
}
