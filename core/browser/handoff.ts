/**
 * Handing the browser to the person and back, as pure rules: the states a live link moves
 * through, its timers, whether a market and a site allow it for a reason, the fixed result the
 * worker's model gets afterwards, and what a chat word means while it is open. Nothing here keeps
 * or reads what they typed: the model learns an outcome, a site, a whole number of minutes, what
 * the page shows now, how many fields they filled, and the label of a button they pressed
 * (decisions BW11 and BW12).
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { foundersSignedIn } from "../compliance/blocks";
import type { Signoff } from "../compliance/ladder";
import type { ControlPlane } from "../control-plane/types";
import type { PageSnapshot } from "../ports/browser";
import type { HandoffReason, PressedCommit } from "../ports/browser-live";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { domainPolicyFor, hostOfAddress, siteOf } from "./domains";
import { browserPurposeRefusal } from "./live-policy";

type MarketConfig = ControlPlane["markets"][string];

// States and endings -----------------------------------------------------------------

/** A link's life. `offered` and `opened` are open; every other state is final. */
export const handoffStates = [
  "offered",
  "opened",
  "returned",
  "finished_by_person",
  "cancelled",
  "expired",
  "abandoned",
  "gone",
] as const;
export type HandoffState = (typeof handoffStates)[number];

/** How a handoff ended, as the worker's question is answered. Each is an option id. */
export const handoffOutcomes = [
  "handed_back",
  "finished_by_person",
  "cancelled",
  "expired",
  "abandoned",
  "gone",
] as const;
export type HandoffOutcome = (typeof handoffOutcomes)[number];

/** The state a row settles in for each ending. */
export const settledStateOf: Readonly<
  Record<HandoffOutcome, Exclude<HandoffState, "offered" | "opened">>
> = {
  handed_back: "returned",
  finished_by_person: "finished_by_person",
  cancelled: "cancelled",
  expired: "expired",
  abandoned: "abandoned",
  gone: "gone",
};

export function isOpenState(state: HandoffState) {
  return state === "offered" || state === "opened";
}

/** What can happen to a handoff. Timers are events too, so one table decides every move. */
export const handoffEvents = [
  "open",
  "move_device",
  "hand_back",
  "finish_myself",
  "stop",
  "link_ran_out",
  "session_ran_out",
  "idle_out",
  "browser_gone",
] as const;
export type HandoffEvent = (typeof handoffEvents)[number];

/**
 * The state after an event, or undefined when the event does not apply there. A final state
 * never moves again, so a late tap or a timer firing twice changes nothing.
 */
export function nextState(
  state: HandoffState,
  event: HandoffEvent
): HandoffState | undefined {
  if (!isOpenState(state)) return undefined;
  switch (event) {
    case "open":
      return state === "offered" ? "opened" : undefined;
    case "move_device":
      return state === "opened" ? "opened" : undefined;
    // "Done" means something only once they have had it in their hands.
    case "hand_back":
      return state === "opened" ? "returned" : undefined;
    case "finish_myself":
      return state === "opened" ? "finished_by_person" : undefined;
    case "stop":
      return "cancelled";
    case "link_ran_out":
      return state === "offered" ? "expired" : undefined;
    case "session_ran_out":
      return state === "opened" ? "expired" : undefined;
    // Never resumed on its own: they may be halfway through a password.
    case "idle_out":
      return state === "opened" ? "abandoned" : undefined;
    case "browser_gone":
      return "gone";
  }
  return undefined;
}

export function outcomeOfState(
  state: HandoffState
): HandoffOutcome | undefined {
  switch (state) {
    case "returned":
      return "handed_back";
    case "finished_by_person":
    case "cancelled":
    case "expired":
    case "abandoned":
    case "gone":
      return state;
    case "offered":
    case "opened":
      return undefined;
  }
  return undefined;
}

// Timers (plan 3.12) -----------------------------------------------------------------

const minute = 60_000;

