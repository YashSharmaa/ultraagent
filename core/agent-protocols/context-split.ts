/**
 * The context split, in code (agents round 2, step s3; decision
 * AGR-s3-3). What faces another agent or bot carries only what it may say: the slots, the offer,
 * the words the person said yes to, and the times the desk offered. Never the person's limits (a
 * maximum price, a budget, a spending cap), their calendar (events, busy times) or their memory
 * (what is kept about them). SovereignNegotiation-Bench found one disclosing sentence erased the
 * whole surplus, and a code guard over a prompt that knew the secret did not help; so the limits
 * live on the desk, and nothing peer-facing has a field for them.
 *
 * Held two ways: a type, `PeerFacing<T>`, which is `never` for an object with such a field at any
 * depth, so a peer-facing request or tool input that grows one does not compile; and a check at
 * load, `peerFacingInput`, which throws for a tool input schema whose keys name one, so a schema
 * built at run time cannot carry one either. Pure.
 */
import type { z } from "zod";

/**
 * The names a peer-facing field may never have, in lower case with `_` and `-` removed: each names
 * the person's limits, their calendar or their memory. A field is refused where its name holds one
 * of these whole.
 */
const personContextNames = [
  // Their limits.
  "limit",
  "limits",
  "maxprice",
  "maxamount",
  "maximum",
  "budget",
  "ceiling",
  "cap",
  "reserve",
  "walkaway",
  "spendlimit",
  "mandate",
  // Their calendar.
  "calendar",
  "events",
  "busy",
  "schedule",
  "agenda",
  // Their memory.
  "memory",
  "memories",
  "remembered",
  "profile",
  "facts",
  "personalinfo",
  "workstreams",
] as const;

type ContextName = (typeof personContextNames)[number];

type Folded<K extends string> =
  Lowercase<K> extends `${infer A}_${infer B}`
    ? Folded<`${A}${B}`>
    : Lowercase<K> extends `${infer A}-${infer B}`
      ? Folded<`${A}${B}`>
      : Lowercase<K>;

type NamesContext<K> = K extends string
  ? Folded<K> extends ContextName
    ? true
    : false
  : false;

/**
 * The wire's own bounds on one read or send (bytes and time), the one thing a field named for a
 * limit may hold: they are ours, about the call, and say nothing of the person.
 */
interface WireLimits {
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

type Disallowed<T, K extends keyof T> =
  NamesContext<K> extends true
    ? NonNullable<T[K]> extends WireLimits
      ? WireLimits extends NonNullable<T[K]>
        ? false
        : true
      : true
    : false;

type Clean<T> = T extends readonly (infer E)[]
  ? Clean<E>
  : T extends object
    ? true extends { [K in keyof T]-?: Disallowed<T, K> }[keyof T]
      ? false
      : false extends { [K in keyof T]-?: Clean<T[K]> }[keyof T]
        ? false
        : true
    : true;

/**
 * `T` itself where nothing in it, at any depth, is named for the person's limits, calendar or
 * memory, and `never` otherwise: a peer-facing request typed through it cannot grow such a field.
 */
export type PeerFacing<T> = Clean<T> extends true ? T : never;

const fold = (name: string) => name.toLowerCase().replaceAll(/[_-]/gu, "");

/** The keys of a shape that name the person's limits, calendar or memory, sorted. */
export function contextKeysIn(keys: readonly string[]): readonly string[] {
  const names: readonly string[] = personContextNames;
  return keys.filter((key) => names.includes(fold(key))).toSorted();
}

/**
 * A tool input's fields, checked once as they are defined: one whose keys name the person's limits,
 * calendar or memory throws, so the tool never loads. Returns the fields as they were given.
 */
export function peerFacingInput<
  TFields extends Readonly<Record<string, z.ZodType>>,
>(
  tool: string,
  fields: TFields &
    (Clean<{ readonly [K in keyof TFields]: true }> extends true
      ? unknown
      : never)
): TFields {
  const found = contextKeysIn(Object.keys(fields));
  if (found.length > 0) {
    throw new Error(
      `${tool} faces another agent, and its input may not carry the person's limits, calendar or memory: ${found.join(", ")}.`
    );
  }
  return fields;
}
