/**
 * The soak's world on fakes (B5; decision LS11): what each made-up person asks, what the scripted
 * model does with it, the faults the run injects on purpose, and the verdict on every page the run
 * raises. Nothing here calls a model or reads a real person's words: the asks are made up, the
 * model is a script, and a verdict is a rule fixed before the run (a page is real when it falls in
 * an injected fault's window and names a rule that fault should raise, and false otherwise).
 *
 * The soak's pass lines (BG4-L): at 20 people it loses no result, and every
 * page it raises is an injected fault, precision read from the verdict column.
 */
import { alertRules } from "../../config/settings.ts";
import type { JsonObject } from "../../core/control-plane/types.ts";

/** What a made-up person asks, by what doing it takes: the battery's three kinds of turn. */
type AskKind = "chat" | "job" | "browser";

/** Words that make the scripted model start a job, or open a page, so the asks steer the script. */
const jobWords = "look into";
const browserWords = "show me the page";

/**
 * The made-up shop the harness serves, written in full in a job's ask: a job has nobody to ask, so
 * its worker reads only an address the person wrote themselves (`workerReadTarget`).
 */
const shopUrl = "https://shop.example/list";

/** Made-up asks, about nothing and nobody real. */
const asks: Readonly<Record<AskKind, readonly string[]>> = {
  chat: [
    "what's a good name for a goldfish",
    "how long do kestrels usually live",
    "is it weird to eat cereal for dinner",
    "give me one fun fact about octopuses",
    "any tips for keeping basil alive on a windowsill",
    "ok thanks",
  ],
  job: [
    `${jobWords} the made-up lamps on ${shopUrl} under $40 for me and report back`,
    `${jobWords} which made-up lamp on ${shopUrl} has the best reviews`,
  ],
  browser: [`${browserWords} with the made-up lamps`],
};

/** Every ask a soak person sends in turn: four chats, then a job, then a page. */
const rotation: readonly AskKind[] = [
  "chat",
  "chat",
  "job",
  "chat",
  "chat",
  "browser",
];

/**
 * A person's next ask, its kind and its words, by how many they have sent. Each person starts at
 * their own place in the rotation, so at any moment about a sixth of them ask for a job: with all
 * on the same step, every person's job ask fell in the same few seconds (soaks 1 and 2, LS11).
 */
export function soakAsk(person: number, sent: number) {
  const kind = rotation[(sent + person) % rotation.length] ?? "chat";
  const words = asks[kind];
  const line = words[(person + sent) % words.length] ?? "hey";
  return { kind, line };
}

/** The kind of ask a message's words are, for the scripted model and the fake quick questions. */
export function askKindOf(text: string): AskKind {
  if (text.includes(jobWords)) return "job";
  if (text.includes(browserWords)) return "browser";
  return "chat";
}

/** The route the fake quick question gives each kind (`routeOptions.oneJudgment`). */
export const routeFor: Readonly<Record<AskKind, string>> = {
  chat: "general_knowledge",
  job: "many_steps",
  browser: "quick_lookup_or_small_action",
};

// Faults ----------------------------------------------------------------------------------------

/**
 * The faults a soak injects on purpose, each with the rules it should raise:
 * - `vendor_outage`: every model call answers 503 for four minutes. Turns and jobs fail, so the
 *   turn-failure burn (AL4), vendor errors (AL5) and failed jobs (AL18) are its pages.
 * - `account_refused`: every model call answers 401 for a minute and a half. A refused account
 *   (AL6) is its page, and AL6 holds the others back (AA1).
 */
export const faultKinds = ["vendor_outage", "account_refused"] as const;
type FaultKind = (typeof faultKinds)[number];

const faultRules: Readonly<Record<FaultKind, readonly string[]>> = {
  vendor_outage: ["AL4", "AL5", "AL18"],
  account_refused: ["AL6", "AL4", "AL5", "AL18"],
};
const faultLengthMs: Readonly<Record<FaultKind, number>> = {
  vendor_outage: 4 * 60_000,
  account_refused: 90_000,
};
/** Where in the run each starts, as a share of it. */
const faultStartShare: Readonly<Record<FaultKind, number>> = {
  vendor_outage: 0.35,
  account_refused: 0.65,
};
/**
 * How long after a fault ends a page about it still counts as its own: the shortest window its
 * rule must clear before it stops, read from the rule itself (`config/settings.ts`). AL4 stops only
 * once its second pair's 30-minute window clears; AL5, AL16 and AL18 read 10 minutes, AL6 15.
 * A rule with no window of its own gets 15 minutes.
 */
function graceMs(ruleId: string) {
  const rule = alertRules.find(({ id }) => id === ruleId);
  if (rule?.kind === "burn_rate") {
    return (
      Math.max(...rule.pages.map(({ shortMinutes }) => shortMinutes)) * 60_000
    );
  }
  if (rule !== undefined && "windowMinutes" in rule)
    return rule.windowMinutes * 60_000;
  return 15 * 60_000;
}

export interface Fault {
  readonly kind: FaultKind;
  readonly from: number;
  readonly until: number;
  readonly rules: readonly string[];
}

