/**
 * What each kind of worker may do, and how long and how much it gets. A new kind is one row here,
 * and a builder adds its tools to that row and nothing else: the composition root takes off the
 * wire whatever a worker's grant does not hold.
 */
import { z } from "zod";
import type { LlmRoute } from "../control-plane/types";

/** The tool every worker has, and the only way its result gets out. */
export const finishTaskTool = "finish_task";

/** What the framework adds for a worker that waits on a child of its own. */
const waitingOnChildren = ["eve__task_wait", "eve__task_cancel"] as const;

export interface WorkerKind {
  /** What this kind may hold, before anything its parent lacks is taken away. */
  readonly tools: readonly string[];
  /**
   * Nothing it does can change anything, so it can be started over and tried again. A browser can
   * click something, so one is not, whatever its tools say about themselves.
   */
  readonly readOnly: boolean;
  /** Model calls one worker gets, and the last goes to writing up what it has. */
  readonly stepLimit: number;
  readonly deadlineMs: number;
  /** What it asks to have put aside before it starts. */
  readonly budgetMicros: number;
  /**
   * With no progress for this long, its process has gone. A browser works in its child. Every model
   * call and tool call a worker or its browser has in flight beats every 10 seconds while it runs
   * (`agent/lib/orchestration/liveness.ts`, decision NL6), so this is three missed beats for a
   * browser, found by the minute sweep within 90 seconds.
   */
  readonly staleAfterMs: number;
  /**
   * What its first model call is likely to cost, searches and pages read with it, before any call
   * has been measured (decision CC8). Below this the market's step margin priced the first call,
   * and a small budget went past what its hand-back needed before it knew.
   */
  readonly firstStepMicros: number;
  /**
   * The model route it thinks on, where not the background route (`deep`) (decision PR8). No kind
   * has one yet: research on `coordinator` waits for a judged comparison.
   */
  readonly route?: LlmRoute | undefined;
}

const minuteMs = 60_000;
/** Three missed beats of something in flight (NL6). It was 10 minutes, found only by the deadline. */
const browserStaleMs = 30_000;

/** What hands back what a worker found as pictures: the store's photo and a card of options. */
const cardTools = ["show_photo", "report_options"] as const;

