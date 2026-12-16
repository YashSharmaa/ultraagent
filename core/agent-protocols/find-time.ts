/**
 * Finding a time with someone, the pure half (agents round 2, step s1; decisions AGR-s1-1 to
 * AGR-s1-4). One "find a time" errand picks its route in a fixed
 * order: someone in the person's circle (both calendars, free and busy only), then the other
 * person's own AI assistant at the domain the person named (A2A, its card verified), then email
 * from the person's own assistant address. Whatever the route, the other side is only ever offered
 * a few free times on the person's own clock: never an event, a title, a limit or anything they
 * keep, so the part that talks to a peer holds nothing it must not say.
 * Nothing here sends: each route's own tool asks the person first, with the exact words.
 *
 * The errand keeps one status (`meetStages`), drawn in code from its record by `meetStatusLine`,
 * which each route's send moves on. A peer that answers `input-required` or `auth-required` has
 * asked the person something more: a question for their chat, never a yes (A2A section 7.6).
 */
import { isAddress, normalizeAddress } from "../agent-mail/address";
import type { offeredSkills } from "./a2a";
import { peerDomainOf } from "../ports/agent-peers";
import type { PeerTaskState } from "../ports/agent-peers";
import { shownIn } from "../work/slots";

/** The routes, in the order an errand tries them. */
export const meetRoutes = ["circle", "agent", "email"] as const;
export type MeetRoute = (typeof meetRoutes)[number];

/**
 * Where an errand stands. `found`: free times are ready and nothing was sent. `asked`: the route's
 * send went, after the person's yes. `question`: the other side asked something more, which is the
 * person's to answer in their own chat. `answered` and `declined`: the other side said.
 */
export const meetStages = [
  "found",
  "asked",
  "question",
  "answered",
  "declined",
] as const;
export type MeetStage = (typeof meetStages)[number];

/** A stage still waiting on someone: a later send may move it on. */
export const openMeetStages: readonly MeetStage[] = [
  "found",
  "asked",
  "question",
];

/** What a person said of how to reach someone: an email address, a domain, or neither. */
export interface MeetAddress {
  readonly email?: string | undefined;
  /** The domain another agent could be at: the email's own, or the one they named. */
  readonly domain?: string | undefined;
}

/** An address read from their words: an email address, or a bare domain; nothing else. */
export function meetAddressOf(raw: string | undefined): MeetAddress {
  const text = raw?.trim() ?? "";
  if (text === "") return {};
  if (isAddress(text)) {
    const email = normalizeAddress(text);
    return { email, domain: peerDomainOf(email.slice(email.indexOf("@") + 1)) };
  }
  if (text.includes("@")) return {};
  const domain = peerDomainOf(text);
  return domain === undefined ? {} : { domain };
}

/** The kinds of agent request a few free times answer. */
const meetingSkills: ReadonlySet<string> = new Set<
  (typeof offeredSkills)[number]
>(["request-meeting", "ask-availability"]);

/** Whether an agent's request, by the skill it named, is one a few free times answer. */
export function answeredWithTimes(skill: string | undefined) {
  return skill !== undefined && meetingSkills.has(skill);
}

/**
 * Free times as the other side reads them: each on the person's own clock with its zone named, and
 * as an exact UTC instant, so an agent on any clock reads the same moment.
 */
export function timesSaid(
  slots: readonly { readonly start: number }[],
  zone: string
) {
  return slots
    .map(
      (slot) =>
        `${shownIn(slot.start, zone)} (${new Date(slot.start).toISOString().slice(0, 16)}Z)`
    )
    .join("; ");
}

/** A template's `{{name}}` places filled; a place with no value is left as it was. */
export function filled(
  template: string,
  values: Readonly<Record<string, string>>
) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (place, name: string) => values[name] ?? place
  );
}

/** A peer's states that ask the person something: a question in their chat, never their yes. */
const asksThePerson: ReadonlySet<PeerTaskState> = new Set<PeerTaskState>([
  "input-required",
  "auth-required",
]);

/** Whether a peer's answer asks the person something more (A2A's two pauses). */
export function peerAsksThePerson(state: PeerTaskState | undefined) {
  return state !== undefined && asksThePerson.has(state);
}

/**
 * Where an errand stands after its route's send went. An agent's answer says more: done, declined,
 * or a question for the person; any other state is still waiting. An email or a circle ask waits.
 */
export function stageAfterSend(
  route: MeetRoute,
  peerState: PeerTaskState | undefined
): MeetStage {
  if (route !== "agent" || peerState === undefined) return "asked";
  if (peerAsksThePerson(peerState)) return "question";
  if (peerState === "completed") return "answered";
  if (
    peerState === "rejected" ||
    peerState === "failed" ||
    peerState === "canceled"
  ) {
    return "declined";
  }
  return "asked";
}

/** The words the status line is drawn from, from `config/copy.ts`. */
export interface MeetStatusCopy {
  readonly stages: Readonly<Record<MeetStage, string>>;
  readonly via: Readonly<Record<MeetRoute, string>>;
}

/** One errand, as its status line needs it. Never what either calendar holds. */
export interface MeetStatusInput {
  readonly route: MeetRoute;
  readonly stage: MeetStage;
  /** Who, as the person called them, or their address. */
  readonly who: string;
  /** The domain or address the route reaches; nothing for a circle. */
  readonly target: string;
  readonly minutes: number;
  readonly times: number;
}

/** The errand's one status, drawn from its record every time. */
export function meetStatusLine(copy: MeetStatusCopy, errand: MeetStatusInput) {
  const via = filled(copy.via[errand.route], { target: errand.target });
  return filled(copy.stages[errand.stage], {
    who: errand.who,
    via,
    minutes: String(errand.minutes),
    count: String(errand.times),
  });
}