export const handoffTimers = {
  /** A link not opened in this long runs out. */
  linkMs: 10 * minute,
  /** An open session is capped here. */
  sessionMs: 15 * minute,
  /** One extension, once, when they ask for more time. */
  extensionMs: 10 * minute,
  /** Before the cap, they are told this much is left. */
  warnBeforeEndMs: 3 * minute,
  /** A dropped socket comes back on the same device key inside this. */
  socketGraceMs: 90_000,
  /** No input this long: "Still there?". */
  idleAskMs: 4 * minute,
  /** No input this long: abandoned. */
  idleEndMs: 6 * minute,
  /** After expiry or abandonment the browser is kept this long, then destroyed. */
  keepBrowserMs: 10 * minute,
  /** The phone has this long to present its device key on a new socket. */
  socketKeyMs: 2000,
} as const;

/** What a market says about the times, never longer than the fixed ones. */
export function timersFor(market: MarketConfig) {
  const live = market.browser?.liveView;
  return {
    ...handoffTimers,
    linkMs: Math.min(handoffTimers.linkMs, (live?.linkMinutes ?? 10) * minute),
    sessionMs: Math.min(
      handoffTimers.sessionMs,
      (live?.sessionMinutes ?? 15) * minute
    ),
  };
}

/** The times a handoff keeps, as the row holds them. */
export interface HandoffClock {
  readonly state: HandoffState;
  readonly linkExpiresAt: number;
  /** Set when it opens. */
  readonly sessionEndsAt?: number | undefined;
  /** The last input from the phone, or when it opened. */
  readonly lastInputAt?: number | undefined;
  readonly extended?: boolean | undefined;
  /** When the phone's socket dropped, if it is down. */
  readonly droppedAt?: number | undefined;
}

/** What a clock says should happen now, if anything: the first rule that applies, in order. */
export type HandoffDue =
  | { readonly kind: "end"; readonly event: HandoffEvent }
  | {
      readonly kind: "say";
      readonly line: "time_left" | "still_there" | "pick_up";
    }
  | undefined;

export function dueAt(clock: HandoffClock, now: number): HandoffDue {
  if (clock.state === "offered") {
    return now >= clock.linkExpiresAt
      ? { kind: "end", event: "link_ran_out" }
      : undefined;
  }
  if (clock.state !== "opened") return undefined;
  if (clock.sessionEndsAt !== undefined && now >= clock.sessionEndsAt) {
    return { kind: "end", event: "session_ran_out" };
  }
  const idleSince = clock.lastInputAt ?? now;
  if (now - idleSince >= handoffTimers.idleEndMs) {
    return { kind: "end", event: "idle_out" };
  }
  if (
    clock.droppedAt !== undefined &&
    now - clock.droppedAt >= handoffTimers.socketGraceMs
  ) {
    return { kind: "say", line: "pick_up" };
  }
  if (now - idleSince >= handoffTimers.idleAskMs) {
    return { kind: "say", line: "still_there" };
  }
  if (
    clock.sessionEndsAt !== undefined &&
    clock.sessionEndsAt - now <= handoffTimers.warnBeforeEndMs
  ) {
    return { kind: "say", line: "time_left" };
  }
  return undefined;
}

/** "Need more time?": once, by ten minutes, and never past the browser's own cap. */
export function extendedEnd(
  clock: HandoffClock,
  browserEndsAt: number
): number | undefined {
  if (clock.state !== "opened" || clock.extended || !clock.sessionEndsAt) {
    return undefined;
  }
  return Math.min(
    clock.sessionEndsAt + handoffTimers.extensionMs,
    browserEndsAt
  );
}

// Who may hand what over (plan 3.15) -------------------------------------------------

/**
 * What a market lets happen at a wall, for this site and reason.
 * - `live`: hand them the live view. `agentContinues` says whether the agent may carry on after
 *   a login or a code; where it may not, they finish the job themselves.
 * - `link`: the site never gets a live view; they get the site's own link.
 * - `off`: the live view is off here, or for this reason. The old stop line and the site link.
 */
