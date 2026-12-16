/**
 * Where a change's arguments may come from (ruling CMB3 with the plan review's HIGH
 * finding; decisions CMCMPTOOLS2 and CMCMPTOOLS3). An app's action is generic: nothing we can trust
 * says which of its arguments names a recipient, so no value may be chosen by anything a model
 * read. Each value in `app-do`'s arguments is accepted only when one of these holds:
 *
 * - **the person gave it**: it is in their own words in this conversation (their typed lines and a
 *   contact they shared, never a forward, a quote, a voice note's transcript or anything read):
 *   the same words in the same order, in any script, or a light rewording that keeps every
 *   address, link and number exactly (`writtenInOwnWords`); a number they wrote, as digits;
 * - **our own typed read issued it, for this same app**: an earlier `app-read` of this app handed it
 *   over from an output key the reviewed snapshot marks as an object's identifier
 *   (`identifierOutputs`), it fills an argument the snapshot marks as an object's identifier
 *   (`identifierArgs`: never free text, an address, a number to call or a recipient), directly or
 *   as one item of a list, and it does not read as an address, a phone number, a web address or a
 *   handle. Nothing else a read printed is ever issued, so an email planted in a note, a cell or a
 *   description never is.
 *
 * Anything else is refused before any question is asked: a value from a record, a file, a page,
 * another person's message or the catalogue's own text, a model's own wording that is not theirs, a
 * yes-or-no setting nobody typed, an empty value, and also a value too long to show whole, one
 * carrying characters a person cannot see, an argument the action does not have, a key that is not
 * a plain key, or more values than a question can show. Pure.
 */
import type { AppAction } from "@core/ports/apps";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import {
  exactAddressesWrittenIn,
  identifiersIn,
} from "@core/safety/saved-text";
import { stripInvisible, writtenInOwnWords } from "@core/safety/untrusted";

/** Where an accepted value came from, which the question says in our own words. */
type ArgumentSource = "person" | "issued";

export interface ArgumentLeaf {
  /** The argument as the action names it: keys by dots, a list's items as `[n]`. */
  readonly path: string;
  readonly value: string | number | boolean | null;
  readonly source: ArgumentSource;
}

/** Why a value was refused: closed codes, which the model is told in fixed words. */
type ArgumentRefusal =
  | "not-theirs"
  | "reads-as-address"
  | "too-long"
  | "hidden-characters"
  | "not-an-argument"
  | "too-many"
  | "bad-key";

export type ArgumentsJudgement =
  | { readonly ok: true; readonly leaves: readonly ArgumentLeaf[] }
  | {
      readonly ok: false;
      readonly refused: readonly {
        readonly path: string;
        readonly why: ArgumentRefusal;
      }[];
    };

export interface ArgumentEvidence {
  /** Their own words in this conversation, as `wordsOnRecord` reads them. */
  readonly own: string;
  /** Whether a read of ours for this same app issued this exact value (`issuedFormOf`). */
  readonly issuedForApp: (value: string) => boolean;
}

/** How much of a change a question can show whole (`appTools.question`). */
export interface ArgumentLimits {
  readonly values: number;
  readonly valueChars: number;
}

/** A key as an action names one: letters, digits and `_ . -`. */
const keyPattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/u;

/** An id as our record of what was issued holds it: scoped to its app, so one app's id is not another's. */
export function issuedFormOf(app: string, value: string) {
  return `app:${app}:${value.trim()}`;
}

/**
 * Whether a value reads as an address, a phone number, a web address or a handle: a parser of
 * their shapes (the one the memory gate reads with), never a list of words.
 */
function readsAsIdentifier(text: string) {
  const { emails, long, handles } = identifiersIn(text);
  return (
    emails.length > 0 ||
    long.length > 0 ||
    handles.length > 0 ||
    exactAddressesWrittenIn(text).length > 0
  );
}

function asObject(value: JsonValue | undefined) {
  return jsonObjectSchema.safeParse(value).data;
}

/** A value as one argument holds it: text, a number, a yes or no, or nothing. */
const leafSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** A whole number short enough to be an id, or text. */
const idValueSchema = z.union([z.string(), z.number().int()]);

/** Words as a run of letters, marks and digits in any script, one space apart, case aside. */
function wordRun(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}@.+_-]+/gu) ?? []
  )
    .map((token) => token.replaceAll(/^[.@+_-]+|[.@+_-]+$/gu, ""))
    .filter((token) => token !== "")
    .join(" ");
}

/**
 * Whether they gave this text: the same words in the same order somewhere in what they typed, in
 * any script (Devanagari's vowel signs are marks, which a letters-only count splits), or a model's
 * light rewording, which `writtenInOwnWords` still holds to every address and number exactly.
 */
function inTheirWords(text: string, own: string) {
  const run = wordRun(text);
  if (run === "") return false;
  return (
    ` ${wordRun(own)} `.includes(` ${run} `) || writtenInOwnWords(text, own)
  );
}

/** Every number written in their words, as digits: "5,000" and "5000" are one. */
function numbersSaid(own: string) {
  return new Set(
    (own.match(/\d(?:[\d,_ ]*\d)?(?:\.\d+)?/gu) ?? []).map((number) =>
      number.replaceAll(/[,_ ]/gu, "")
    )
  );
}

interface Walked {
  readonly path: string;
  /** The action's own argument this value sits under. */
  readonly top: string;
  /** It is the argument itself, or one item of a list that is. */
  readonly whole: boolean;
  readonly value: string | number | boolean | null;
  readonly badKey: boolean;
}

