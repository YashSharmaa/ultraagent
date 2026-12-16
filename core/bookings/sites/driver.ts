/**
 * One booking flow on one site, through the browser port, by its recipe (decision BKR4). The
 * replay runs every step that commits nothing with no model in the loop and stops before each
 * press the gate's own floor reads as a commit. Each such press goes through `press`, which in
 * production is the commit gate bound to this booking (integration request BK-1), and only when
 * the page before it still holds what the person said yes to: no deposit they did not agree to,
 * and the time still there. A fault anywhere stops the flow without pressing, and a press whose
 * answer was lost is reported as such and never pressed again: the caller reads the booking back
 * first (BKR6). Pure apart from the ports it is given.
 */
import type { Money } from "../../ports/booking/offers";
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "../../ports/browser";
import type { Ctl } from "../../ports/common";
import { commits } from "../../browser/commit";
import { recipeSchema, recipeVersion } from "../../browser/recipes/recipe";
import type { Recipe } from "../../browser/recipes/recipe";
import { addressWithoutQuery } from "../../browser/recipes/record";
import { replayRecipe } from "../../browser/recipes/replay";
import type { ReplayPort } from "../../browser/recipes/replay";
import { handoverFor } from "../../browser/steps";
import type { PersonalKind } from "../../browser/steps";
import { saysNotBooked, timesIn } from "../reading";
import type { FlowSiteProfile, SiteFlowName, SiteProfile } from "./profile";
import { siteFlowsOf } from "./profile";

/** What a site's press is bound to. Every press of one flow is bound to the same. */
export interface SiteBinding {
  readonly action: SiteFlowName;
  readonly venueName: string;
  /** Local, YYYY-MM-DDTHH:MM: the new time, for a change. */
  readonly at: string;
  readonly partySize: number;
  /** The most they agreed to as a deposit. Undefined means none. */
  readonly deposit?: Money | undefined;
  /** The most they agreed to as a no-show or late-cancel fee. Undefined means none (C3F5). */
  readonly noShowFee?: Money | undefined;
  readonly approvalId: string;
}

export interface SitePress {
  readonly action: PageAction;
  readonly target: ElementTarget;
  readonly page: PageSnapshot;
  readonly binding: SiteBinding;
}

export interface SiteRun {
  readonly port: ReplayPort;
  readonly sessionId: string;
  readonly ctl: Ctl;
  readonly profile: SiteProfile | FlowSiteProfile;
  readonly flow: SiteFlowName;
  /** The venue's own page for a booking, or the booking's manage page for a change or cancel. */
  readonly start: string;
  readonly values: Readonly<Record<string, string>>;
  readonly binding: SiteBinding;
  /** Whether this detail of theirs may go into this site: `share_details` said yes. */
  readonly mayShare: (kind: PersonalKind) => boolean;
  /** The run's one site, allowed in the market, by the domain table and the real-site rule. */
  readonly mayGo: (address: string) => Promise<boolean>;
  /** Called just before a press that commits, so the attempt is on record before it can book. */
  readonly beforePress: () => Promise<void>;
  /** The press itself, through the commit gate. Throws if the gate says no or the press is lost. */
  readonly press: (press: SitePress) => Promise<ActOutcome>;
}

export type SiteOutcome =
  /** Every commit of the flow pressed. `page` is the page after the last: the proof reads it. */
  | {
      readonly kind: "pressed";
      readonly page: PageSnapshot;
      readonly presses: number;
    }
  | {
      readonly kind: "deposit_asked";
      readonly deposit: Money | undefined;
      readonly noShowFee?: Money | undefined;
      readonly page: PageSnapshot;
    }
  | {
      readonly kind: "slot_gone";
      /** Local clock times the page still offers, HH:MM. */
      readonly alternatives: readonly string[];
    }
  | { readonly kind: "share_first"; readonly detail: PersonalKind | undefined }
  /** A step was not as recorded, before any press: the run's model explores from here. */
  | {
      readonly kind: "stale";
      readonly step: number;
      readonly cause: string;
      readonly pressesBefore: number;
    }
  | { readonly kind: "handover"; readonly reason: string }
  | { readonly kind: "refused"; readonly reason: string }
  /** A press was sent and its answer lost. It may have booked: read it back, never press again. */
  | { readonly kind: "press_lost"; readonly presses: number };