export type HandoffVerdict =
  | {
      readonly kind: "live";
      readonly agentContinues: boolean;
      readonly keepSignedIn: boolean;
    }
  | { readonly kind: "link"; readonly code: string }
  | { readonly kind: "off"; readonly code: string };

const signedInReasons: ReadonlySet<HandoffReason> = new Set([
  "login",
  "two_factor",
  "three_ds",
]);

export function handoffAllowed(
  world: {
    readonly plane: Pick<ControlPlane, "browser" | "markets" | "regimes">;
    readonly now: number;
    readonly signoffs?: readonly Signoff[] | undefined;
  },
  marketId: string,
  pageUrl: string,
  reason: HandoffReason
): HandoffVerdict {
  const market = world.plane.markets[marketId];
  if (!market) return { kind: "off", code: "market.unknown" };
  const host = hostOfAddress(pageUrl);
  if (!host) return { kind: "link", code: "site.unknown" };
  const { policy } = domainPolicyFor(
    host,
    world.plane.browser.domains,
    world.plane.browser.stops
  );
  if (policy !== "allow") return { kind: "link", code: `site.${policy}` };
  const refused = browserPurposeRefusal(world, marketId, market, {
    kind: "live_view",
    reason,
  });
  if (refused) return { kind: "off", code: refused.code };
  const live = market.browser?.liveView;
  // A login or a code where logged-in steps may not follow is theirs to finish (plan 3.15, India).
  // At `internal` the founders' own errands carry on signed in (their ruling N6, decision SW2).
  const agentContinues =
    !signedInReasons.has(reason) ||
    (live?.agentContinuesSignedIn === true &&
      (market.accountAutomation !== "off" || foundersSignedIn(market)));
  // A kept sign-in is the agent carrying on signed in, in a later job, so it needs what that
  // needs: a market where the agent may carry on signed in at all. India never may (CB2).
  const keepSignedIn =
    agentContinues &&
    live?.agentContinuesSignedIn === true &&
    market.accountAutomation !== "off" &&
    browserPurposeRefusal(world, marketId, market, {
      kind: "keep_signed_in",
      origin: pageUrl,
    }) === undefined;
  return { kind: "live", agentContinues, keepSignedIn };
}

/**
 * Whether a handoff already open has to end now: the live view switched off in its market or
 * for its reason (`pnpm ctl set markets.<id>.features.liveView false`), or its site stopped or
 * held back since it was offered. Undefined means it may go on; otherwise the refusal's code.
 * The site is the one the worker's question named, so a host left out checks the market alone
 * (decision CB1).
 */
export function handoffWithdrawn(
  world: {
    readonly plane: Pick<ControlPlane, "browser" | "markets" | "regimes">;
    readonly now: number;
    readonly signoffs?: readonly Signoff[] | undefined;
  },
  marketId: string,
  site: string | undefined,
  reason: HandoffReason
): string | undefined {
  const market = world.plane.markets[marketId];
  if (!market) return "market.unknown";
  if (site === undefined) {
    return browserPurposeRefusal(world, marketId, market, {
      kind: "live_view",
      reason,
    })?.code;
  }
  const verdict = handoffAllowed(world, marketId, `https://${site}/`, reason);
  return verdict.kind === "live" ? undefined : verdict.code;
}

// The reason, checked against the page (plan 3.3 step 2) --------------------------------

const threeDsWords =
  /\b(?:3-?d ?secure|verified by visa|visa secure|mastercard (?:id check|securecode)|safekey|protectbuy|authenticate (?:this|your) (?:payment|purchase))\b/iu;

/** Kinds of field a person might rather fill themselves. */
const personalFieldKinds: ReadonlySet<string> = new Set([
  "email",
  "tel",
  "name",
  "given-name",
  "family-name",
  "address",
  "street-address",
  "postal-code",
  "bday",
  "text",
]);

/**
 * Whether the page itself bears out the reason the model gave, by its own structure. The model's
 * word alone hands nothing over. `person_asked` is the person's call and has no page signal; the
 * market decides whether it is on at all.
 */
