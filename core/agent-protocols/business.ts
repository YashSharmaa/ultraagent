/**
 * Errands with businesses, the pure half (agents round 2, step s2; decisions AGR-s2-1 to AGR-s2-5). A business is reached by its own AI agent first, where
 * its domain serves a card that verifies (A2A) or a UCP profile naming one, and by email
 * otherwise; nothing here sends: each route's own tool asks the person first, with the exact
 * words. The words to a business are written in code from the person's own ask and nothing else:
 * never a limit, a calendar or anything kept about them.
 *
 * Two kinds of errand share one record and one status line:
 * - Quotes (`quote`): at least three businesses are asked before any quote is shown, and at least
 *   two are shown side by side, never one alone, so the first offer does not anchor the choice
 *   (Magentic Marketplace's first-offer bias).
 * - Support (`refund`, `cancel`, `order`): the business's agent first, with email kept as the
 *   fallback inside the same errand, so a refusal or silence moves it on, not a new errand.
 *
 * A table's booking takes the agent first too (`core/bookings/routes.ts`), and keeps a `book`
 * errand for its status while the agent is asked.
 */
import { filled, stageAfterSend } from "./find-time";
import type { MeetStage } from "./find-time";
import { openMailbox, registrableDomain } from "../monitors/errand";
import type { PeerTaskState } from "../ports/agent-peers";

export const businessKinds = [
  "book",
  "quote",
  "refund",
  "cancel",
  "order",
] as const;
export type BusinessKind = (typeof businessKinds)[number];

/** The kinds a business's support answers: its agent first, then email. */
const supportKinds = ["refund", "cancel", "order"] as const;
export type SupportKind = (typeof supportKinds)[number];

export const isSupportKind = (kind: BusinessKind): kind is SupportKind =>
  supportKinds.some((each) => each === kind);

/** How a business is reached: its own AI agent, or email. */
export const businessRoutes = ["agent", "email"] as const;
export type BusinessRoute = (typeof businessRoutes)[number];

/** Where a business's agent was found: its own card, or the card its UCP profile names. */
type AgentVia = "card" | "ucp";

/** A business's agent, verified on its own origin: the host its card is at. */
export interface BusinessAgent {
  readonly domain: string;
  readonly via: AgentVia;
}

/**
 * Where each business stands, in the find-time errand's own words: `found` (words ready, nothing
 * sent), `asked`, `question` (it asked the person something more: a question for their chat,
 * never a yes), `answered`, `declined`. `waiting` is a fallback kept for later in a support errand.
 */
export const targetStages = [
  "waiting",
  "found",
  "asked",
  "question",
  "answered",
  "declined",
] as const;
export type TargetStage = (typeof targetStages)[number];

/** Stages a later send may move on. */
export const openTargetStages: readonly TargetStage[] = [
  "found",
  "asked",
  "question",
];

/** Where a business stands after its route's send went, as find-time reads a peer's answer. */
export function targetStageAfterSend(
  route: BusinessRoute,
  peerState: PeerTaskState | undefined
): Extract<TargetStage, MeetStage> {
  return stageAfterSend(route, peerState);
}

/** A quote a business gave, as read from its own answer: its words, never the person's. */
interface Quote {
  readonly amountMinor: number;
  readonly currency: string;
  readonly terms?: string | undefined;
}

/** One business in an errand. */
export interface BusinessTarget {
  readonly route: BusinessRoute;
  /** The agent's host, or the email address. */
  readonly target: string;
  /** What the person called it, or its address. */
  readonly label: string;
  readonly stage: TargetStage;
  readonly quote?: Quote | undefined;
}

/** How many to ask and show, from `agentProtocols.business` in `config/settings.ts`. */
export interface QuoteRules {
  readonly askAtLeast: number;
  readonly showAtLeast: number;
}

const sent = (target: BusinessTarget) =>
  target.stage !== "found" && target.stage !== "waiting";

/** Whether the business was sent the ask, so an answer from it can be taken (AGR-s2-8). */
export const wasSent = sent;

