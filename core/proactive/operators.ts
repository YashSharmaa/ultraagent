/**
 * What the founders hear as the deployment's operators (GAP-71, GAP-82, decision WT14), pure. A
 * vendor that refuses the account is one line to each of them within two minutes, at any hour,
 * naming the vendor and what to check, never a key. A P0 (jobs or turns failing in a burst) is one
 * urgent line within five minutes. Each morning, their digest: counts, codes, trace ids and money,
 * never a word anyone wrote, so it can be read on a lock screen and passed on.
 */
import { alertRuleIds } from "../control-plane/alerts";
import type { AlertRuleId } from "../control-plane/alerts";
import type { ButtonRows } from "../ports/channel";
import { routeMoveReasons } from "../telemetry/moves";
import type { RouteMoveReason } from "../telemetry/moves";
import { alertQuotes } from "../telemetry/alerts";
import type { AlertQuoted } from "../telemetry/alerts";
import { keptAtVendorLine } from "../vendor-items/clearing";
import type { ByHandLimits, KeptAtVendor } from "../vendor-items/clearing";

/**
 * A burst this big inside the window is a P0 worth waking someone for. The rule itself now lives
 * in `config/settings.ts` (decision OV13): its replies half is AL4's low-volume arm and its jobs
 * half is AL18, delivered the one way every page is. These numbers stay for the digest's own
 * counts and must match those two rules, which a test holds them to.
 */
export const p0 = {
  windowMs: 10 * 60_000,
  failedJobs: 3,
  brokenTurns: 3,
} as const;

/** The fewest a count may be and still leave the cell in a line (decision OV23). */
export const leavingCellFloor = 10;

/** What a page's number is, so a count under the floor can be left out of the line. */
type AlertValueKind =
  | "count"
  | "share"
  | "ratio"
  | "ms"
  | "micros"
  | "minutes"
  | "seconds"
  | "days";

const formats: Readonly<Record<AlertValueKind, (value: number) => string>> = {
  count: (value) => String(Math.round(value)),
  share: (value) => `${(value * 100).toFixed(1)}%`,
  ratio: (value) => `${value.toFixed(1)}x`,
  ms: (value) => `${String(Math.round(value))} ms`,
  micros: (value) => `$${(value / 1_000_000).toFixed(2)}`,
  minutes: (value) => `${String(Math.round(value))} min`,
  seconds: (value) => `${String(Math.round(value))} s`,
  days: (value) => `${String(Math.round(value))} days`,
};

const codeLike = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const traceLike = /^[a-f0-9]{32}$/u;

/** What a rule's plain words are filled with: a number that may leave the cell, and where. */
interface PlainFill {
  /** The rule's number as it reads, or undefined: none, or a count under the floor. */
  readonly amount: string | undefined;
  /** The scope's code, `in` of `market:in`, or undefined for the whole cell. */
  readonly code: string | undefined;
  /** The scope's kind, `market` of `market:in`, or undefined for the whole cell. */
  readonly kind?: string | undefined;
  /** Which percentile the amount is, where the rule kept it (AL7; OPS3-6). */
  readonly quoted?: AlertQuoted | undefined;
}

const quotedWords: Readonly<Record<AlertQuoted, string>> = {
  p50: "the median",
  p95: "the 95th percentile",
};

/** A rule in plain words: its name, what firing means, and whether anything was lost. */
interface PlainRule {
  readonly title: string;
  readonly means: (fill: PlainFill) => string;
  readonly lost: (fill: PlainFill) => string;
}

/** "12 errors", or "some errors" when the count may not leave the cell. */
function some(amount: string | undefined, things: string) {
  return `${amount ?? "some"} ${things}`;
}

function inCell(code: string | undefined, what = "the cell") {
  return code ?? what;
}

/** `the in market`, so a market's code never reads as a word. */
function market(code: string | undefined) {
  return code === undefined ? "the cell" : `the ${code} market`;
}