/** A recipe's flow name for a site flow: `book_table`. */
const flowName = (flow: SiteFlowName) => `${flow}_table`;

const minorOf = (amount: string, currency: string) => {
  const value = Number(amount.replace(",", "."));
  const digits = currency === "JPY" ? 0 : 2;
  return Math.round(value * 10 ** digits);
};

function currencyOf(text: string, fallback: string) {
  if (/₹|\bINR\b|\bRs\.?/u.test(text)) return "INR";
  if (/€|\bEUR\b/u.test(text)) return "EUR";
  if (/£|\bGBP\b/u.test(text)) return "GBP";
  if (/\$|\bUSD\b/u.test(text)) return fallback === "USD" ? "USD" : fallback;
  return fallback;
}

/** A deposit the page asks for, read by the site's own words. */
export function depositOn(
  profile: Pick<SiteProfile, "deposit">,
  text: string,
  fallbackCurrency: string,
  partySize: number
): Money | "unread" | undefined {
  return moneyOn(profile.deposit, text, fallbackCurrency, partySize);
}

/**
 * A no-show or late-cancel fee the page names, read by the site's own words as a deposit is: a
 * card guarantee's fee is asked like a deposit (C3F5, finding 187).
 */
export function noShowFeeOn(
  profile: Pick<SiteProfile, "noShowFee">,
  text: string,
  fallbackCurrency: string,
  partySize: number
): Money | "unread" | undefined {
  return profile.noShowFee === undefined
    ? undefined
    : moneyOn(profile.noShowFee, text, fallbackCurrency, partySize);
}

/** An amount the page names by these words; its first group that matched is the amount. */
function moneyOn(
  words: RegExp,
  text: string,
  fallbackCurrency: string,
  partySize: number
): Money | "unread" | undefined {
  const match = words.exec(text);
  if (!match) return undefined;
  // A group that did not take part is undefined, whatever the array's type says.
  const groups: readonly (string | undefined)[] = match.slice(1);
  const amount = groups.find((group) => group !== undefined);
  if (amount === undefined) return "unread";
  const currency = currencyOf(match[0], fallbackCurrency);
  // "$25 per person": the whole table's deposit is what they are asked to agree to.
  const after = text.slice(
    match.index + match[0].length,
    match.index + match[0].length + 24
  );
  // A fee named after its amount ("$25 per person no-show fee") says "per person" inside the match.
  const inside = match[0].slice(match[0].indexOf(amount) + amount.length);
  const each =
    /^\s*(?:per (?:person|guest|head|diner|cover)|pp\b|each\b|\/\s*(?:person|guest))/iu.test(
      after
    ) ||
    /^\s*(?:per (?:person|guest|head|diner|cover)|pp\b|each\b|\/\s*(?:person|guest))/iu.test(
      inside
    );
  return {
    amountMinor: minorOf(amount, currency) * (each ? partySize : 1),
    currency,
  };
}

function covers(agreed: Money | undefined, asked: Money | "unread") {
  if (asked === "unread" || agreed === undefined) return false;
  return (
    agreed.currency === asked.currency &&
    asked.amountMinor <= agreed.amountMinor
  );
}

/** The times a slots page still offers, from its buttons' labels. */
function offeredTimes(page: PageSnapshot) {
  const times = new Set<string>();
  for (const element of page.elements) {
    if (element.role !== "button" || element.disabled === true) continue;
    for (const time of timesIn(element.name)) times.add(time);
  }
  return [...times].toSorted();
}