/** How many businesses these routes reach: one per label (`asBusinesses` gives each its own). */
const labelsOf = (targets: readonly BusinessTarget[]) =>
  new Set(targets.map((target) => target.label)).size;

/** A domain as written, lower case, with no scheme, path, port or trailing dot. */
function hostOf(text: string) {
  const bare = text
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, "")
    .replace(/[/?#:].*$/su, "")
    .replace(/\.+$/u, "");
  return bare === "" ? undefined : bare;
}

/**
 * The names one business is known by (rule 3, AGR-s2-7): the registrable domain of its site or of
 * its address, so `acme.example`, `www.acme.example` and `sales@acme.example` are one; at a mailbox
 * anyone can open an address at (`openMailbox`), the whole address, since the domain names nobody.
 */
function namesOf(value: string) {
  const text = value.trim().toLowerCase();
  const at = text.lastIndexOf("@");
  const isMail = at > 0 && !text.includes("://");
  const host = hostOf(isMail ? text.slice(at + 1) : text);
  const site = registrableDomain(host);
  if (site === undefined) return [`name:${text}`];
  if (isMail && openMailbox(site)) return [`mail:${text}`];
  return [`site:${site}`];
}

/**
 * Every name a business in an errand is known by: what the person named, and where it is reached
 * (an agent's exact host, which only one business can be sent to as itself, or an address's names).
 */
function keysOf(target: Omit<BusinessTarget, "stage">) {
  return new Set([
    ...namesOf(target.label),
    ...(target.route === "agent"
      ? [`agent:${target.target}`]
      : namesOf(target.target)),
  ]);
}

/** Whether what they named is a business these routes already reach, by any of its names. */
export function reachedAmong(
  named: string,
  targets: readonly Omit<BusinessTarget, "stage">[]
) {
  const names = namesOf(named);
  return targets.some((target) => {
    const keys = keysOf(target);
    return names.some((name) => keys.has(name));
  });
}

/**
 * The businesses among these routes (rule 3, AGR-s2-7): routes that share any name are one
 * business, each carrying the first label it was named by, and a route reached twice is one route.
 * In the order given, so each business's first route is the one asked and the rest wait behind it.
 */
export function asBusinesses<T extends Omit<BusinessTarget, "stage">>(
  targets: readonly T[]
): T[] {
  const groups: { keys: Set<string>; label: string }[] = [];
  const out: T[] = [];
  for (const target of targets) {
    const keys = keysOf(target);
    const joined = groups.filter((group) =>
      [...keys].some((key) => group.keys.has(key))
    );
    const [first, ...rest] = joined;
    const group = first ?? { keys: new Set<string>(), label: target.label };
    if (first === undefined) groups.push(group);
    // Two businesses this route shows to be one become one, under the first's label.
    for (const other of rest) {
      for (const key of other.keys) group.keys.add(key);
      groups.splice(groups.indexOf(other), 1);
      for (const [index, each] of out.entries()) {
        if (each.label === other.label) {
          out[index] = Object.assign({}, each, { label: group.label });
        }
      }
    }
    for (const key of keys) group.keys.add(key);
    const same = out.some(
      (each) => each.route === target.route && each.target === target.target
    );
    if (!same) out.push(Object.assign({}, target, { label: group.label }));
  }
  return out;
}

/**
 * What a quote errand may say now (rule 3): `ask_more` until at least `askAtLeast` businesses have
 * been sent the ask; `waiting` until at least `showAtLeast` quoted; then `show`, every quote that
 * came back, cheapest first within a currency, never one alone. `too_few` is every business asked
 * having answered with fewer than `showAtLeast` quotes: the person is told so and offered more
 * places, and no single quote is offered as the pick.
 */
export function quoteVerdict(
  targets: readonly BusinessTarget[],
  rules: QuoteRules
):
  | { readonly kind: "ask_more"; readonly asked: number; readonly need: number }
  | {
      readonly kind: "waiting";
      readonly asked: number;
      readonly quoted: number;
    }
  | {
      readonly kind: "too_few";
      readonly asked: number;
      readonly quoted: number;
    }
  | {
      readonly kind: "show";
      readonly asked: number;
      readonly quotes: readonly BusinessTarget[];
    } {
  // Counted by business, never by route: one business is one, however it was reached (AGR-s2-7).
  const asked = labelsOf(targets.filter(sent));
  const quoted = targets.filter(
    (target, index) =>
      target.stage === "answered" &&
      target.quote !== undefined &&
      targets.findIndex(
        (each) =>
          each.label === target.label &&
          each.stage === "answered" &&
          each.quote !== undefined
      ) === index
  );
  if (asked < rules.askAtLeast) {
    return { kind: "ask_more", asked, need: rules.askAtLeast - asked };
  }
  if (quoted.length >= rules.showAtLeast) {
    return {
      kind: "show",
      asked,
      quotes: quoted.toSorted(
        (a, b) =>
          (a.quote?.currency ?? "").localeCompare(b.quote?.currency ?? "") ||
          (a.quote?.amountMinor ?? 0) - (b.quote?.amountMinor ?? 0)
      ),
    };
  }
  const settled = targets.every(
    (target) =>
      !sent(target) ||
      target.stage === "answered" ||
      target.stage === "declined"
  );
  return settled
    ? { kind: "too_few", asked, quoted: quoted.length }
    : { kind: "waiting", asked, quoted: quoted.length };
}

/**
 * A support errand's next business once the one asked could not help or said nothing: the first
 * fallback still waiting, or none. A quote errand has no fallback: every business is asked.
 */
export function nextFallback(targets: readonly BusinessTarget[]) {
  const active = targets.find((target) => target.stage !== "waiting");
  if (active !== undefined && active.stage !== "declined") return undefined;
  return targets.find((target) => target.stage === "waiting");
}

/** The words a business is sent and the status line, from `config/copy.ts`. */
export interface BusinessCopy {
  readonly words: Readonly<Record<BusinessKind, string>>;
  readonly subjects: Readonly<Record<BusinessKind, string>>;
  readonly titles: Readonly<Record<BusinessKind, string>>;
  readonly quoteLine: string;
  readonly supportLine: string;
  readonly stages: Readonly<Record<TargetStage, string>>;
  readonly via: Readonly<Record<BusinessRoute, string>>;
  readonly fallback: string;
  /** Said once the business asked could not help. */
  readonly fallbackNow: string;
}

/** The ask to a business: the kind's words, filled from the person's own ask alone. */
export function businessWords(
  copy: BusinessCopy,
  kind: BusinessKind,
  values: Readonly<Record<string, string>>
) {
  return filled(copy.words[kind], values);
}

/** The errand's one status line, drawn from its record every time. */
export function businessStatusLine(
  copy: BusinessCopy,
  errand: {
    readonly kind: BusinessKind;
    readonly what: string;
    readonly targets: readonly BusinessTarget[];
  }
) {
  const title = filled(copy.titles[errand.kind], { what: errand.what });
  if (errand.kind === "quote") {
    return filled(copy.quoteLine, {
      title,
      // By business, never by route: its email kept behind its agent is not one more business.
      asked: String(labelsOf(errand.targets.filter(sent))),
      count: String(labelsOf(errand.targets)),
      quoted: String(
        labelsOf(errand.targets.filter((target) => target.quote !== undefined))
      ),
    });
  }
  const active =
    errand.targets.find(
      (target) => target.stage !== "waiting" && target.stage !== "declined"
    ) ??
    errand.targets.findLast((target) => target.stage !== "waiting") ??
    errand.targets[0];
  if (active === undefined) return title;
  const line = filled(copy.supportLine, {
    title,
    stage: copy.stages[active.stage],
    via: filled(copy.via[active.route], { target: active.target }),
  });
  // A fallback still waiting is said while the business asked has not answered.
  const next =
    active.stage === "answered"
      ? undefined
      : errand.targets.find((target) => target.stage === "waiting");
  return next === undefined
    ? line
    : `${line}${filled(
        active.stage === "declined" ? copy.fallbackNow : copy.fallback,
        { target: next.target }
      )}`;
}