export const workerKinds = {
  /**
   * Research, sized from what it cost (decision PR8), as SC6 sized shopping. The live audit's
   * four-coworking-spaces ask of 2026-11-09 spent 181,170 micros in 7 steps in 22 s on the `deep`
   * route and stopped on its 150,000: about 26k a step once a few real pages are in. A comparison
   * of four takes about 12 steps (two rounds of searches, the pages read side by side, the photos
   * and the hand-back), about 310k, so the budget is that with a little room. It stays on `deep`:
   * read on the cheaper `coordinator` route in wave 6's live run, it cost about 5k a step on the
   * fixture banks but filed a rate its page stated plainly as "could not be verified", so the
   * cheaper route waits for a judged comparison (`route`, one line, when it is ready). On the
   * deep route's current model a step cost 19k to 41k micros in the replay of v0.32.0 (2026-11-22):
   * five research jobs at 19k, 21k, 22k, 9k and 41k a step, and the 41k one stopped on its 320,000
   * at step 8 of 16, so the person got no answer for what it had spent. 12 steps at 35k is the
   * budget now (AR7); the person's ceiling still bounds what is put aside.
   */
  research: {
    tools: [
      "web_search",
      "web_fetch",
      // Arithmetic over figures read, worked out by our code (OWN58).
      "work-out",
      "make_document",
      ...cardTools,
      finishTaskTool,
    ],
    readOnly: true,
    stepLimit: 16,
    deadlineMs: 6 * minuteMs,
    budgetMicros: 420_000,
    staleAfterMs: 3 * minuteMs,
    firstStepMicros: 26_000,
  },
  /**
   * A product search, which always ends in a card of picks across stores and the stores' own
   * photos (decision SC5). One worker, so one card holds every store. Sized from the
   * cot-shopping run (SC6): a step on the worker's route cost 13k to 20k micros with
   * the pages it had read, a search 5k, and a 3-to-5-product comparison takes about 8 steps (two
   * rounds of searches, the product pages read side by side, the card, the photos, the hand-back),
   * about 200k in all. The budget leaves room for one more round of reading.
   *
   * It holds the browser too (decision SXSY3-1, acceptance run 12, where Flipkart and
   * Croma turned the reader away and no price came back): a store's page the reader is turned away
   * from is read in a real browser by `web_fetch` itself, with no model step, and `run_browser`
   * is there for what a page only shows once something on it is chosen. A browser can click, so
   * the kind is no longer read-only: a dead one resumes as a browser job does (NL2), and the judge
   * sends it back no more. Two minutes more and 100k more for one browser's worker steps beside the
   * reads (the diagnosis's 5 to 8 steps on the background route, about $0.10), within the person's
   * ceiling as before.
   */
  shopping: {
    tools: [
      "web_search",
      "web_fetch",
      "run_browser",
      ...cardTools,
      finishTaskTool,
      ...waitingOnChildren,
    ],
    readOnly: false,
    stepLimit: 14,
    deadlineMs: 8 * minuteMs,
    budgetMicros: 400_000,
    staleAfterMs: 3 * minuteMs,
    // A measured run of 2026-11-08: a step cost 13k to 20k with the pages it had read, a search
    // 5k, and the first call is a round of searches.
    firstStepMicros: 20_000,
  },
  /**
   * A site's own search, a form or a sign-in. It holds the card tools as research does (CBK1): the
   * founders' "find 3 coworking spaces near me with day passes under ₹800 and compare them" of
   * 2026-11-23 ran here, read four pages, and could hand back no card or photo, so it went as one
   * line of text. What its own web_fetch read, and what its browser read, makes the card.
   */
  browser: {
    tools: [
      "run_browser",
      "web_search",
      "web_fetch",
      ...cardTools,
      finishTaskTool,
      ...waitingOnChildren,
    ],
    readOnly: false,
    stepLimit: 16,
    deadlineMs: 15 * minuteMs,
    budgetMicros: 400_000,
    staleAfterMs: browserStaleMs,
    firstStepMicros: 20_000,
  },
  /**
   * A flight search (decision CC4): a browser job whose plan is set in code, Google Flights first,
   * the options read into a card, then the airline's or a travel site's own pages only when they
   * asked to be taken to the step before payment. The live flight ask of 2026-11-08 ran as research
   * on a search and one travel page, and came back as text with no card. Sized as a browser job.
   */
  flight: {
    tools: [
      "run_browser",
      "web_search",
      "web_fetch",
      // Its own search's listings make the card when no site shows fares (W20, KJ3, KB12).
      "report_options",
      finishTaskTool,
      ...waitingOnChildren,
    ],
    readOnly: false,
    stepLimit: 16,
    deadlineMs: 15 * minuteMs,
    budgetMicros: 400_000,
    staleAfterMs: browserStaleMs,
    firstStepMicros: 20_000,
  },
  /**
   * Their own mail, calendar and contacts, read and never written (wave 8, 8A, decision CH9): "go
   * through my mail from the last 3 days and find every bill due this week" (X-O9), a chain's leg
   * that reads before an act asks. What it hands back as items is held to what its reads showed
   * (`report_findings`), and every read goes on its record for the judge. Sized as a small research
   * job: a search and a few threads a step, at about 15k a step on the background route.
   */
  connector: {
    tools: [
      "gmail-search",
      "gmail-read-thread",
      "outlook-search",
      "outlook-read-thread",
      // One attachment's words, such as an invoice's PDF (OWN82).
      "mail-attachment-read",
      "calendar-list-events",
      "outlook-calendar-list-events",
      "contacts-search",
      // Every record in a window, counted by our code (OWN2), and the apps they connected, read
      // only, each offered only where its provider is connected (OWN12).
      "tally",
      "crm-find",
      "crm-read",
      "crm-quiet-deals",
      "drive-find",
      "drive-read",
      // OneDrive's reads, where Microsoft's files are on (OWN68).
      "onedrive-find",
      "onedrive-read",
      "slack-conversations",
      "slack-read",
      "slack-search",
      "notion-search",
      "notion-read-page",
      "notion-database-query",
      "linear-search",
      "linear-read",
      // GitHub's and Teams' reads, as Linear's and Slack's (OWN61, OWN62), and a repository's
      // open work (OWN81).
      "github-inbox",
      "github-list",
      "github-read",
      "teams-conversations",
      "teams-read",
      "teams-search",
      // Free times on their own calendar, read only, Google's and Outlook's, and arithmetic over
      // what was read (OWN65, OWN58).
      "calendar-find-times",
      "outlook-calendar-find-times",
      "work-out",
      "report_findings",
      finishTaskTool,
    ],
    readOnly: true,
    stepLimit: 12,
    deadlineMs: 6 * minuteMs,
    budgetMicros: 200_000,
    staleAfterMs: 3 * minuteMs,
    firstStepMicros: 15_000,
  },
  /**
   * A job that runs code on a machine of its own (the workspace round, decision HX40): a thin
   * relay. The worker hands its assignment to `run_code` once, waits, and hands back the code
   * agent's typed reply through `finish_task`; the code agent does the work on the machine and is
   * held to its own budget inside its run (`agent/subagents/code-agent`). It holds no tool that
   * reaches anyone or changes anything outside the machine (S-ACT-1), so a retry is safe: nothing
   * it did is outside this job, and a made file goes out once, with the result. There is no
   * `make_document` here, because a code job has one way to make a file.
   *
   * Sized before the founders' runner exists, so every number here waits on a measured run (AD11).
   * Steps are the relay's own model calls: the call, a few waits on the code agent, the hand-back,
   * and room for one follow-up call to the same agent. The deadline is a chain's leg (`legMostMs`,
   * 15 minutes): longer work runs detached (HX-E's `run_job`). The budget covers the code agent's
   * model calls and the machine's minutes, which land on the job's own trace: about 25 steps on
   * the background route at 15k micros each, with the relay's few calls. India's day ceiling
   * ($0.25) cannot hold that, so a code job there waits on the founders' choice of N11's $0.60
   * ceiling or a per-job budget of $0.10 at most (SR25). Its child beats every 10 seconds while a
   * call is in flight (NL6), so it is found stale as a browser's would be.
   */
  code: {
    tools: ["run_code", finishTaskTool, ...waitingOnChildren],
    readOnly: true,
    stepLimit: 8,
    deadlineMs: 15 * minuteMs,
    budgetMicros: 450_000,
    staleAfterMs: browserStaleMs,
    firstStepMicros: 8_000,
  },
} as const satisfies Readonly<Record<string, WorkerKind>>;