export function reasonShown(
  reason: HandoffReason,
  page: Pick<PageSnapshot, "signals" | "text" | "elements">
): boolean {
  switch (reason) {
    case "captcha":
      return page.signals.captcha;
    case "two_factor":
      return page.signals.twoFactor;
    case "login":
      return page.signals.login;
    case "three_ds":
      return page.signals.twoFactor || threeDsWords.test(page.text);
    case "details":
      return page.elements.some(
        (element) =>
          element.role === "textbox" &&
          element.disabled !== true &&
          personalFieldKinds.has(element.fieldKind ?? "text")
      );
    case "person_asked":
      return true;
  }
  return false;
}

// What the model gets afterwards (plan 3.9) -------------------------------------------

/** The fixed notes, by ending. Said to the model only; the person's line is in config copy. */
export const handoffNotes: Readonly<Record<HandoffOutcome, string>> = {
  handed_back:
    "What they typed is hidden from you and stays hidden. Read the page with browser_snapshot before acting. Do not press anything that commits unless they ask again.",
  finished_by_person:
    "They finished it themselves. Claim nothing, close nothing, report that it is theirs.",
  cancelled:
    "They stopped it. Do nothing more on this site. Report that they stopped it.",
  expired: "They did not open it. Do nothing more on this site.",
  abandoned:
    "They opened it and went quiet, so it was not handed back. Do not touch this browser again. Report that it is waiting on them.",
  gone: "The browser closed while they had it. Report that, and do not start another for this.",
};

export interface HandoffSummary {
  readonly outcome: HandoffOutcome;
  readonly reason: HandoffReason;
  readonly site: string;
  readonly minutes: number;
  readonly page_now?:
    | { readonly origin: string; readonly title: string }
    | undefined;
  readonly still_showing?:
    | {
        readonly login: boolean;
        readonly captcha: boolean;
        readonly code: boolean;
      }
    | undefined;
  readonly fields_they_filled?: number | undefined;
  readonly they_pressed?:
    | { readonly label: string; readonly commits: true }
    | null
    | undefined;
  readonly note: string;
}

/** Page words are the page's own: framed, stripped of tags and cut. Never a path or a query. */
function pageData(text: string, most: number) {
  return `<page_data>${asUntrustedData(text).slice(0, most)}</page_data>`;
}

/**
 * The one result the worker's model gets back, built here and nowhere else. It holds no path,
 * query, field name, value, device or timing finer than a minute.
 */
export function handoffSummary(input: {
  readonly outcome: HandoffOutcome;
  readonly reason: HandoffReason;
  readonly pageUrl: string;
  readonly heldMs: number;
  readonly page?: Pick<PageSnapshot, "url" | "title" | "signals"> | undefined;
  readonly filled?: number | undefined;
  readonly pressed?: PressedCommit | null | undefined;
}): HandoffSummary {
  const host = hostOfAddress(input.pageUrl);
  const site = host ? siteOf(host) : "";
  const minutes = Math.max(0, Math.round(input.heldMs / minute));
  const base = {
    outcome: input.outcome,
    reason: input.reason,
    site,
    minutes,
    note: handoffNotes[input.outcome],
  };
  if (input.outcome !== "handed_back") return base;
  const page = input.page;
  let origin = "";
  if (page) {
    try {
      origin = new URL(page.url).origin;
    } catch {
      origin = "";
    }
  }
  return {
    ...base,
    page_now: page ? { origin, title: pageData(page.title, 120) } : undefined,
    still_showing: page
      ? {
          login: page.signals.login,
          captcha: page.signals.captcha,
          code: page.signals.twoFactor,
        }
      : undefined,
    fields_they_filled: Math.max(0, Math.trunc(input.filled ?? 0)),
    they_pressed: input.pressed
      ? { label: pageData(input.pressed.label, 80), commits: true }
      : null,
  };
}

// Chat words while it is open (plan 3.12) ---------------------------------------------

/** What a chat message means while a handoff is open. Anything else is a normal turn. */
export type HandoffChatWord =
  | "done"
  | "stop"
  | "more_time"
  | "you_do_it"
  | "mine";