/** Where each asked-for fault falls in a run of this length. */
export function faultPlan(input: {
  readonly since: number;
  readonly minutes: number;
  readonly kinds: readonly FaultKind[];
}): readonly Fault[] {
  const length = input.minutes * 60_000;
  return input.kinds.map((kind) => {
    const from = input.since + Math.round(length * faultStartShare[kind]);
    return {
      kind,
      from,
      until: from + faultLengthMs[kind],
      rules: faultRules[kind],
    };
  });
}

/** The fault a model call at this moment is answered with, if any. */
export function faultAt(faults: readonly Fault[], at: number) {
  return faults.find((fault) => at >= fault.from && at < fault.until);
}

/**
 * Whether a message sent at `at` met an injected fault: sent inside one, or up to `leadMs` before
 * it began, while it could still be waiting on a model when the fault began.
 */
export function metFault(faults: readonly Fault[], at: number, leadMs: number) {
  return faults.some((fault) => at >= fault.from - leadMs && at < fault.until);
}

/** A model call's status in a fault: 503 for an outage, 401 for a refused account. */
export function faultStatus(fault: Fault) {
  return fault.kind === "vendor_outage" ? 503 : 401;
}

// Verdicts --------------------------------------------------------------------------------------

/** A page as the alert history records it. */
interface PageEvent {
  readonly id: string;
  readonly rule: string;
  readonly at: number;
}

/**
 * The verdict on one page, by a rule fixed before the run: real when it names a rule an injected
 * fault should raise and falls between that fault's start and the end of its grace; false
 * otherwise. Nothing the soak did not inject is real, so a page from a quiet stretch is false.
 */
export function pageVerdict(
  page: Pick<PageEvent, "rule" | "at">,
  faults: readonly Fault[]
): "real" | "false" {
  return faults.some(
    (fault) =>
      fault.rules.includes(page.rule) &&
      page.at >= fault.from &&
      page.at <= fault.until + graceMs(page.rule)
  )
    ? "real"
    : "false";
}

/** Each injected fault, and whether any page named it: a fault no page caught is a miss. */
export function faultsCaught(
  faults: readonly Fault[],
  pages: readonly Pick<PageEvent, "rule" | "at">[]
) {
  return faults.map((fault) => ({
    kind: fault.kind,
    caught: pages.some(
      (page) =>
        fault.rules.includes(page.rule) &&
        page.at >= fault.from &&
        page.at <= fault.until + graceMs(page.rule)
    ),
  }));
}

// The scripted model ----------------------------------------------------------------------------

/** One step the scripted model takes on a call: a tool call, or words. */
type ScriptedStep =
  | { readonly call: string; readonly args: JsonObject }
  | { readonly say: string };

/** Evidence ids a worker's earlier tool results gave it, to cite. */
export function evidenceIdsIn(body: string) {
  return [
    ...new Set(
      [...body.matchAll(/evidence_id[\\"':\s]+(e[a-z0-9]+)/gu)].map(
        ([, id]) => id ?? ""
      )
    ),
  ].filter((id) => id !== "");
}

/**
 * What the scripted model does with one call, from what the call carries: its tools, whether the
 * last thing in it was a tool's result, the person's last message, and the body's words for a
 * worker's evidence. A job is started once and its worker reads the made-up shop and finishes
 * with one claim that cites what it read; a page ask opens the made-up shop's page once; anything
 * else, and any call after a tool's result, gets a line of words.
 */
export function scriptedStep(input: {
  readonly tools: readonly string[];
  readonly afterToolResult: boolean;
  readonly lastAsk: string;
  readonly body: string;
  readonly newJobId: () => string;
  /**
   * Whether the market's browser can show a page. The dev market's opens nothing (a simulated
   * browser refuses every picture), so there a page ask is answered in words and the harness
   * takes its look through the browser service itself.
   */
  readonly pages?: boolean | undefined;
}): ScriptedStep {
  const { tools } = input;
  if (tools.includes("finish_task")) {
    const evidence = evidenceIdsIn(input.body);
    // It reads once. A read that was refused or found nothing is not tried again: it finishes with
    // what it has, as a worker does, and the judge says whether that stands.
    if (
      evidence.length === 0 &&
      !input.afterToolResult &&
      tools.includes("web_fetch")
    ) {
      return { call: "web_fetch", args: { url: shopUrl } };
    }
    return {
      call: "finish_task",
      args: {
        claims: [
          {
            text: "The made-up shop lists 240 made-up lamps",
            evidence,
          },
        ],
      },
    };
  }
  if (input.afterToolResult) {
    return { say: "Done: that's what I found, all made up." };
  }
  const kind = askKindOf(input.lastAsk);
  if (kind === "job" && tools.includes("start_task")) {
    const job = input.newJobId();
    return {
      call: "start_task",
      args: {
        label: "made-up lamps",
        first_line: "checking the made-up lamps now",
        assignment: `[job:${job}] look at made-up lamps on ${shopUrl}`,
        kind: "research",
      },
    };
  }
  if (
    kind === "browser" &&
    input.pages !== false &&
    tools.includes("show_page")
  ) {
    return { call: "show_page", args: { url: shopUrl } };
  }
  return { say: "sure, here's a quick one: that's a made-up answer." };
}