/** AL8's app connection counts by their scope's code (OLK23): `<name>.<app>.<market>`. */
const unfinishedConnect = "apps.connect_unfinished.";
const failedFirstRead = "apps.first_read_failed.";

/** "outlook in the au market", from an app connection count's code, codes alone. */
function appIn(code: string, prefix: string) {
  const [app = "an app", where] = code.slice(prefix.length).split(".");
  return `${app} in ${market(where)}`;
}

/** What each reason a route moves for means, and what fixes it (decision BM4). Fixed words. */
const moveWords: Readonly<
  Record<RouteMoveReason, { readonly why: string; readonly fix: string }>
> = {
  out_of_credit: {
    why: "its vendor says the credit has run out",
    fix: "Top up the account, and calls move back.",
  },
  key_refused: {
    why: "its vendor refused the key",
    fix: "Check the key in your secrets store and the vendor's console.",
  },
  key_missing: {
    why: "its key is not in the environment",
    fix: "Add it in your secrets store and restart.",
  },
  attestation: {
    why: "an attestation it needs is missing or lapsed",
    fix: "pnpm ctl doctor names the one to check.",
  },
  no_private_endpoint: {
    why: "no zero-retention endpoint serves its models",
    fix: "Check the account's privacy settings.",
  },
  no_routed_endpoint: {
    why: "no endpoint in its models' pin took the call",
    fix: "Read the vendor's endpoint list again.",
  },
  unsupported_input: {
    why: "a call carried a picture its API cannot take",
    fix: "None needed: such calls go on by design.",
  },
  not_as_asked: {
    why: "it answered as another model or from a host outside its pin",
    fix: "Read the vendor's model and endpoint lists again.",
  },
  timed_out: {
    why: "it gave no first word in time",
    fix: "Calls move back once it answers in time.",
  },
  rate_limited: {
    why: "its vendor limits how many calls it takes a minute",
    fix: "Ask the vendor to raise the limit if this repeats.",
  },
  outage: {
    why: "its vendor is failing",
    fix: "Calls move back once it answers.",
  },
  turned_off: {
    why: "a toggle, a rule or the data policy keeps it off",
    fix: "pnpm ctl explain --port llm says which.",
  },
  other: {
    why: "something else kept it from answering",
    fix: "pnpm ctl explain --port llm says why.",
  },
};

/** AL22's code, read back: `<route>.<moved off>[.<answered by>].<reason>`, each a code. */
function routeMoveOf(code: string | undefined) {
  const [route, from, ...rest] = code === undefined ? [] : code.split(".");
  const last = rest.at(-1);
  const answeredBy = rest.length > 1 ? rest[0] : undefined;
  return {
    calls: route ? `${route} calls` : "a route's calls",
    from: from ? `the ${from} adapter` : "its first adapter",
    to: answeredBy ? `the ${answeredBy} adapter` : "the next in line",
    reason:
      routeMoveReasons.find((each) => each === last) ?? ("other" as const),
  };
}

/**
 * The founders' words for each rule (their ask of 2026-11-12, decision AA4): what it is, what
 * firing means, and whether anything was lost, as far as the rule itself can tell. Fixed words
 * of ours, filled only with a code and a number, so a line stays inside OV23. AL9 says which of
 * its parts fired by its scope: actions refused because the ledger could not record them first
 * (`require`), things that happened but whose record could not be written (`record`, and the cost
 * and delivery rows), and a late signed checkpoint.
 */