export async function runSiteFlow(
  run: SiteRun,
  fallbackCurrency: string
): Promise<SiteOutcome> {
  const flow = siteFlowsOf(run.profile)[run.flow];
  let steps = flow.steps;
  let start = addressWithoutQuery(run.start);
  let presses = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Each part of the flow starts where the press before it left the page. */
  for (let part = 0; part < 6; part += 1) {
    const recipe: Recipe = recipeSchema.parse({
      version: recipeVersion,
      site: run.profile.sites[0] ?? run.profile.id,
      flow: flowName(run.flow),
      start,
      steps,
      slots: flow.slots,
    });
    const result = await replayRecipe({
      port: run.port,
      sessionId: run.sessionId,
      ctl: run.ctl,
      recipe,
      values: run.values,
      guard: {
        commits: (_action, target) =>
          commits({ role: target.role, name: target.name }),
        mayShare: (_target, kind) => run.mayShare(kind),
        mayGo: run.mayGo,
      },
    });
    const handover = handoverFor(result.page.signals);
    if (handover) return { kind: "handover", reason: handover.reason };

    if (result.outcome === "refused") {
      if (result.why === "share_first") {
        return { kind: "share_first", detail: result.kind };
      }
      return { kind: "refused", reason: result.why };
    }
    if (result.outcome === "failed") {
      const step = steps[result.step];
      const choosing =
        step !== undefined && "at" in step && step.at.slot === "choice";
      if (
        (choosing && result.cause === "missing") ||
        saysNotBooked(result.page.text)
      ) {
        return { kind: "slot_gone", alternatives: offeredTimes(result.page) };
      }
      // A login wall before any press is the person's to pass, never a stale recipe for the
      // run's model to explore (round 2b, RS-6; decision MKI3). Nothing here logs in.
      if (presses === 0 && result.page.signals.login) {
        return { kind: "handover", reason: "login" };
      }
      return {
        kind: "stale",
        step: result.step,
        cause: result.cause,
        pressesBefore: presses,
      };
    }
    if (result.outcome === "done") {
      return presses > 0
        ? { kind: "pressed", page: result.page, presses }
        : {
            kind: "stale",
            step: steps.length,
            cause: "no_commit",
            pressesBefore: 0,
          };
    }

    // At a press that commits. The page must still be the one they said yes to.
    const page = await run.port.observe(run.sessionId, run.ctl);
    if (saysNotBooked(page.text)) {
      return { kind: "slot_gone", alternatives: offeredTimes(page) };
    }
    const deposit = depositOn(
      run.profile,
      page.text,
      fallbackCurrency,
      run.binding.partySize
    );
    if (deposit !== undefined && !covers(run.binding.deposit, deposit)) {
      return {
        kind: "deposit_asked",
        deposit: deposit === "unread" ? undefined : deposit,
        page,
      };
    }
    const noShowFee = noShowFeeOn(
      run.profile,
      page.text,
      fallbackCurrency,
      run.binding.partySize
    );
    if (noShowFee !== undefined && !covers(run.binding.noShowFee, noShowFee)) {
      return {
        kind: "deposit_asked",
        deposit: undefined,
        noShowFee: noShowFee === "unread" ? undefined : noShowFee,
        page,
      };
    }
    await run.beforePress();
    let outcome: ActOutcome;
    try {
      outcome = await run.press({
        action: result.action,
        target: result.target,
        page,
        binding: run.binding,
      });
    } catch {
      return { kind: "press_lost", presses: presses + 1 };
    }
    presses += 1;
    const after = await run.port.observe(run.sessionId, run.ctl);
    const rest = steps.slice(result.step + 1);
    if (rest.length === 0) return { kind: "pressed", page: after, presses };
    steps = rest;
    start = addressWithoutQuery(outcome.url || after.url);
  }
  return { kind: "refused", reason: "too_many_parts" };
}
