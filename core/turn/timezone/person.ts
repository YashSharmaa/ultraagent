/**
 * What is known about where someone is, as one answer. What they or their channel said, for
 * as long as it stands. Then what their number suggests, stored at onboarding or worked out
 * here for someone who came before that was stored. Then nothing, which is not UTC.
 */
import { isZone } from "./clock";
import { assumedZone } from "./phone";

export type PersonZone =
  | { readonly zone: string; readonly basis: "stated" | "assumed" }
  | { readonly zone?: undefined; readonly basis: "unknown" };

interface ZoneFacts {
  readonly timezone?: string | null | undefined;
  readonly timezoneSource?: string | null | undefined;
  readonly timezoneUntil?: Date | null | undefined;
  readonly phoneE164?: string | null | undefined;
  readonly country?: string | null | undefined;
}

/** A row from before anything said which it was held what a channel stated. */
function isStated(person: ZoneFacts, now: number) {
  return (
    person.timezoneSource !== "assumed" &&
    (person.timezoneUntil?.getTime() ?? Number.POSITIVE_INFINITY) > now
  );
}

export function personZone(person: ZoneFacts, now: number): PersonZone {
  const stored = person.timezone;
  if (stored && isZone(stored)) {
    if (isStated(person, now)) return { zone: stored, basis: "stated" };
    if (person.timezoneSource === "assumed") {
      return { zone: stored, basis: "assumed" };
    }
  }
  const assumed = assumedZone(person);
  return assumed ? { zone: assumed, basis: "assumed" } : { basis: "unknown" };
}

/**
 * Their zone for the notice that is owed once a calendar day. An assumption does not count:
 * telling someone twice costs a line and missing it is not allowed, so until they say, a day has
 * changed when it has changed anywhere their country spans. See decision V7.
 */
export function statedZone(person: ZoneFacts, now: number) {
  const known = personZone(person, now);
  return known.basis === "stated" ? known.zone : undefined;
}

/** Whether a line of ours asks where they are. A model words it, so this reads loosely. */
const asksWhere =
  /\b(?:time ?zones?\b|(?:what|which) city are you\b|where are you\b)[^\n]*\?/iu;

/** Whether anything we said already asked. They are asked once. */
export function alreadyAskedForZone(said: readonly string[]) {
  return said.some((line) => asksWhere.test(line));
}