const plainRules: Readonly<Record<AlertRuleId, PlainRule>> = {
  AL1: {
    title: "monthly budget",
    means: ({ amount, code }) =>
      `spend in ${market(code)} is running hot: ${amount ?? "most"} of the month's budget is gone, or the last hour's pace would overrun it`,
    lost: () => "Nothing is lost, and nothing stops by itself.",
  },
  AL2: {
    title: "people at their spend ceiling",
    means: ({ amount, code }) =>
      `${amount ?? "many"} of the active accounts in ${market(code)} are at their daily degrade line or ceiling`,
    lost: () =>
      "Nothing is lost: they get the cheaper route, or wait for tomorrow.",
  },
  AL3: {
    title: "calls nobody could price",
    means: ({ amount }) =>
      `${amount ?? "some"} of the last hour's calls had no price`,
    lost: () =>
      "Nothing anyone sent is lost, but the month's spend reads low by those calls.",
  },
  AL4: {
    title: "turns failing",
    // Its number is a burn rate at volume and a count of replies below it, so it is not quoted.
    means: () =>
      "turns are failing faster than their objective allows, or several replies said something broke within 10 minutes",
    lost: () =>
      "Those turns did not finish. The person is told something broke, or is answered again after an outage.",
  },
  // The content screen's arm counts reads, not requests (W13): a page it could not check is many
  // failed requests, and nothing failed with it. It names the causes `unscreened` counts: the guard
  // host down, too slow, or the text too long (ruling R6, decision SX25). What an unchecked read
  // holds is `holdsFor("unscreened")` in `core/content-screen/holds.ts`.
  AL5: {
    title: "vendor errors",
    means: ({ amount, code, kind }) =>
      kind === "metric" && code === "content_screen"
        ? `${some(amount, "of the pages and mails")} we read in 10 minutes went unscreened: the content screen was down, too slow, or the text was too long for it`
        : `${inCell(code, "a vendor")} is failing more than usual: ${some(amount, "errors")} in 10 minutes`,
    lost: ({ code, kind }) =>
      kind === "metric" && code === "content_screen"
        ? "Nothing failed with them: their text still reached the model unchecked, so a press on a site after it asks first and code it supplies runs with no network."
        : "Those calls failed. Turns and jobs that failed with them show in AL4 and AL18.",
  },
  // Said as only what was seen (EQ-7, decision KB3): a burst of refused calls can be people's own
  // lapsed sign-ins, such as testers' Google connections, and then nothing else on it is down.
  AL6: {
    title: "a vendor refused our calls",
    means: ({ amount, code }) =>
      `${code === undefined ? "a vendor" : `the ${code} adapter's vendor`} refused ${amount === undefined ? "calls" : `${amount} calls`} as not allowed, or refused our account`,
    lost: () =>
      "If it is our credit or key, nothing on it answers till fixed. If people's own connections lapsed, only theirs fail. Then close any incident (pnpm ctl incident list).",
  },
  AL7: {
    title: "slow replies",
    means: ({ amount, code, quoted }) =>
      `${code === undefined ? "replies are slower than their target" : `${code} is slower than its target`}${amount === undefined ? "" : `: ${quoted === undefined ? "" : `${quotedWords[quoted]} is `}${amount}`}`,
    lost: () => "Nothing is lost: answers arrive late.",
  },
  AL8: {
    title: "a count that must stay at zero",
    means: ({ amount, code }) =>
      code === "telemetry.content_canary"
        ? `telemetry was handed something that is not a code, ${some(amount, "times")}: a writer may be putting words in the counts`
        : code === "telemetry.unknown_attribute"
          ? `telemetry was handed a label it does not know, ${some(amount, "times")}`
          : code === "card.guard_hit"
            ? `a card number turned up in a message, ${some(amount, "times")}`
            : code === "mail_push.missed"
              ? `a safety read found mail no Gmail push had announced, in ${some(amount, "mailboxes")}: their pushes stopped reaching us, or Google dropped one`
              : code?.startsWith(unfinishedConnect) === true
                ? `${appIn(code, unfinishedConnect)}: ${some(amount, "connects")} never finished, the code never coming within its hold`
                : code?.startsWith(failedFirstRead) === true
                  ? `${appIn(code, failedFirstRead)}: ${some(amount, "first reads")} after connecting failed as not connected or refused, so what we said on connecting is not what it can do`
                  : `${inCell(code, "a counter")} is above zero`,
    lost: ({ code }) =>
      code === "telemetry.content_canary"
        ? "Nothing is lost, but no word may reach telemetry: find the writer."
        : code === "telemetry.unknown_attribute"
          ? "Only that label was dropped; the count itself was kept."
          : code === "card.guard_hit"
            ? "Nothing is lost: the card guard removed the number."
            : code === "mail_push.missed"
              ? "That mail waited for the safety read, and those mailboxes' watches read on their own until a ping comes. Check the push subscription, its OIDC and the route's tunnel."
              : code?.startsWith(unfinishedConnect) === true
                ? "Nothing of theirs was kept: the sweep deletes the held account. Connect that app yourself in that market to see where it stops."
                : code?.startsWith(failedFirstRead) === true
                  ? "They were told it could not be read, and nothing was changed. Connect that app yourself in that market and ask for a read."
                  : "Find what moved it.",
  },
  AL9: {
    title: "audit ledger",
    means: ({ amount, code }) =>
      code === "audit.refused"
        ? `the audit ledger could not record ${some(amount, "events")} that must have a record, so each action stopped there`
        : code === "audit.unrecorded"
          ? `${some(amount, "things")} happened in the last 26 hours whose record could not be written: an audit row, a cost row or a delivery row`
          : code === "audit.checkpoint_age_seconds"
            ? "the audit ledger's signed checkpoint is over two hours old"
            : code === "audit.verify_failed"
              ? `the audit ledger's newest verify failed${amount === undefined ? "" : `, on ${amount} errors`}`
              : code === "audit.unanchored"
                ? `${some(amount, "signed checkpoints")} of the audit ledger have no copy outside this host`
                : "the audit ledger could not record something, or its signed checkpoint is late",
    lost: ({ code }) =>
      code === "audit.refused"
        ? "Nothing was read or changed without a record."
        : code === "audit.unrecorded"
          ? "Those records are missing, though what they record went ahead."
          : code === "audit.checkpoint_age_seconds"
            ? "Nothing is lost: every row is still written, and only the newest are not signed yet."
            : code === "audit.verify_failed"
              ? "The console's overview names every error, and pnpm ctl audit verify says where each one is."
              : code === "audit.unanchored"
                ? "Every row is still written and signed, but nothing outside this host can show it was not rewritten since. The console's overview says since when."
                : "pnpm ctl audit verify says whether any row is missing.",
  },
  AL10: {
    title: "a service short of room",
    means: ({ code }) =>
      `${code === undefined ? "the cell" : `the ${code} service`} is short of room (memory, disk, database connections or the job queue), or a service was killed or restarted`,
    lost: () =>
      "Nothing is lost by this alone. Turns or jobs it cut off show in AL4 and AL18.",
  },
  AL11: {
    title: "a market gone quiet",
    means: ({ amount, code }) =>
      `${market(code)} has had no turns for ${amount ?? "hours"}`,
    lost: () => "Nothing is lost. Check that messages still reach us.",
  },
  AL12: {
    title: "people near their ceiling",
    means: ({ amount, code }) =>
      `${some(amount, "accounts")} in ${market(code)} spent near their daily ceiling three days running`,
    lost: () => "Nothing is lost.",
  },
  AL13: {
    title: "rollups behind",
    means: ({ amount }) =>
      `the counts' rollups are ${amount ?? "minutes"} behind, or drift from the raw counts`,
    lost: () => "Nothing is lost yet: the raw counts are kept 35 days.",
  },
  AL14: {
    title: "telemetry not written",
    means: ({ amount }) =>
      `${some(amount, "telemetry records")} were dropped, or a place they go kept refusing them`,
    lost: () =>
      "Those counts are missing, so the figures read low. Telemetry holds no words, so nothing anyone sent is lost.",
  },
  AL15: {
    title: "a price table out of date",
    means: ({ code }) =>
      `${inCell(code, "a vendor")}'s price table is past its review`,
    lost: () => "Nothing is lost, but spend may be priced wrong.",
  },
  AL16: {
    title: "requests a vendor refused",
    means: ({ amount, code }) =>
      `${inCell(code, "a vendor")} refused ${some(amount, "of our requests")} as malformed in 10 minutes`,
    lost: () => "Those calls failed.",
  },
  AL17: {
    title: "a part of our code failing",
    means: ({ amount, code }) =>
      `${inCell(code, "a scheduled job")} has failed every minute for ${amount ?? "minutes"}`,
    lost: () => "What it does is not getting done until it runs again.",
  },
  AL18: {
    title: "background jobs failing",
    means: ({ amount }) =>
      `${some(amount, "background jobs")} failed in 10 minutes, more than usually fail`,
    lost: () => "Their work did not finish.",
  },
  // BG4-A's sequential alarms (decisions SQ1 to SQ7). Their copy is the founders' (G1).
  AL19: {
    title: "decisions drifted",
    means: ({ amount, code, kind }) =>
      `what triage decides ${kind === "adapter" ? `on the ${code ?? "model"} adapter's reading` : `in ${market(code)}`} has moved from its reference week${amount === undefined ? "" : `, by ${amount} of what it counts`}`,
    lost: () =>
      "Nothing is lost, and nothing changes by itself. Run pnpm eval:decide against its baseline.",
  },
  AL20: {
    title: "follow-ups being stopped",
    means: ({ amount, code }) =>
      `more people than usual in ${market(code)} stop check-ins after our follow-ups${amount === undefined ? "" : `: ${amount} of the last week's`}, past the stop chart's line`,
    // The exact command, pasted from the phone as it is (decision KI5): the weekly limit is 3
    // unless a row lowered it, so one step down is 2 (then 1, then 0); `pnpm ctl unset` undoes it.
    lost: ({ code }) =>
      `Nothing is lost. To slow them: pnpm ctl set markets.${code ?? "<market>"}.proactive.followUpsPerWeek 2 --reason AL20.`,
  },
  AL21: {
    title: "a spend ceiling broken",
    means: ({ amount, code }) =>
      `${some(amount, "accounts")} in ${market(code)} spent past their daily ceiling by more than the code lets through`,
    lost: () =>
      "Money went past a ceiling that should have held. Look for a path that spends without the gate.",
  },
  // A founders' route moving to the adapter behind it, such as OpenAI to OpenRouter (ORV11), and why
  // (decision BM4): fixed words
  // filled with the scope's codes alone, so a change to them is a reviewed deploy (G1).
  AL22: {
    title: "a route moved to its fallback",
    means: ({ code }) => {
      const move = routeMoveOf(code);
      return `${move.calls} moved off ${move.from} to ${move.to}: ${moveWords[move.reason].why} (${move.reason})`;
    },
    lost: ({ code }) =>
      `Nothing is lost: each answered there. ${moveWords[routeMoveOf(code).reason].fix}`,
  },
};

function plainRuleOf(rule: string) {
  const id = alertRuleIds.find((each) => each === rule);
  return id === undefined ? undefined : plainRules[id];
}

/** A rule's plain name, for the digest's list of what is firing. */
function alertTitle(rule: string) {
  return plainRuleOf(rule)?.title;
}

/**
 * Where a founder reads more: `/ops` where a phone can open it, and `pnpm ctl` on the deployment
 * while there is no public host (the founders' ask of 2026-11-12: a link nobody can open is no
 * help). The origin is handed in by whoever knows the deployment's addresses.
 */
function whereToLook(opsOrigin: string | undefined, page: string, ctl: string) {
  return opsOrigin === undefined ? ctl : `open ${opsOrigin}/ops/${page}`;
}

/**
 * One alert line for the founders' chat and mail, which leave the cell through Telegram, Linq or
 * Resend (decision OV23; review finding C3): the rule's id and its name in plain words, what it
 * means, whether anything was lost, and random trace ids, which are the named exception. The
 * words are ours and fixed, filled with codes and numbers only. No stored hash, whole or in part,
 * and no count under 10, which reads as "some". Anything that is not a code is left out rather
 * than escaped.
 */
export function alertLine(input: {
  readonly rule: string;
  readonly name: string;
  readonly severity: "page" | "ticket";
  readonly kind: "fired" | "escalated" | "repeated" | "cleared";
  readonly scope: string;
  readonly value: number | undefined;
  readonly valueKind: AlertValueKind;
  /** Which percentile `value` is, as the event kept it; anything else is left unsaid. */
  readonly quoted?: string | null | undefined;
  readonly traces?: readonly string[] | undefined;
  /** Where `/ops` opens on a phone, or undefined while there is no public host. */
  readonly opsOrigin?: string | undefined;
}) {
  const rule = codeLike.test(input.rule) ? input.rule : "alert";
  const scope = codeLike.test(input.scope) ? input.scope : "cell";
  const smallCount =
    input.valueKind === "count" &&
    input.value !== undefined &&
    input.value < leavingCellFloor;
  const amount =
    smallCount || input.value === undefined || !Number.isFinite(input.value)
      ? undefined
      : formats[input.valueKind](input.value);
  const code = scope.includes(":")
    ? scope.slice(scope.indexOf(":") + 1)
    : undefined;
  const state =
    input.kind === "cleared"
      ? "cleared"
      : input.kind === "repeated"
        ? `${input.severity}, still firing`
        : input.kind === "escalated"
          ? `now a ${input.severity}`
          : input.severity;
  const traces = (input.traces ?? []).filter((trace) => traceLike.test(trace));
  const traceText =
    traces.length > 0 ? ` Traces: ${traces.slice(0, 3).join(", ")}.` : "";
  const more = `${whereToLook(input.opsOrigin, "dashboard#alerts", "More: pnpm ctl alerts")}.`;
  const plain = plainRuleOf(rule);
  if (!plain) {
    const name = codeLike.test(input.name) ? input.name : "";
    return `Operator alert ${rule} (${state}): ${name} in ${scope}.${traceText} ${capitalised(more)}`;
  }
  const fill = {
    amount,
    code,
    kind: scope.includes(":") ? scope.slice(0, scope.indexOf(":")) : undefined,
    quoted: alertQuotes.find((each) => each === input.quoted),
  };
  return `Operator alert ${rule}, ${plain.title} (${state}): ${plain.means(fill)}. ${plain.lost(fill)}${traceText} ${capitalised(more)}`;
}

// Acknowledging a page from the chat (decision KI2) ----------------------------------------------

/** How long the button under a page holds it: the page's own repeat, so the next one is the check. */
export const chatAckHours = 6;
/** The reason code a tap leaves on the ledger and on the acknowledgement. */
export const chatAckReason = "chat_button";

/** The button's value: `a:` and the page event's id, 34 bytes of the 62 a callback may carry. */
export function alertAckKey(eventId: string) {
  return `a:${eventId.replaceAll("-", "").toLowerCase()}`;
}

/** The page event a tap names, as the uuid it is, or undefined for anything else. */
export function readAlertAckKey(value: string) {
  const hex = /^a:([0-9a-f]{32})$/u.exec(value)?.[1];
  if (hex === undefined) return undefined;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The one button under a page's line in the founders' chat. */
export function alertAckButtons(eventId: string): ButtonRows {
  return [
    [
      {
        kind: "callback",
        label: `Acknowledge ${String(chatAckHours)}h`,
        value: alertAckKey(eventId),
      },
    ],
  ];
}

/** What a tap on it is answered with: done until when, or why not, in codes and times only. */
export function alertAckLine(
  input:
    | {
        readonly outcome: "acknowledged";
        readonly rule: string;
        readonly scope: string;
        readonly until: string;
      }
    | {
        readonly outcome: "not_paging" | "unrecorded";
        readonly rule: string;
        readonly scope: string;
      }
) {
  const rule = codeLike.test(input.rule) ? input.rule : "alert";
  const scope = codeLike.test(input.scope) ? input.scope : "cell";
  switch (input.outcome) {
    case "acknowledged":
      return `${rule} in ${scope} acknowledged until ${input.until}: it is not said again until then. The rule stays on, and a new firing after it clears is said. Undo with pnpm ctl alerts unack ${rule} ${scope} --reason <code>.`;
    case "not_paging":
      return `${rule} is no longer paging in ${scope}, so there is nothing to acknowledge.`;
    case "unrecorded":
      return `${rule} in ${scope} was not acknowledged: the ledger could not take the row first, so nothing changed. Try again, or use pnpm ctl alerts ack.`;
  }
  return "";
}

function capitalised(text: string) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The vendor by the adapter that refused, as `pnpm ctl explain` names it. */
export function vendorAccountLine(input: {
  readonly adapter: string;
  readonly noticedAt: string;
  readonly markets: readonly string[];
}) {
  const vendor = `The ${input.adapter} adapter's vendor`;
  const where =
    input.markets.length > 0 ? ` in ${input.markets.join(", ")}` : "";
  return `Operator alert: ${vendor} refused this deployment's account at ${input.noticedAt}${where}: its credit has run out or its key no longer works, so nothing on it can answer. Check its billing and key in the vendor's console, then close the incident (pnpm ctl incident list).`;
}

function percent(share: number) {
  return `${(share * 100).toFixed(1)}%`;
}

function dollars(micros: number) {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

/** The morning digest for the last day: one screen, counts and ids only. */
export function digestText(input: {
  readonly day: string;
  readonly counts: {
    readonly failedJobs: number;
    readonly failedTraces: readonly string[];
    readonly brokenTurns: readonly {
      readonly code: string;
      readonly count: number;
    }[];
    readonly stopReasons: readonly {
      readonly reason: string;
      readonly count: number;
    }[];
    readonly judgeRefused: number;
    readonly replyP90Ms: number | undefined;
    readonly replies: number;
    readonly spentMicros: number;
    /** How many accounts spent past `spendAboveMicros` in the window. Never who. */
    readonly accountsOverSpend: number;
    readonly spendAboveMicros: number;
    readonly unpricedCalls: number;
    readonly turns: number;
    readonly toolCalls: number;
    /** The three work families that cost the most, by their code. */
    readonly topWork: readonly {
      readonly family: string;
      readonly micros: number;
    }[];
  };
  readonly openIncidents: number;
  /** Rules firing now, tickets included, which wait for this digest. */
  readonly alertsFiring?:
    | readonly {
        readonly rule: string;
        readonly severity: "page" | "ticket";
      }[]
    | undefined;
  /**
   * Once a week, each rule's precision from the founders' verdicts, for the rules with enough of
   * them (`alertPrecision` in `core/telemetry/alerts.ts`).
   */
  readonly alertPrecision?:
    | readonly {
        readonly rule: string;
        readonly judged: number;
        readonly share: number;
        readonly low: number;
        readonly high: number;
      }[]
    | undefined;
  /** Where `/ops` opens on a phone, or undefined while there is no public host. */
  readonly opsOrigin?: string | undefined;
  /**
   * Sound effects and songs still kept at the audio vendor, which only someone in its account can
   * clear (SNA5), with when the digest names them (`vendorItems.byHand`). Counts and days only.
   */
  readonly keptAtVendor?:
    | (KeptAtVendor & { readonly limits: ByHandLimits })
    | undefined;
}) {
  const { counts } = input;
  const broken = counts.brokenTurns.reduce((sum, each) => sum + each.count, 0);
  // Who spent the most is for /ops alone. A small count of them does not leave the cell either.
  const accounts = whereToLook(
    input.opsOrigin,
    "cost?by=user",
    "pnpm ctl cost --by user --since 24h"
  );
  const over =
    counts.accountsOverSpend === 0
      ? undefined
      : counts.accountsOverSpend < leavingCellFloor
        ? `• Testers over ${dollars(counts.spendAboveMicros)} in the day: ${accounts}`
        : `• ${String(counts.accountsOverSpend)} testers over ${dollars(counts.spendAboveMicros)} in the day: ${accounts}`;
  const firing = (input.alertsFiring ?? []).filter((alert) =>
    codeLike.test(alert.rule)
  );
  const named = (rule: string) => {
    const title = alertTitle(rule);
    return title === undefined ? rule : `${rule} ${title}`;
  };
  const precision = (input.alertPrecision ?? []).filter(
    (each) => codeLike.test(each.rule) && each.judged >= leavingCellFloor
  );
  // Code jobs the content screen held did what they should: named on their own, never as failed
  // or among the stops (W13, decision KJ5).
  const held = Math.min(
    counts.stopReasons
      .filter((each) => each.reason === "screen_hold")
      .reduce((sum, each) => sum + each.count, 0),
    counts.failedJobs
  );
  const stops = counts.stopReasons.filter(
    (each) => each.reason !== "screen_hold" && codeLike.test(each.reason)
  );
  // Codes alone leave the cell, as in a page's line (OV23, RAP6).
  const brokenCodes = counts.brokenTurns.filter((each) =>
    codeLike.test(each.code)
  );
  const lines = [
    `Operator digest, the 24 hours to ${input.day}:`,
    `• Jobs failed: ${String(counts.failedJobs - held)}${counts.failedTraces.length > 0 ? ` (${counts.failedTraces.slice(0, 3).join(", ")})` : ""}`,
    held > 0
      ? `• Code jobs held by the content screen: ${String(held)}`
      : undefined,
    `• "Something broke": ${String(broken)}${brokenCodes.length > 0 ? ` (${brokenCodes.map((each) => `${each.code} ${String(each.count)}`).join(", ")})` : ""}`,
    stops.length > 0
      ? `• Jobs stopped short: ${stops.map((each) => `${each.reason} ${String(each.count)}`).join(", ")}`
      : undefined,
    `• Judge held back: ${String(counts.judgeRefused)}`,
    counts.replyP90Ms === undefined
      ? `• Replies: ${String(counts.replies)}`
      : `• Replies: ${String(counts.replies)}, p90 ${(counts.replyP90Ms / 1000).toFixed(1)} s`,
    `• Turns: ${String(counts.turns)}, tool calls: ${String(counts.toolCalls)}`,
    `• Spend: ${dollars(counts.spentMicros)}${counts.unpricedCalls > 0 ? `, ${String(counts.unpricedCalls)} calls unpriced` : ""}`,
    counts.topWork.length > 0
      ? `• Spend by work: ${counts.topWork
          .filter((each) => codeLike.test(each.family))
          .slice(0, 3)
          .map((each) => `${each.family} ${dollars(each.micros)}`)
          .join(", ")}`
      : undefined,
    over,
    firing.length > 0
      ? `• Alerts firing: ${firing.map((alert) => `${named(alert.rule)} (${alert.severity})`).join(", ")} (${whereToLook(input.opsOrigin, "dashboard#alerts", "pnpm ctl alerts")})`
      : undefined,
    precision.length > 0
      ? `• Alert precision, from your verdicts: ${precision.map((each) => `${named(each.rule)} ${percent(each.share)} real (${percent(each.low)} to ${percent(each.high)}, ${String(each.judged)} verdicts)`).join("; ")}`
      : undefined,
    input.openIncidents > 0
      ? `• Open incidents: ${String(input.openIncidents)} (pnpm ctl incident list)`
      : undefined,
    input.keptAtVendor === undefined
      ? undefined
      : keptAtVendorLine(input.keptAtVendor, input.keptAtVendor.limits),
  ].filter((line) => line !== undefined);
  return lines.join("\n");
}