/** Every value in the arguments, with the argument it sits under. */
function leavesOf(args: JsonObject): readonly Walked[] {
  const out: Walked[] = [];
  const walk = (
    value: JsonValue,
    path: string,
    top: string,
    depth: number,
    badKey: boolean
  ) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        walk(item, `${path}[${String(index)}]`, top, depth, badKey);
      });
      return;
    }
    const object = asObject(value);
    if (object !== undefined) {
      for (const [key, child] of Object.entries(object)) {
        walk(
          child,
          `${path}.${key}`,
          top,
          depth + 1,
          badKey || !keyPattern.test(key)
        );
      }
      return;
    }
    const leaf = leafSchema.safeParse(value);
    if (leaf.success) {
      out.push({ path, top, whole: depth === 0, value: leaf.data, badKey });
    }
  };
  for (const [key, value] of Object.entries(args)) {
    walk(value, key, key, 0, !keyPattern.test(key));
  }
  return out;
}

function judgeLeaf(
  action: Pick<AppAction, "argumentKeys" | "identifierArgs">,
  leaf: Walked,
  evidence: ArgumentEvidence,
  said: ReadonlySet<string>,
  limits: ArgumentLimits
): ArgumentSource | ArgumentRefusal {
  if (leaf.badKey) return "bad-key";
  if (!action.argumentKeys.includes(leaf.top)) return "not-an-argument";
  // A setting or an empty value: nothing shows they chose it, and the ruling takes nothing else.
  const given = z.union([z.string(), z.number()]).safeParse(leaf.value);
  if (!given.success) return "not-theirs";
  const text = String(given.data);
  if (text.length > limits.valueChars) return "too-long";
  if (stripInvisible(text) !== text) return "hidden-characters";
  const theirs = z.number().safeParse(given.data).success
    ? said.has(text)
    : inTheirWords(text, evidence.own);
  if (theirs) return "person";
  const idArgument = leaf.whole && action.identifierArgs.includes(leaf.top);
  if (!idArgument || !evidence.issuedForApp(text)) return "not-theirs";
  return readsAsIdentifier(text) ? "reads-as-address" : "issued";
}

/**
 * Every value in a change's arguments, judged by where it came from (see the file's head): all of
 * them accepted, each with its source, or the refused ones with why.
 */
export function judgeArguments(
  action: Pick<AppAction, "argumentKeys" | "identifierArgs">,
  args: JsonObject,
  evidence: ArgumentEvidence,
  limits: ArgumentLimits
): ArgumentsJudgement {
  const leaves = leavesOf(args);
  if (leaves.length > limits.values) {
    return { ok: false, refused: [{ path: "*", why: "too-many" }] };
  }
  const said = numbersSaid(evidence.own);
  const judged = leaves.map((leaf) => ({
    leaf,
    verdict: judgeLeaf(action, leaf, evidence, said, limits),
  }));
  const refused = judged.flatMap(({ leaf, verdict }) =>
    verdict === "person" || verdict === "issued"
      ? []
      : [{ path: leaf.path, why: verdict }]
  );
  if (refused.length > 0) return { ok: false, refused };
  return {
    ok: true,
    leaves: judged.map(({ leaf, verdict }) => ({
      path: leaf.path,
      value: leaf.value,
      source: verdict === "issued" ? "issued" : "person",
    })),
  };
}

/** Every text and number a call's arguments hold, for asking which of them were issued. */
export function valuesIn(args: JsonObject): readonly string[] {
  return [
    ...new Set(
      leavesOf(args).flatMap(({ value }) => {
        const said = z.union([z.string(), z.number()]).safeParse(value);
        return said.success ? [String(said.data)] : [];
      })
    ),
  ];
}

/** How many ids one read may issue: twice this goes to `noteConnectorRead`, whose limit is 100. */
const issuedAtMost = 50;
const idChars = 128;

/**
 * The ids a read of an app may hand over: only the values under the output keys the reviewed
 * snapshot marks as an object's identifier (`identifierOutputs`), each a string or a whole number,
 * short, and never one that reads as an address, a phone number, a web address or a handle. Nothing
 * else a read printed is issued, whatever it looks like.
 */
export function idsIssuedBy(
  action: Pick<AppAction, "identifierOutputs">,
  data: JsonValue
): readonly string[] {
  const marked = new Set(action.identifierOutputs);
  if (marked.size === 0) return [];
  const found = new Set<string>();
  const take = (value: JsonValue) => {
    const parsed = idValueSchema.safeParse(value);
    const text = parsed.success ? String(parsed.data).trim() : undefined;
    if (
      text === undefined ||
      text === "" ||
      text.length > idChars ||
      stripInvisible(text) !== text ||
      readsAsIdentifier(text)
    ) {
      return;
    }
    found.add(text);
  };
  const walk = (value: JsonValue, key: string | undefined, depth: number) => {
    if (found.size >= issuedAtMost || depth > 12) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, key, depth + 1);
      return;
    }
    const object = asObject(value);
    if (object !== undefined) {
      for (const [child, inner] of Object.entries(object)) {
        walk(inner, child, depth + 1);
      }
      return;
    }
    if (key !== undefined && marked.has(key)) take(value);
  };
  walk(data, undefined, 0);
  return [...found].slice(0, issuedAtMost);
}
