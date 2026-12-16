/**
 * What someone has agreed to, read from the record of what they agreed to. Pure, so the same
 * answer comes back for "what do you know about me", for an export and for whatever wants to
 * message someone first. A scope nobody has asked about is `none`, which is not a yes.
 */
import { isCheckinsStop, isProactiveStop } from "../proactive/words";
import { normalizedRequest } from "../turn/onboarding";

export const consentScopes = [
  "ai_processing",
  "proactive",
  "health_facts",
  /** The agent speaking up on its own about a clash, a bill or a meeting. Asked in the intro. */
  "proactive_help",
  /**
   * A short "hope it went well" after something that mattered to them, which nobody asked for
   * (decision EQ7). Its own yes, given only to wording that names follow-ups, with that wording's
   * digest as the record's template. A yes to `proactive_help` is never one to this.
   */
  "checkins",
] as const;
export type ConsentScope = (typeof consentScopes)[number];

/** How a consent or a withdrawal came to be on the record. A closed list, and no words. */
const consentSources = [
  "onboarding_tap",
  // The sign-up page's button, carried into the chat by a proven number that matches (FI5).
  "portal_tap",
  // A yes in their own words to the fixed question, where a channel has no button (design 1.8.5).
  "text_yes",
  "start_command",
  "stop_request",
  "provider_keyword",
  "natural_language",
  "said_to_model",
  "approval",
  "erasure",
  // A 👎 on something we sent first, within a day of it: no more check-ins (EQ7, EQ83).
  "reaction",
] as const;
export type ConsentSource = (typeof consentSources)[number];

export type ConsentAction = "given" | "withdrawn";

export interface ConsentEntry {
  readonly scope: ConsentScope;
  readonly action: ConsentAction;
  readonly at: Date;
}

export type ConsentStanding =
  | { readonly state: "none" }
  | { readonly state: "given"; readonly since: Date }
  | { readonly state: "withdrawn"; readonly since: Date };

/**
 * The newest entry for each scope decides, however many there are. Two in the same millisecond
 * are read as the withdrawal, whatever order they came in: a tie stops more, not less.
 */
export function consentStanding(
  entries: readonly ConsentEntry[]
): Readonly<Record<ConsentScope, ConsentStanding>> {
  const newest = (scope: ConsentScope): ConsentStanding => {
    const [latest] = entries
      .filter((entry) => entry.scope === scope)
      .toSorted(
        (left, right) =>
          right.at.getTime() - left.at.getTime() ||
          Number(right.action === "withdrawn") -
            Number(left.action === "withdrawn")
      );
    return latest
      ? latest.action === "given"
        ? { state: "given", since: latest.at }
        : { state: "withdrawn", since: latest.at }
      : { state: "none" };
  };
  return {
    ai_processing: newest("ai_processing"),
    proactive: newest("proactive"),
    health_facts: newest("health_facts"),
    proactive_help: newest("proactive_help"),
    checkins: newest("checkins"),
  };
}

/**
 * Whether a follow-up nobody asked for may go to this person (decisions EQ5 and EQ7), from where
 * their consent stands across every hash of theirs. Only a `checkins` yes opens it, at every
 * status: a yes to `proactive_help` never does, and neither does an old yes to wording that did not
 * name follow-ups. At `internal` the founders' own request is on the record as that yes (EQ7).
 *
 * A stop of everything also withdraws `checkins` from this round on, so only a stop recorded before
 * it can stand newer than a yes; it still wins, as it does over a reminder asked before it. A yes
 * said after a stop ("check in again") is theirs, so whoever decides the send counts the stop
 * against the yes's `since`, the way a reminder's `requestedAt` is. Leaving AI processing ends it
 * too. A check-in they asked for needs none of this: their ask is its consent (section 3.6).
 */
export function checkinsAllowed(
  standing: Pick<
    Readonly<Record<ConsentScope, ConsentStanding>>,
    "checkins" | "proactive" | "ai_processing"
  >
) {
  const yes = standing.checkins;
  if (yes.state !== "given") return false;
  if (standing.ai_processing.state === "withdrawn") return false;
  const stop = standing.proactive;
  return !(
    stop.state === "withdrawn" && stop.since.getTime() >= yes.since.getTime()
  );
}

/**
 * Whole messages only, as with a stop: a longer sentence goes to a model, which has a tool for
 * it. English only, which is the same limit a stop has (decision T2). Nothing here can mean
 * "stop everything", because that is `isStopRequest`'s, ahead of this.
 */
const healthWithdrawal =
  /^(?:(?:forget|delete|remove|erase) my (?:health|medical) (?:details|info|information|facts|data|stuff)|(?:do not|don't|dont|stop) (?:keep|keeping|store|storing|remember|remembering) my (?:health|medical) (?:details|info|information|facts|data|stuff)|(?:i )?(?:withdraw|revoke|cancel)(?: my)? (?:consent for )?(?:health|medical) (?:details|info|information|facts|data))$/u;

/** What this message takes back, if it is a withdrawal on its own. The narrow stop first (EQ7). */
export function consentWithdrawalIn(
  text: string
): Exclude<ConsentScope, "ai_processing"> | undefined {
  if (isCheckinsStop(text)) return "checkins";
  if (isProactiveStop(text)) return "proactive";
  return healthWithdrawal.test(normalizedRequest(text))
    ? "health_facts"
    : undefined;
}