const wordLists: readonly (readonly [HandoffChatWord, RegExp])[] = [
  [
    "stop",
    /^(?:stop|cancel|stop it|cancel it|stop that|cancel that|never ?mind|forget it|don'?t|abort|quit|end it|close it|रुको|बंद करो|रहने दो|ruko|band karo|rehne do)$/u,
  ],
  [
    "done",
    /^(?:done|i'?m done|all done|done now|finished|i'?ve finished|i finished|your turn|over to you|back to you|handed back|हो गया|ho gaya|ho gya|kar diya)$/u,
  ],
  [
    "mine",
    /^(?:i'?ll (?:do|finish) it (?:myself|on my own)|i'?ll finish it|leave it to me|i'?ll take it from here|i got it from here)$/u,
  ],
  [
    "you_do_it",
    /^(?:you do it|can you do it|do it for me|you do that|you finish it|can'?t you do it)$/u,
  ],
  [
    "more_time",
    /^(?:more time|need more time|i need more time|give me more time|wait|hold on|one sec|one minute|a minute|ruko zara)$/u,
  ],
];

/** Words dictation hears for "done" or "stop" that need a model to say which, if either. */
const soundAlikes =
  /^(?:dumb|dun|don|dawn|done\?|stuff|stopped|stoop|stock|top|cancer|counsel|cancel\?)$/u;

/** Never a hand-back, however a model might read them. */
const neverHandBack =
  /^(?:ok(?:ay)?|k|sure|yes|yeah|yep|fine|cool|alright|thanks|thank you|👍)$/u;

function normalChat(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[\s ]+/gu, " ")
    .replaceAll(/[.!।,]+$/gu, "")
    .trim();
}

/**
 * The code word list first: a plain match is the answer, "ok" and its kind are never a hand-back,
 * and a sound-alike is `ask` (a quick decision decides it). Anything else is a normal turn.
 */
export function chatWordOf(text: string): HandoffChatWord | "ask" | undefined {
  const said = normalChat(text);
  if (said.length === 0 || said.length > 60) return undefined;
  if (neverHandBack.test(said)) return undefined;
  for (const [word, pattern] of wordLists) {
    if (pattern.test(said)) return word;
  }
  return soundAlikes.test(said) ? "ask" : undefined;
}

/**
 * What a chat word does to an open handoff. "done" hands back only once it was opened; "stop"
 * always ends it; the rest are lines the coordinator says, and change nothing.
 */
export function chatEvent(
  word: HandoffChatWord,
  state: HandoffState
):
  | HandoffEvent
  | "say_check_only_you"
  | "say_open_first"
  | "extend"
  | undefined {
  switch (word) {
    case "stop":
      return isOpenState(state) ? "stop" : undefined;
    case "done":
      if (state === "opened") return "hand_back";
      return state === "offered" ? "say_open_first" : undefined;
    case "mine":
      return state === "opened" ? "finish_myself" : undefined;
    case "you_do_it":
      return isOpenState(state) ? "say_check_only_you" : undefined;
    case "more_time":
      return state === "opened" ? "extend" : undefined;
  }
  return undefined;
}

/** The one quick decision for a sound-alike: which it was, if either. Never "ok". */
export function handoffWordQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(handoffWordArtifact))];
}

/** Its seed (decision PRG70). */
const handoffWordArtifact = "question/handoff.word";

/** Its cache key: the code's own while its seed serves. */
export function handoffWordCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("live-handoff-word-v1", [handoffWordArtifact]);
}

export function handoffWordInput(text: string): readonly LlmMessage[] {
  return [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<person_said>\n${asUntrustedData(text).slice(0, 200)}\n</person_said>`,
        },
      ],
    },
  ];
}

export function readHandoffWord(
  answers: readonly DecideAnswer[]
): "done" | "stop" | undefined {
  const value = answers.find(({ id }) => id === "handoff_word")?.value;
  return value === "done" || value === "stop" ? value : undefined;
}