export const taskKindSchema = z.enum([
  "research",
  "shopping",
  "browser",
  "flight",
  "connector",
  "code",
]);

/** The kind whose worker runs code on a machine, and only through `run_code` (HX40). */
export const codeKind = "code" satisfies TaskKind;

/**
 * The kind whose worker reads their own mail, events and contacts and writes nothing (CH9). Its
 * answer is said in the chat and never kept as a report file (SXS3-14): a file would copy what it
 * read of their mail into their Drive, or a PDF, for an answer of a few lines.
 */
export const connectorKind = "connector" satisfies TaskKind;

/** Kinds whose answer is a card of options, said as one: card, a line, an offer (CC5). */
export const cardKinds: ReadonlySet<string> = new Set(["shopping", "flight"]);

/** Tools a worker near its limit keeps beside `finish_task`: they hand back what it found (SC6). */
export const handBackTools: ReadonlySet<string> = new Set([
  finishTaskTool,
  ...cardTools,
]);
export type TaskKind = z.infer<typeof taskKindSchema>;

/** Each kind's row by its name, for a kind read off a session as words. */
const kindRows: ReadonlyMap<string, WorkerKind> = new Map(
  Object.entries(workerKinds)
);

/** The route a worker of this kind thinks on: its own where it has one, else `deep` (PR8). */
export function workerRouteOf(kind: string | undefined): LlmRoute {
  return (kind === undefined ? undefined : kindRows.get(kind))?.route ?? "deep";
}

/** A task that holds no worker of its own, and only children. It never runs anything itself. */
export const mostPartsPerTask = 6;
