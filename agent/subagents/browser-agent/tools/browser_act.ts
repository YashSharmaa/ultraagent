import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import {
  commitsOnThisPage,
  goesToCommit,
  nameOnce,
  receiptActionOf,
  sellerChosenBy,
} from "@core/browser/commit";
import { ledgerOfPress } from "@agent/lib/commerce/browser-orders";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import {
  browsingAllowed,
  hostOfAddress,
  ownSiteOf,
  sayableSite,
} from "@core/browser/domains";
import { ladderCode } from "@core/browser/ladder";
import type { StageOutcome } from "@core/browser/stage";
import { maskStandIns } from "@core/browser/stand-ins";
import { countCall, loopVerdict, recordAction } from "@core/browser/loop";
import {
  budgetLine,
  budgetRefusal,
  awayFrom,
  landedKey,
  refutedBeforeVision,
} from "@core/browser/steps";
import type { Verification } from "@core/browser/steps";
import {
  commitShows,
  confirmationSkipOf,
  countsTowardsVision,
  judge,
  needsConfirmation,
  pressPageOf,
  verdictCode,
  verdictLine,
  writesOf,
} from "@core/browser/verify";
import type { Cause, Verdict, VerifyInput } from "@core/browser/verify";
import type {
  ElementTarget,
  FieldRung,
  PageAction,
  PageSnapshot,
} from "@core/ports/browser";
import { traceSpan } from "@agent/lib/messaging/trace";
import { guardTallyNow } from "@agent/lib/messaging/trace-scope";
import { frameKindOf, stepSiteOf } from "@core/browser/step-records";
import type { ToolStopReason } from "@core/browser/step-records";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import {
  actPrompt,
  bindingHash,
  bindingNow,
  changedSinceAsked,
  cleanRef,
  commitFieldsOf,
  goesFor,
  learnedGoes,
  noteRebound,
  pressHashFor,
  pressKeyOf,
  sendsToOf,
  paidByOn,
  confirmationOf,
  notConfirmed,
  isRef,
  keysTaken,
  lineBreak,
  listGate,
  detailNotShared,
  marketOf,
  namedKey,
  notePress,
  numbersOn,
  personalKindFor,
  pressCommits,
  pressCommitsByCode,
  pressedBefore,
  pressedName,
  pressesFocused,
  realSiteRefusalFor,
  releaseAfterAnswer,
  siteShown,
  termsFor,
  withConfirm,
} from "../lib/commit";
import type { CommitFields } from "../lib/commit";
import { showMilestone } from "../lib/milestones";
import { notePassReached, passCoversPress } from "../lib/offer-pass";
import { lookOnlyJob, sitesOfTheirAsk } from "../lib/look-only";
import {
  addressStepsIntoBooking,
  destinationStepsIntoBooking,
  lookOnlyRefusal,
  pressStepsIntoBooking,
} from "@core/browser/look-only";
import { sendPicture } from "../lib/proof";
import { notScreenedNote } from "@agent/lib/messaging/screen";
import { heldBackNotice } from "@core/content-screen/screen";
import type { Screened } from "@core/content-screen/outside";
import {
  added,
  asBefore,
  evidenceOf,
  keepStage,
  onlyTickedSince,
  presentPage,
  pressStageOf,
  viewOf,
} from "../lib/reading";
import type { PageView } from "../lib/reading";
import { noteActed } from "../lib/recipes/trail";
import {
  browserWork,
  refusedStep,
  resumeAfterAsking,
  runOf,
  updateRun,
} from "../lib/session";
import type { ownedBrowser } from "../lib/session";
import {
  dismissibleAt,
  followJourney,
  goBackTo,
  pageOnSite,
  standingBrowser,
  standsAt,
} from "../lib/standing";
import {
  commitRefusalOn,
  inTheirMarketFor,
  siteVerdict,
  verdictWords,
} from "../lib/sites";
import { noteLeftStandInPage } from "../lib/stand-ins";
import { scanForCards } from "@core/safety/card-guard";
import { browserNote } from "../lib/notes";

const actionKinds = [
  "click",
  "fill",
  "select",
  "check",
  "press",
  "navigate",
  "back",
  "scroll",
  "find_text",
] as const;

const commitSchema = z.object({
  site: z.string().max(300),
  button: z.string().max(200),
  total: z.string().max(60),
  check: z.string().max(40),
  /** The fees the page names, when browser_act gave them: copied exactly too (RR3). */
  fees: z.string().max(300).optional(),
  /** How it is paid, when browser_act gave it: cash on delivery, copied exactly too (FN5). */
  paidBy: z.literal("cash_on_delivery").optional(),
  /** What is booked, when browser_act gave it: the summary's own lines, copied exactly too. */
  booked: z.array(z.string().max(120)).max(3).optional(),
  /** The change and cancel terms, when browser_act gave them: copied exactly too (KF1). */
  terms: z.string().max(300).optional(),
  /** A charge that comes later, when browser_act gave it: copied exactly too (C3F5). */
  repeat: z.string().max(160).optional(),
  /** The site the press sends it to, when browser_act gave it: copied exactly too (BW54). */
  sendsTo: z.string().max(253).optional(),
});

const stepSchema = z.object({
  action: z.enum(actionKinds),
  /** From the latest reading. */
  ref: z.string().max(16).optional(),
  /** For fill, and the words for find_text. */
  text: z.string().max(2000).optional(),
  /** For select: the choice's visible label. */
  option: z.string().max(300).optional(),
  /** For check. */
  checked: z.boolean().optional(),
  /** For press: a named key, such as Tab, Escape, an arrow or Enter, with modifiers if need be. */
  key: z.string().max(40).optional(),
  /** For navigate. The same site only. */
  url: z.string().max(2000).optional(),
  /** For scroll: how many screens, 0.5 to 10, negative to go up. */
  pages: z.number().min(-10).max(10).optional(),
  /** What the page should show afterwards, so the step can be checked. */
  expect: z
    .object({
      text: z.string().max(200).optional(),
      url_includes: z.string().max(200).optional(),
    })
    .optional(),
  /** Only when a press commits them, copied exactly from what browser_act said. */
  commit: commitSchema.optional(),
});

const inputSchema = stepSchema.partial({ action: true }).extend({
  session_id: z.string().min(1),
  /** Up to five actions, run in order, which stop at the first that moves to a new page. */
  actions: z.array(stepSchema).min(1).max(5).optional(),
  /** One line: what is done so far and what is next. Kept for the rest of the run. */
  memory: z.string().max(240).optional(),
});

type ActInput = z.infer<typeof inputSchema>;
type Step = z.infer<typeof stepSchema>;

/**
 * One action with its ref as the reading gave it. A scroll whose ref is not one scrolls the page,
 * since "the page" is what a model means by one; any other action with such a ref is refused.
 */
function withRef(step: Step): Step {
  const ref = cleanRef(step.ref);
  if (ref === undefined || isRef(ref)) return { ...step, ref };
  if (step.action === "scroll") return { ...step, ref: undefined };
  throw new Error(
    `"${ref}" is not a ref from the reading. Send one as the reading shows it, such as e5, or f2:e5 inside a frame. Nothing was done.`
  );
}

/** The actions a call asks for: its list, or the one action given at the top. */
function stepsOf(input: ActInput): Step[] {
  if (input.actions && input.actions.length > 0) {
    if (input.action !== undefined) {
      throw new Error(
        "Send either one action or a list of actions, not both. Nothing was done."
      );
    }
    return input.actions.map(withRef);
  }
  if (input.action === undefined) {
    throw new Error("Say what to do: an action, or a list of up to five.");
  }
  return [withRef({ ...input, action: input.action })];
}

function actionOf(step: Step): PageAction {
  const need = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new Error(`${step.action} needs ${what}.`);
    return value;
  };
  switch (step.action) {
    case "click":
      return { type: "click", ref: need(step.ref, "a ref") };
    case "fill":
      return {
        type: "fill",
        ref: need(step.ref, "a ref"),
        text: need(step.text, "text"),
      };
    case "select":
      return {
        type: "select",
        ref: need(step.ref, "a ref"),
        option: need(step.option, "an option"),
      };
    case "check":
      return {
        type: "check",
        ref: need(step.ref, "a ref"),
        checked: step.checked ?? true,
      };
    case "press": {
      // Only a named key, sent by its Playwright name, so the key pressed is the key the gate read.
      const key = namedKey(need(step.key, "a key"));
      if (key === undefined) {
        throw new Error(
          `Only named keys are pressed here: ${keysTaken}. Type text with fill. Nothing was pressed.`
        );
      }
      // With a ref the key goes to that element and nowhere else. Enter and Space need one.
      if (pressesFocused(key) && step.ref === undefined) {
        throw new Error(
          "Enter and Space press whatever has focus. Send the ref of what the key is for."
        );
      }
      return step.ref === undefined
        ? { type: "press", key }
        : { type: "press", key, ref: step.ref };
    }
    case "navigate":
      return { type: "navigate", url: need(step.url, "a url") };
    case "back":
      return { type: "back" };
    case "scroll":
      return step.ref === undefined
        ? { type: "scroll", pages: step.pages ?? 1 }
        : { type: "scroll", ref: step.ref, pages: step.pages ?? 1 };
    case "find_text":
      return { type: "find_text", text: need(step.text, "the words to find") };
  }
  throw new Error("Unsupported browser action.");
}

/** How long a race is given before the one read again (wave 3c L): never a second press. */
const raceWaitMs = 1500;

/** Whether a bound press's question may read words under this verdict: read and passed, or off. */
function questionReads(verdict: Screened["verdict"]) {
  return verdict === "clean" || verdict === "off";
}

/**
 * How long a press that chooses a seller waits for the seller's own page, and how often it reads
 * the browser meanwhile (QB1): a comparison site can open the seller's tab after a call of its own.
 */
const handoffWaitMs = 4000;
const handoffReadEveryMs = 400;

/** Whether an address is on the same site as another, or on none yet (a new tab's blank page). */
function sameSiteOrNone(url: string, from: string) {
  const site = ownSiteOf(hostOfAddress(url) ?? "");
  return site === "" || site === ownSiteOf(hostOfAddress(from) ?? "");
}

/**
 * The page the browser shows once a press that chooses a seller has taken it off the comparison
 * site, read again every so often up to `handoffWaitMs` (QB1). Only reads: what was pressed is
 * never pressed again. The last reading where it never left.
 */
async function sellerPageAfter(
  read: () => Promise<PageSnapshot>,
  from: string,
  now: PageSnapshot
) {
  const until = Date.now() + handoffWaitMs;
  let latest = now;
  while (sameSiteOrNone(latest.url, from) && Date.now() < until) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One read at a time, a moment apart.
    await new Promise((resolve) => setTimeout(resolve, handoffReadEveryMs));
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    latest = await read();
  }
  return latest;
}

/** An action that presses something, and so may submit or commit: a click, a key, a check. */
const presses = (action: PageAction) =>
  action.type === "click" || action.type === "press" || action.type === "check";

/** How many regions the reading marks as an alert (`|alert|`, which page words cannot forge). */
const alertsIn = (reading: PageSnapshot) =>
  (reading.tree?.match(/\|alert\|/gu) ?? []).length;

/**
 * Whether the page newly shows an alert since `before`: a native alert it raised, or more regions
 * marked as one. After a bound press that is a failure signal, never confirmed past (VC1).
 */
const newlyAlerted = (before: PageSnapshot, reading: PageSnapshot) =>
  (reading.dialogs ?? []).some((dialog) => dialog.type === "alert") ||
  alertsIn(reading) > alertsIn(before);

/** What the structure of a page is, without what its fields hold: a fill does not change this. */
/** A step's verdict as its span's outcome: confirmed ok, refuted failed, inconclusive unknown. */
function stepOutcomeOf(verification: Verification) {
  if (verification === "confirmed") return "ok" as const;
  if (verification === "refuted") return "failed" as const;
  return "unknown" as const;
}

const elementsKeyOf = (page: PageSnapshot) =>
  `${page.url}|${page.elements.map(({ ref }) => ref).join(",")}`;

interface StepResult {
  readonly action: string;
  readonly ref?: string | undefined;
  readonly verification?: Verification | undefined;
  /** Why it is not confirmed: dropped, missed, state or race (wave 3c L). */
  readonly cause?: Cause | undefined;
  /** One fixed line on what the verdict means for the next step, with no page words. */
  readonly why?: string | undefined;
  /** It was covered, so not pressed: what covers it is marked in the screened reading (BW34). */
  readonly covered?: boolean | undefined;
  /**
   * For find_text (BW43): the refs of what it found and how many, and each found line only as the
   * screened reading shows it, a line the screen read and passed whole (`refsRead`). Never the
   * adapter's own lines, which are the page's words unscreened.
   */
  readonly found?: readonly string[] | undefined;
  readonly found_count?: number | undefined;
  readonly found_lines?: readonly string[] | undefined;
  /**
   * For a fill (BW43): whether the field now holds what was asked, by code, and how many characters
   * it holds. Never what it holds: a page that rewrote it wrote those words, unscreened.
   */
  readonly took?: boolean | undefined;
  readonly holds_length?: number | undefined;
  readonly moved?: boolean | undefined;
  readonly error?: string | undefined;
  /** For a fill, a choice or a tick: the way in that took, by code (BW27). */
  readonly field?: FieldRung | undefined;
  /** For a fill: the refs of the suggestions it drew (BW28), each in the reading with its words. */
  readonly suggestions?: readonly string[] | undefined;
  /** For a fill: the one suggestion code matched to the text and pressed (BW28). */
  readonly chose?: string | undefined;
}

/**
 * The ref of a link the page itself offers to that site, from the reading's own marks (`to=` on a
 * link whose address is on another origin), read by code (BW30), and only one whose line a read of
 * the screen passed whole (`refsRead`, BW33): never a ref inside a passage the screen held, past
 * the read's reach, or on a page it could not read. Only a ref goes on to the model.
 */
function linkTo(
  page: PageSnapshot,
  view: Pick<PageView, "refsRead">,
  site: string
) {
  for (const [, ref, host] of (page.tree ?? "").matchAll(
    /\[((?:f\d{1,3}:)?e\d{1,6})\]<a\b[^>\n]*?\bto=([a-z0-9.-]+(?::\d+)?)/giu
  )) {
    if (
      ref !== undefined &&
      view.refsRead.has(ref) &&
      ownSiteOf((host ?? "").toLowerCase()) === site
    ) {
      return ref;
    }
  }
  return undefined;
}

/** The site an element would take the browser to, where its own address says, off the page's site. */
function leavesFor(target: ElementTarget, pageUrl: string) {
  const to = target.goesToOrigin;
  if (to === undefined) return undefined;
  const site = ownSiteOf(hostOfAddress(to) ?? "");
  const here = ownSiteOf(hostOfAddress(pageUrl) ?? "");
  return site === "" || site === here ? undefined : site;
}

/**
 * Why a press to another site has no proof behind it, or nothing where it has (BW33): its ref must
 * be one a read of the screen passed whole (`refsRead`). `held_link` where the screen held the
 * passage it sits in, `unread_link` for anything else unproven: a page the guard could not read, a
 * line past the read's reach, a page no screen ran on, a key with no ref.
 */
function unprovenPress(
  view: Pick<PageView, "refsRead" | "verdict" | "tree" | "releasedRefs">,
  ref: string | undefined
) {
  if (ref !== undefined && view.refsRead.has(ref)) return undefined;
  // A line the decision layer's second reading let through is no proof for leaving the site (SRH25,
  // L3): the person's own word is, so the worker hands it back.
  if (ref !== undefined && view.releasedRefs?.has(ref) === true) {
    return "released_link" as const;
  }
  return view.verdict === "held" &&
    (ref === undefined || !view.tree.value.includes(`[${ref}]`))
    ? ("held_link" as const)
    : ("unread_link" as const);
}

/** A ref as a reading line carries it: `[e5]`, or `[f2:e5]` inside a frame. */
const lineRef = /\[((?:f\d{1,3}:)?e\d{1,6})\]/u;

/**
 * What find_text found, as the worker may read it (BW43): the refs, their count, and each found
 * line only as the screened reading of the page after shows it, where a read of the screen passed
 * that line whole (`refsRead`). A ref the screen held, could not read or never reached is a ref
 * alone; its words are in the reading, as the screen handed them on.
 */
async function foundOf(
  context: Parameters<typeof viewOf>[0],
  sessionId: string,
  page: PageSnapshot,
  found: readonly string[]
) {
  const refs = [
    ...new Set(found.flatMap((line) => lineRef.exec(line)?.[1] ?? [])),
  ];
  const view = await viewOf(context, page, sessionId, { read: true });
  const lines = view.tree.value.split("\n").filter((line) => {
    const ref = lineRef.exec(line)?.[1];
    return ref !== undefined && refs.includes(ref) && view.refsRead.has(ref);
  });
  return { refs, lines };
}

/** The worker's words for a press to another site with no proof behind it (BW33). */
async function unprovenWords(
  context: Parameters<typeof browserNote>[0],
  why: "held_link" | "unread_link" | "released_link"
) {
  if (why === "released_link") {
    return browserNote(context, "note/browser.one-site.released-link");
  }
  return why === "held_link"
    ? browserNote(context, "note/browser.one-site.held-link")
    : browserNote(context, "note/browser.one-site.unread-link");
}

/**
 * What the site showed after a bound press on a real site, captured at once and sent in our words
 * (founder decision N4, applied as RR3: a screenshot follows). Masked by the browser as every
 * capture is. Never throws: no picture is no picture.
 */
async function pictureAfterPress(
  context: Pick<Parameters<typeof ownedBrowser>[0], "session">,
  browser: {
    readonly port: Awaited<ReturnType<typeof ownedBrowser>>["port"];
    readonly ctl: Awaited<ReturnType<typeof ownedBrowser>>["ctl"];
    readonly id: string;
  },
  shown: CommitFields,
  confirmed: boolean,
  fingerprint: string,
  /** The seller's own site the press handed the booking on to, where it did (QB1). */
  handedTo?: string
) {
  try {
    const bytes = await browser.port.capture(
      browser.id,
      { kind: "viewport" },
      browser.ctl
    );
    sendPicture(
      context.session.auth,
      {
        bytes,
        caption:
          handedTo === undefined
            ? `What ${shown.site} showed after "${shown.button}" was pressed once.${confirmed ? "" : " Nothing on it confirms it went through yet."}`
            : `What ${handedTo} showed after "${shown.button}" was pressed once. That's the seller's own site.`,
      },
      `after-press:${browser.id}:${fingerprint}`
    );
  } catch {
    // The press's own line still says how it went.
  }
}

export default registeredTool("tool/browser-act", {
  inputSchema,
  approval: {
    request: listGate,
    prompt: ({ input, callId }) => {
      const [only] = input.actions ?? [];
      return actPrompt({
        input: {
          session_id: input.session_id,
          action: only?.action ?? input.action ?? "",
          commit: only?.commit ?? input.commit,
        },
        callId,
      });
    },
  },
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything is pressed, typed or read (BW40).
      const {
        port,
        ctl,
        stack,
        page: standing,
        followed,
      } = await standingBrowser(context, input.session_id);
      const id = input.session_id;
      const steps = stepsOf(input);
      // A call with commit fields is the one they were asked about: what waiting for their answer
      // took is given back to the run's clock before its budget is read, and the browser held for
      // that answer goes back on its own idle time (BA-HOLD-TIMEOUT, decision BB4). A yes after the
      // run's 180 seconds otherwise found the press refused for time, the browser kept or not.
      if (steps.some((step) => step.commit !== undefined)) {
        resumeAfterAsking(id);
        await releaseAfterAnswer({ port, ctl }, id);
      }
      updateRun(id, (current) => ({
        ...current,
        loop: countCall(current.loop),
        memory:
          input.memory === undefined || input.memory.trim() === ""
            ? current.memory
            : [...current.memory, input.memory.trim()].slice(-6),
      }));
      const run = runOf(id);
      const spent = budgetRefusal(run, Date.now());
      if (spent) return { done: false, stop: budgetLine(run, spent) };

      const results: StepResult[] = [];
      // The page as it is now, so each action is checked against what it really acts on.
      let page = standing;
      let evidenceId: string | undefined;
      let receiptId: string | undefined;
      // Where the act before this call was followed to as this call began (BW51), said first.
      let next: string | undefined = followed;
      let askWith: CommitFields | undefined;
      let stage: StageOutcome | undefined;
      // Read once a call, and only for a step that would go into a booking flow (FRS3).
      let lookOnly: Promise<boolean> | undefined;
      const isLookOnly = () => (lookOnly ??= lookOnlyJob(context));
      // The sites their own message gave, read once a call and only for a step off the run's site.
      let theirSites: Promise<readonly string[]> | undefined;
      const sitesTheyGave = () => (theirSites ??= sitesOfTheirAsk(context));

      /* oxlint-disable eslint/no-await-in-loop -- Each action is checked on the page the one before it left. */
      for (const [index, step] of steps.entries()) {
        const first = index === 0;
        const alone = steps.length === 1;
        const asked = actionOf(step);
        // On the flight search's own site, the market's country, language and currency (RR8).
        const action: PageAction =
          asked.type === "navigate"
            ? { ...asked, url: await inTheirMarketFor(asked.url, ctl.market) }
            : asked;
        // Later in a list, a refusal ends the list and is said, where alone it is thrown.
        // Its code goes on the call's span, by the thrown error's name, which the model never reads
        // (BW23).
        const refuse = (why: string, code: ToolStopReason) => {
          if (first) throw refusedStep(why, code);
          results.push({ action: step.action, ref: step.ref, error: why });
        };

        if (action.type === "navigate") {
          const host = hostOfAddress(action.url);
          if (!host) {
            refuse("That is not an address.", "bad_input");
            break;
          }
          // A seller's own site a press handed the booking on to is this job's too (QB1), and so
          // is a site whose address their own message gave (STY1).
          const away = awayFrom(runOf(id), host, [
            ...(runOf(id).passSites ?? []),
            ...(awayFrom(runOf(id), host, []) === undefined
              ? []
              : await sitesTheyGave()),
          ]);
          if (away) {
            // The way on is the page's own link there, pressed (BW30): named by its ref where the
            // page has one. Where it has none, the job ends usefully: the site's front page is kept
            // on the job, by code, for their answer to give them, and the worker hands back.
            const other = ownSiteOf(host);
            const link = linkTo(
              page,
              await viewOf(context, page, id, { read: true }),
              other
            );
            if (link === undefined) {
              const verdict = await siteVerdict(host);
              if (verdict.policy !== "blocked") {
                await recordEvidence(context, {
                  id: `elsewhere-${other}`,
                  kind: "tool_result",
                  source: "browser_elsewhere",
                  url: `https://${host}/`,
                  text: other,
                });
              }
            }
            refuse(
              link === undefined
                ? await browserNote(context, "note/browser.one-site.none", {
                    site: sayableSite(away),
                    other: sayableSite(host),
                    url: `https://${host}/`,
                  })
                : await browserNote(context, "note/browser.one-site.link", {
                    site: sayableSite(away),
                    other: sayableSite(host),
                    ref: link,
                  }),
              "one_site"
            );
            break;
          }
          const verdict = await siteVerdict(host);
          if (!browsingAllowed(verdict.policy)) {
            return { done: false, stop: verdictWords(verdict, host) };
          }
          // An address that places, pays or subscribes is pressed on the page, where the press
          // gate asks them; going to it straight would ask nobody (cold audit 233).
          const parsed = URL.canParse(action.url)
            ? new URL(action.url)
            : undefined;
          if (
            parsed !== undefined &&
            goesToCommit(`${parsed.pathname}${parsed.search}`)
          ) {
            refuse(
              "That address places, pays or subscribes. Press its link or button on the page instead, so they are asked.",
              "commit_gate"
            );
            break;
          }
        }

        const ref =
          "ref" in action && action.type !== "scroll" ? action.ref : undefined;
        const target: ElementTarget | null =
          ref === undefined ? null : await port.target(id, { ref }, ctl);
        if (ref !== undefined && !target) {
          refuse(
            "That ref is not on the page any more. Read the page again.",
            "bad_input"
          );
          break;
        }
        // A look-only ask (find, recommend, compare) never steps into a booking, an order, a cart
        // or a details form: the page that answers is its end (FRS3). Code reads the step, and the
        // person's own words or their yes to our offer open the way; nothing else does.
        const intoBooking =
          (action.type === "navigate" && addressStepsIntoBooking(action.url)) ||
          (target !== null &&
            presses(action) &&
            (pressStepsIntoBooking(nameOnce(target.name)) ||
              destinationStepsIntoBooking(target.goesTo)));
        if (intoBooking && (await isLookOnly())) {
          refuse(lookOnlyRefusal, "look_only");
          break;
        }
        // Wave 3c L (AV2): a press the site took, or had not finished answering, is never sent
        // again on the page it left, whatever the model makes of that page.
        if (
          ref !== undefined &&
          presses(action) &&
          runOf(id).landed.includes(landedKey(page, ref))
        ) {
          refuse(
            "That was pressed once already and the site took it, or had not finished answering. It is never pressed again: read the page and report what it shows.",
            "press_once"
          );
          break;
        }

        // A press of the page's own link or button off its site (BW30): followed for reading and
        // choosing only on positive proof that its line is one a read of the screen passed whole
        // (`refsRead`, BW33), and only to a site the table lets the browser open. A passage the
        // screen held says so (`held_link`); a page the guard could not read, a link past the read's
        // reach, or a page no screen ran on is refused as unproven (`unread_link`), never followed.
        // The request policy and the egress guard decide the rest, unchanged.
        const leaving =
          target !== null && presses(action)
            ? leavesFor(target, page.url)
            : undefined;
        if (leaving !== undefined && ref !== undefined) {
          const unproven = unprovenPress(
            await viewOf(context, page, id, { read: true }),
            ref
          );
          if (unproven !== undefined) {
            refuse(await unprovenWords(context, unproven), unproven);
            break;
          }
          const verdict = await siteVerdict(leaving);
          if (!browsingAllowed(verdict.policy)) {
            return { done: false, stop: verdictWords(verdict, leaving) };
          }
        }

        // Everything below is checked again here, whatever the approval saw.
        let pressing:
          | {
              readonly hash: string;
              readonly shown: CommitFields;
              readonly confirm?: string | undefined;
              readonly within: readonly string[];
              readonly goes: readonly string[] | undefined;
              readonly sendsTo: string | undefined;
              readonly key: string;
            }
          | undefined;
        /** A press their yes to our own offer covers, made with no question (RR4). */
        let underPass: string | undefined;
        if (target) {
          if (action.type === "click" && target.covered && !step.commit) {
            // At once, rather than a click that waits five seconds on what is in the way.
            // What covers it by the reading's own mark beside it, which the screen read: never its
            // label quoted here, which is the page's words unscreened (BW34).
            results.push({
              action: step.action,
              ref,
              covered: true,
              verification: "refuted",
            });
            next =
              "Something on the page lies over that, so it was not pressed: the reading marks what covers it beside it. Close or dismiss that first, or scroll, then press it.";
            break;
          }
          if (action.type === "fill") {
            if (target.secret === true) {
              refuse(
                "That field takes a password, a card or a one-time code, which are never typed here.",
                "secret_field"
              );
              break;
            }
            // A card's number is never typed, whatever the field says it is (BW42): the share gate's
            // phone reading no longer stands in for it at sixteen digits.
            if (scanForCards(action.text).findings.includes("card_number")) {
              refuse(
                "That is a card number, which is never typed here.",
                "secret_field"
              );
              break;
            }
            if (lineBreak.test(action.text) && target.multiline !== true) {
              refuse(
                "A line break is not typed into a one-line field, because Enter there can submit its form. Fill the text without it. Nothing was typed.",
                "bad_input"
              );
              break;
            }
            // By its field, its shape, and what the run knows the value to be (BW55).
            const kind = detailNotShared(id, target, action.text);
            if (kind) {
              refuse(
                `Their ${kind} goes in only after share_details for this site.`,
                "share_gate"
              );
              break;
            }
          }
          const name = pressedName({ ...step, session_id: id }, target);
          const confirm =
            ref === undefined ? undefined : runOf(id).confirms[ref];
          // A press they were asked about is held to what they said yes to, whatever said to ask.
          // First in a call the gate has already asked the decision model; later in a list it has
          // not seen this page, so it is asked here.
          const flagged =
            name !== undefined &&
            (step.commit !== undefined ||
              confirm !== undefined ||
              (first
                ? pressCommitsByCode(target, name)
                : await pressCommits(context, stack, target, name)));
          // Their yes to our own offer covers the cart and the checkout's steps on that pick's site,
          // bound to its price, so those are pressed as their yes said, with no question (RR4).
          if (
            flagged &&
            step.commit === undefined &&
            confirm === undefined &&
            (await passCoversPress(context, id, target, name, stack))
          ) {
            underPass = name;
          }
          const isCommit = flagged && underPass === undefined;
          if (isCommit) {
            // Real sites go to the last step before payment and never past it (decision RV1),
            // whatever was asked or said yes to, on the page itself and on any frame in it, except
            // where N4 lets the founders say yes to it, bound to it (RR3).
            const onReal = await realSiteRefusalFor(
              target,
              name,
              marketOf(context)
            );
            if (onReal) return { done: false, stop: onReal };
            const bound = withConfirm(target, confirm);
            const binding = bindingNow(bound, name);
            if (!step.commit || !alone) {
              if (first && alone) {
                throw new Error(
                  "This press commits them and was not asked about. Nothing was pressed."
                );
              }
              askWith = commitFieldsOf(
                binding,
                bound,
                name,
                paidByOn(id, bound),
                termsFor(id, bound),
                learnedGoes(id, bound, name)
              );
              results.push({
                action: step.action,
                ref,
                error: "This press commits them, so it was not pressed.",
              });
              break;
            }
            // Once a yes: its binding, and where it said the press goes (BW54).
            const now = pressHashFor(
              id,
              bound,
              name,
              binding,
              step.commit.sendsTo
            );
            const learned = learnedGoes(id, bound, name);
            // The re-read just before the press: what they said yes to, where it goes and what is
            // being bought included (BW54).
            const changed = changedSinceAsked(
              bound,
              step.commit,
              binding,
              paidByOn(id, bound),
              termsFor(id, bound),
              learned
            );
            if (changed !== undefined) {
              noteRebound(id, bound, name, changed, true);
              refuse(
                changed === "destination"
                  ? await browserNote(
                      context,
                      "note/browser.yes.sends-elsewhere",
                      {
                        site: sayableSite(
                          sendsToOf(bound, learned) ??
                            hostOfAddress(bound.origin) ??
                            ""
                        ),
                      }
                    )
                  : changed === "items"
                    ? await browserNote(
                        context,
                        "note/browser.yes.order-changed"
                      )
                    : "The page has changed since they said yes: the site, the button, the total or another amount on it is different. Nothing was pressed. Read the page and ask again if it still makes sense.",
                "commit_gate"
              );
              break;
            }
            if (await pressedBefore(context, id, now)) {
              refuse(
                "This was pressed once already. It is never pressed twice: read the page and report what it shows.",
                "press_once"
              );
              break;
            }
            pressing = {
              hash: now,
              shown: step.commit,
              confirm,
              within: numbersOn(bound),
              // Where their yes lets this press go, checked at the instant it goes (BW54).
              goes: goesFor(bound, step.commit),
              // And the other site its question named: the press is held to it (BW62).
              sendsTo: step.commit.sendsTo,
              key: pressKeyOf(bound, name),
            };
          }
        }
        // A logged-in step goes only where the market lets one, before anything is typed.
        if (target?.secret === true) {
          const decision = await stack.authorize(
            { tool: "fill_from_vault", port: "browser" },
            ctl
          );
          if (decision.outcome !== "allow") {
            return {
              done: false,
              stop: "Logged-in steps are not done from here in this market. Stop and say they need to do this part themselves.",
            };
          }
        }

        const before = page;
        if (pressing) {
          resumeAfterAsking(id);
          // Written before the press, so a press that may have landed is never made again.
          const { hash } = pressing;
          updateRun(id, (current) => ({
            ...current,
            pressed: [...current.pressed, hash],
          }));
          await notePress(context, hash, pressing.shown, before.url);
        }
        // A press the commit gate's yes covered may carry their details on its own journey (BW53).
        const sent: PageAction =
          action.type === "click" && pressing
            ? {
                ...action,
                acceptConfirm: pressing.confirm,
                confirmWithin: pressing.within,
                yes: true,
                goes: pressing.goes,
                sendsTo:
                  pressing.goes === undefined ? undefined : pressing.sendsTo,
              }
            : action.type === "click" && underPass !== undefined
              ? { ...action, yes: true }
              : action;
        const actedAt = Date.now();
        // What the screen cost this call before the step, so its span says what the step's own cost.
        const screenedBefore = guardTallyNow();
        // A site's budget that keeps the browser away is kept on the job by `browserWork` (CO-4).
        let outcome = await port.act(id, sent, ctl);
        // Pop-ups are dismissed only where the page stands on one of the job's sites (BW46).
        let after = await port.observe(id, ctl, {
          dismissAt: await dismissibleAt(context, id, outcome.url),
        });

        // A fill or a choice that took the page to another site by itself (a chosen suggestion's
        // own script, BW36) has no press of the worker's and no line of a read that vouches for
        // where it went, so the rules of a press off the site refuse it (BW30, BW33): the browser
        // goes back to the page it was on, nothing is done there, and the worker is told why. A
        // site the job is on already, or one their yes named (QZ2), is no other site.
        if (
          (action.type === "fill" || action.type === "select") &&
          !sameSiteOrNone(after.url, before.url)
        ) {
          const there = ownSiteOf(hostOfAddress(after.url) ?? "");
          const job = runOf(id);
          if (there !== job.site && !(job.passSites ?? []).includes(there)) {
            await goBackTo({ port, ctl }, id, before.url);
            refuse(
              await browserNote(context, "note/browser.one-site.fill-left"),
              "left_site"
            );
            break;
          }
        }

        // Decision BW17: a confirm this press raised was dismissed. One that would not commit them
        // is accepted by pressing again with its words; one that would is asked about, bound to them.
        const raised = (after.dialogs ?? []).find(
          (dialog) =>
            dialog.type === "confirm" &&
            dialog.outcome === "dismissed" &&
            dialog.ref === ref
        );
        if (raised && target && ref !== undefined && action.type === "click") {
          const pressedAs =
            pressedName({ ...step, session_id: id }, target) ?? target.name;
          const confirmCommits =
            pressing !== undefined ||
            commitsOnThisPage({
              name: raised.message,
              pageText: raised.message,
            }) ||
            commitsOnThisPage({ name: pressedAs, pageText: target.pageText });
          if (confirmCommits) {
            updateRun(id, (current) => ({
              ...current,
              confirms: { ...current.confirms, [ref]: raised.message },
            }));
            const raisedOn = withConfirm(target, raised.message);
            askWith = commitFieldsOf(
              bindingNow(raisedOn, pressedAs),
              raisedOn,
              pressedAs,
              paidByOn(id, raisedOn),
              termsFor(id, raisedOn)
            );
            // What the model is told quotes the dialog as this very page's view hands it on
            // (SCV-PV6): as its one read left it. With the boundary's browser step off, it is
            // quoted as v0.33.7 quoted it, as the page raised it (SCV-PV14). The raised message
            // itself goes back to the port alone, as its echo.
            const raisedView = await viewOf(context, after, id);
            const shown = raisedView.dialogs.find(
              (dialog) =>
                dialog.type === "confirm" &&
                dialog.outcome === "dismissed" &&
                dialog.ref === ref
            )?.said.value;
            // An empty confirm is said to be empty, never quoted as held (SCX2). Where the screen
            // held it or could not read it, the reading below carries the read's note (SCX3).
            const quoted = asBefore(raisedView)
              ? `"${raised.message}"`
              : shown?.trim() === ""
                ? "a confirm with no words in it"
                : `"${shown ?? heldBackNotice}"`;
            next = `Pressing it raised ${quoted}, which commits them, and it was not accepted. To ask them, send this click again, alone, with the commit fields.`;
          } else {
            outcome = await port.act(
              id,
              { type: "click", ref, acceptConfirm: raised.message },
              ctl
            );
            after = await port.observe(id, ctl);
          }
        }

        // A press that chooses one seller from a list of sellers may hand the booking on to that
        // seller's own site, in a new tab or by a redirect, and a site may open that tab a moment
        // after the press (QB1). Its page is waited for, briefly, and only read: nothing is pressed
        // again. Leaving the site only says where the browser went: what the seller's page shows
        // is still read for a booking or a payment, as any bound press's page is (QZ1).
        const chosen =
          target !== null && presses(action)
            ? sellerChosenBy({
                name: pressedName({ ...step, session_id: id }, target) ?? "",
                nearText: target.nearText,
              })
            : undefined;
        if (chosen !== undefined && sameSiteOrNone(after.url, before.url)) {
          after = await sellerPageAfter(
            () => port.observe(id, ctl),
            before.url,
            after
          );
        }
        const leftForSeller =
          chosen !== undefined && !sameSiteOrNone(after.url, before.url);
        if (leftForSeller) {
          outcome = { ...outcome, url: after.url, navigated: true };
          // Only a press their yes named the seller in makes the seller's site this job's: a
          // page's own button or link never widens where the job may go (QB1, QZ2).
          if (pressing !== undefined) {
            notePassReached(id, before.url, after.url);
          }
        }

        // In transit (BW51). An act allowed to leave (BW46's list: a press their yes bound or
        // covered, or onto a site their yes named; a press of a line a read of the screen passed
        // whole, BW33; a navigate to a site their own message gave, STY1) is followed wherever its
        // journey goes, however each hop was set off, until the worker next looks: where the
        // browser rests is a followed site for reading, its chain recorded, every site of it passed
        // through the domain table. What may be done there is unchanged (BW3, BW6). An act not
        // allowed to leave keeps its refusal (BW33, BW46's `left_site`). A move past the act's
        // stretch is nobody's: `off_site`, as BW40 has it. Nothing is widened: `passSites` stays
        // their yes's alone.
        // A press their yes bound, whose page stated where it goes, that the page then sent to a site
        // that yes did not name (BW54, the round's D1): the form's own submission or the link's own
        // navigation was stopped before it went there. The press itself was made: whatever the
        // page's own script did as it was pressed still happened, so the page may have changed and
        // is read again. That site is kept, so the next question names it, says the page changed
        // where it sends the order, and the next yes is bound to it.
        const turned = outcome.journey?.turned;
        if (pressing !== undefined && turned !== undefined) {
          const went = ownSiteOf(turned);
          const { key } = pressing;
          updateRun(id, (current) => ({
            ...current,
            transit: undefined,
            pressWent: { ...current.pressWent, [key]: went },
            rebound: { ...current.rebound, [key]: "destination" },
          }));
          // Kept on the job in fixed words, no word of the page's: the press was made and its
          // navigation stopped, so it is settled for the resume records, never left as one that
          // may have landed (OR-RESUME-RECORDS, BW56).
          await recordEvidence(context, {
            kind: "page",
            source: "browser_act",
            url: before.url,
            text: `After pressing "${pressing.shown.button}" on ${pressing.shown.site}, the page tried to send it on to ${went}, which is not where the page said it goes when they were asked. That was stopped before the order went to ${went}. Anything the page's own script did as it was pressed still happened, so the page may have changed.`,
          });
          refuse(
            await browserNote(context, "note/browser.yes.press-stopped", {
              site: sayableSite(turned),
            }),
            "commit_gate"
          );
          break;
        }
        // A detail of theirs the page tried to send to another site with this step, stopped before
        // it left (BW53): said, with the ways on.
        if (outcome.journey?.held === true) {
          refuse(
            await browserNote(context, "note/browser.one-site.detail-kept", {
              site: sayableSite(hostOfAddress(before.url) ?? ""),
            }),
            "detail_gate"
          );
          updateRun(id, (current) => ({ ...current, transit: undefined }));
          break;
        }
        const mayLeave = presses(action) || action.type === "navigate";
        const leaveRefusal = async (landed: string | undefined) => {
          const named = runOf(id).passSites ?? [];
          if (landed !== undefined && named.includes(landed)) return undefined;
          if (action.type === "navigate") {
            const sentTo = ownSiteOf(hostOfAddress(action.url) ?? "");
            return named.includes(sentTo) ||
              (await sitesTheyGave()).includes(sentTo)
              ? undefined
              : ("left_site" as const);
          }
          if (pressing !== undefined || underPass !== undefined) {
            return undefined;
          }
          // The page this call began on, where this step's page differs from it only in a box a
          // step of this call ticked: its read proves the same lines, and the page is not read a
          // second time for that alone (the thirty steps' lane spent a whole read on each).
          return unprovenPress(
            await viewOf(
              context,
              onlyTickedSince(standing, before) ? standing : before,
              id,
              { read: true }
            ),
            ref
          );
        };
        const allowedToLeave =
          mayLeave &&
          outcome.journey !== undefined &&
          (await leaveRefusal(undefined)) === undefined;
        updateRun(id, (current) => ({
          ...current,
          transit:
            allowedToLeave && outcome.journey !== undefined
              ? { act: outcome.journey.act, how: action.type }
              : undefined,
        }));
        const landedOn = ownSiteOf(hostOfAddress(after.url) ?? "");
        if (
          mayLeave &&
          !sameSiteOrNone(after.url, before.url) &&
          !(leftForSeller && pressing !== undefined) &&
          landedOn !== "" &&
          landedOn !== runOf(id).site &&
          (await standsAt(context, id, after.url)) !== "here"
        ) {
          const why = await leaveRefusal(landedOn);
          if (why !== undefined) {
            await goBackTo({ port, ctl }, id, before.url);
            refuse(
              why === "left_site"
                ? await browserNote(
                    context,
                    "note/browser.one-site.address-left"
                  )
                : await unprovenWords(context, why),
              why
            );
            break;
          }
          const rested = await followJourney(
            context,
            id,
            after.url,
            outcome.journey,
            { act: outcome.journey?.act ?? -1, how: action.type }
          );
          if (rested.kind === "barred") {
            await goBackTo({ port, ctl }, id, before.url);
            return { done: false, stop: rested.words };
          }
          if (rested.kind === "nobody") {
            await goBackTo({ port, ctl }, id, before.url);
            refuse(
              await browserNote(context, "note/browser.one-site.off-site"),
              "off_site"
            );
            break;
          }
          next ??= rested.note;
        }

        const stillThere = (reading: PageSnapshot) =>
          ref === undefined
            ? false
            : reading.elements.some(
                (element) => element.ref === ref && element.disabled !== true
              );
        const expectation = step.expect
          ? { text: step.expect.text, urlIncludes: step.expect.url_includes }
          : undefined;
        // A bound press is judged over the whole window its question reads, its page's lines,
        // and any other step over the reading as it is (BA-LINES-FIELD, decision BB1).
        const pageOf = (reading: PageSnapshot) =>
          pressing === undefined
            ? {
                state: { url: reading.url, fingerprint: reading.fingerprint },
                words: reading.text,
              }
            : pressPageOf(reading);
        // Wave 3c L: the page and what the site heard decide, never the channel that acted.
        const factsOf = (
          reading: PageSnapshot,
          facts: Partial<VerifyInput>
        ): VerifyInput => ({
          before: pageOf(before).state,
          after: pageOf(reading).state,
          afterText: pageOf(reading).words,
          beforeText: pageOf(before).words,
          navigated: outcome.navigated,
          targetStillThere: stillThere(reading),
          expect: expectation,
          heard: outcome.heard,
          rungs: outcome.rungs,
          actedHost: target === null ? undefined : hostOfAddress(target.origin),
          blocked: target?.enabled === false ? "disabled" : undefined,
          stillLoading: reading.stillLoading,
          // A bound press is confirmed only on positive proof (VC1), wherever it took the browser.
          commits: pressing?.shown.button,
          alerted:
            pressing === undefined ? undefined : newlyAlerted(before, reading),
          ...facts,
        });
        // A bound press's page that nothing says failed goes to the decision layer, whose clear
        // "succeeded" is the one thing that can confirm it; failed or late, it is unclear (VC1).
        // The verdicts whose page the decision layer positively read as not yet finished (QY1).
        const readUnfinished = new WeakSet<Verdict>();
        const judged = async (
          reading: PageSnapshot,
          facts: Partial<VerifyInput>
        ) => {
          const facing = factsOf(reading, facts);
          if (pressing === undefined || !needsConfirmation(facing)) {
            return judge(facing);
          }
          // The page's lines, before and after, so what the press brought is what it really brought,
          // and the question is asked only when both readings held every line (decisions VC3, BB1).
          // The page it reads is the screen's one read of it, made before the question, so the
          // question reads the page only as screened and it is not read again after (SCV6): a page
          // the screen held or could not read confirms nothing, and nothing is asked. The pressed
          // label it names is the target's name as code read it, raw by record (G14, G16,
          // SCV-PV17). With the
          // boundary's browser step off, the question reads the page as read, as in v0.33.7 (SCV9).
          // It reads the page's lines alone, and what the press added to them, both from the two
          // pages' views in one form (SCV-PV1), so it is asked only where every line of the page
          // it left was read and passed: a page held, unread or read only in part confirms
          // nothing (SCZ1). The page before is only taken away from it and none of its words is
          // read, so how the screen read that page decides nothing (SCV-PV18).
          // The page before is viewed first, so its read is the one the run kept of it.
          const was = await viewOf(context, before, id);
          const shown = await viewOf(context, reading, id);
          const brought = added(was, shown);
          const unread =
            !questionReads(shown.lines.verdict) ||
            !questionReads(brought.verdict);
          const reads = {
            button: pressing.shown.button,
            page: maskStandIns(shown.lines.value),
            added: maskStandIns(brought.value),
            whole: was.whole && shown.whole,
          };
          const skipped = unread ? "screen_held" : confirmationSkipOf(reads);
          // Why it was not read whole, for the run's end count (BA-COUNTS' `kind`, IN18).
          if (skipped !== undefined) {
            updateRun(id, (current) => ({
              ...current,
              confirmSkipped: skipped,
            }));
          }
          const read = unread
            ? notConfirmed
            : await confirmationOf(context, stack, reads);
          const judgedNow = judge({ ...facing, confirmation: read.said });
          if (read.unfinished) readUnfinished.add(judgedNow);
          return judgedNow;
        };
        let verdict: Verdict | undefined =
          action.type === "find_text" || action.type === "scroll"
            ? undefined
            : await judged(after, {});
        if (verdict?.cause === "race") {
          // Read again after a wider wait, and only read: what was pressed is never pressed again.
          await new Promise((resolve) => setTimeout(resolve, raceWaitMs));
          const later = await port.observe(id, ctl);
          const again = await judged(later, {
            heard: undefined,
            stillLoading: false,
          });
          after = later;
          // What then shows decides: done, or a page that says it did not go through (VB1).
          if (again.verification === "confirmed" || again.failed === true) {
            verdict = again;
          }
        } else if (
          verdict?.cause === "missed" &&
          (expectation?.text !== undefined || pressing !== undefined) &&
          after.see?.channel === "dom"
        ) {
          // Read again on the next see channel, for words the DOM reading did not show.
          const outlined = await port.observe(id, ctl, { from: "ax" });
          const seen = await judged(outlined, {});
          if (seen.verification === "confirmed") verdict = seen;
        }
        const verification = verdict?.verification;
        if (verdict) {
          // Its time as the screen's and the rest (the page's: the press, the waits and reads), the
          // guard's checks in it, and where it acted and left the browser (BW22). Codes, counts
          // and the site's registrable domain alone: never a path, a query or a word of the page.
          const screenedNow = guardTallyNow();
          const screenMs = Math.max(0, screenedNow.ms - screenedBefore.ms);
          traceSpan("browser.step", {
            startedAt: actedAt,
            // The verdict as the span's own outcome, so the rollups see it (BA-COUNTS, IN18):
            // confirmed is ok, refuted failed, and inconclusive unknown. It had always read ok.
            outcome: stepOutcomeOf(verdict.verification),
            attributes: {
              port: "browser",
              step_kind: action.type,
              stage:
                outcome.rungs === undefined
                  ? "none"
                  : ladderCode(outcome.rungs),
              outcome: verdict.verification,
              trigger: verdictCode(verdict),
              row_count:
                outcome.heard === undefined
                  ? 0
                  : writesOf(outcome.heard, [
                      hostOfAddress(before.url),
                      target === null
                        ? undefined
                        : hostOfAddress(target.origin),
                    ]).length,
              site_domain: stepSiteOf(hostOfAddress(before.url)),
              frame_kind: frameKindOf(ref),
              followed: !sameSiteOrNone(after.url, before.url)
                ? "left_site"
                : outcome.navigated
                  ? "navigated"
                  : "none",
              see_channel: after.see?.channel,
              screen_ms: screenMs,
              page_ms: Math.max(0, Date.now() - actedAt - screenMs),
              guard_calls: screenedNow.calls - screenedBefore.calls,
            },
          });
        }
        // A press the site took, or had not finished answering, is held against its page.
        const landed =
          verdict !== undefined &&
          ref !== undefined &&
          presses(action) &&
          ((verdict.verification === "confirmed" && verdict.proof === "hear") ||
            verdict.cause === "race");
        const site = ownSiteOf(hostOfAddress(after.url) ?? "");
        updateRun(id, (current) => ({
          ...current,
          steps: current.steps + 1,
          site: current.site ?? site,
          refuted:
            current.refuted +
            (verdict !== undefined && countsTowardsVision(verdict) ? 1 : 0),
          landed: landed
            ? [...current.landed, landedKey(after, ref)].slice(-50)
            : current.landed,
          last: { url: after.url, fingerprint: after.fingerprint },
          lastStepAt: Date.now(),
          loop: recordAction(
            current.loop,
            { ...step, type: step.action },
            before,
            after,
            verification === "refuted"
          ),
          confirms:
            pressing && ref !== undefined
              ? Object.fromEntries(
                  Object.entries(current.confirms).filter(
                    ([key]) => key !== ref
                  )
                )
              : current.confirms,
        }));
        const found =
          action.type === "find_text"
            ? await foundOf(context, id, after, outcome.found ?? [])
            : undefined;
        // What the field holds by code alone: as asked, or a day in the page's own format, which
        // the ladder read back as that day (BW29); a page that left has no field to read.
        const filled = action.type === "fill" && !outcome.navigated;
        results.push({
          action: step.action,
          ref,
          verification,
          cause: verdict?.cause,
          why: verdict === undefined ? undefined : verdictLine(verdict),
          found: found?.refs,
          found_count: found?.refs.length,
          found_lines: found?.lines,
          took: filled
            ? outcome.holds === undefined || outcome.field === "dated"
            : undefined,
          holds_length: filled
            ? (outcome.holds ?? action.text).length
            : undefined,
          moved: outcome.moved,
          field: outcome.field,
          suggestions: outcome.suggestions,
          chose: outcome.chose,
        });
        // The suggestions a fill drew, for the next action to press one (BW28).
        if (outcome.chose !== undefined) {
          next ??= await browserNote(
            context,
            "note/browser.suggestion-chosen",
            {
              ref: outcome.chose,
            }
          );
        } else if ((outcome.suggestions ?? []).length > 0) {
          next ??= await browserNote(context, "note/browser.suggestions");
        }
        // Handed on (QB1) only where the seller's page was read and shows neither a booking nor a
        // payment, nor an error: its own reading's "succeeded" or "failed", or words newly on it
        // that say it was done, go the way of any bound press, receipt and all (QZ1). The reading
        // must also have said, given in time, that the page is not yet finished: a late, skipped,
        // refused or unsure one leaves it unconfirmed, stage kept, and words can only take a
        // hand-on away, never make one (QY1).
        const handedOn =
          pressing !== undefined &&
          leftForSeller &&
          verdict !== undefined &&
          readUnfinished.has(verdict) &&
          verification !== "confirmed" &&
          verdict.failed !== true &&
          !commitShows(pressing.shown.button, before.text, after.text).claimed;
        // The page a press left goes through the screen before it is kept, so one it held is kept
        // as held, quotes nothing and backs no claim (TF22). Its view is the reading after the
        // loop's too, so the same page is not read again.
        // The page before first, so its read is the one the run kept of it, then the page after.
        const beforeRead = pressing
          ? await viewOf(context, before, id)
          : undefined;
        const afterRead = pressing
          ? await viewOf(context, after, id, { read: true })
          : undefined;
        if (pressing && afterRead && handedOn) {
          // The same job, going on at the seller's own site to the step before payment. What the
          // page showed is said, and nothing is claimed of what it did not show.
          const seller = ownSiteOf(hostOfAddress(after.url) ?? "");
          evidenceId = await recordEvidence(context, {
            kind: "page",
            source: "browser_act",
            url: after.url,
            text: maskStandIns(
              `After pressing "${pressing.shown.button}" on ${pressing.shown.site}, it went on to ${seller}, the seller's own site. ${evidenceOf(afterRead, "press")}`
            ),
          });
          if ((await commitRefusalOn(after.url)) !== undefined) {
            void pictureAfterPress(
              context,
              { port, ctl, id },
              pressing.shown,
              false,
              after.fingerprint,
              seller
            );
          }
          next = `That press handed the booking on to ${seller}, the seller's own site, so this job goes on there to the step before payment, and stops there. Say it is on ${seller}'s own site now and what its page shows; never say it is booked or paid, or that nothing was. Their details go in only after share_details.`;
        } else if (pressing && beforeRead && afterRead) {
          evidenceId = await recordEvidence(context, {
            kind: "page",
            source: "browser_act",
            url: after.url,
            text: maskStandIns(
              `After pressing "${pressing.shown.button}": ${evidenceOf(afterRead, "press")}`
            ),
          });
          // The one press, asked about and bound, and the page then showing what it was for: that
          // is what a receipt is here. Anything less leaves none, so nothing can claim it was done.
          // The site's answer alone is never enough (audit VA1): sites answer 200 to a booking that
          // failed, so a press proved only by hearing leaves no receipt.
          // Only the page newly showing it done, with no error, is proof here (VB1).
          const done =
            verification === "confirmed" && verdict?.proof === "expect"
              ? receiptActionOf(
                  pressing.shown,
                  `${before.text}\n${pressing.confirm ?? ""}`
                )
              : undefined;
          receiptId = done
            ? await recordEvidence(context, {
                id: `receipt-${pressing.hash.slice(0, 32)}`,
                kind: "receipt",
                action: done,
                source: "browser_act",
                url: after.url,
                text: `${pressing.shown.site} showed this after "${pressing.shown.button}" was pressed once: ${evidenceOf(afterRead, "press", 600)}`,
              })
            : undefined;
          // What it did goes on the purchases ledger, from the receipt and nothing a model wrote:
          // an order or booking placed, or their newest order on that site cancelled (FN7).
          const worker = taskWorkerIdentity(context.session.auth);
          if (receiptId !== undefined && done !== undefined && worker) {
            await ledgerOfPress(worker, {
              done,
              site:
                ownSiteOf(hostOfAddress(after.url) ?? "") ||
                pressing.shown.site,
              origin: new URL(after.url).origin,
              button: pressing.shown.button,
              total: pressing.shown.total,
              url: after.url,
              hash: pressing.hash,
              paidBy: pressing.shown.paidBy,
            });
          }
          // Where it got to, in code: confirmed only with the receipt, otherwise unconfirmed (VC1).
          // A page the screen held is quoted to nobody (TF22), and an unread quote says so.
          stage = await pressStageOf(context, beforeRead, afterRead, {
            button: pressing.shown.button,
            total: pressing.shown.total,
            confirmed: receiptId !== undefined,
          });
          await keepStage(context, id, stage, after.url);
          // On a real site, what it showed after the one press goes to them as proof (N4, RR3).
          if ((await commitRefusalOn(after.url)) !== undefined) {
            void pictureAfterPress(
              context,
              { port, ctl, id },
              pressing.shown,
              receiptId !== undefined,
              after.fingerprint
            );
          }
          if (receiptId === undefined) {
            const button = stage.pressed ?? "the button";
            next =
              stage.page_says === undefined
                ? `Nothing confirms it went through, so it is never pressed again on this yes. Report exactly this: you pressed "${button}" but couldn't confirm it went through, and they should check before trying again. Never say it is booked or paid.`
                : `Nothing confirms it went through, so it is never pressed again on this yes. Report exactly this: you pressed "${button}" but couldn't confirm it went through; the page says: "${stage.page_says}". They should check before trying again. Never say it is booked or paid.${stage.screen === "unscreened" ? ` ${notScreenedNote}` : ""}`;
          }
        }
        if (underPass !== undefined && target) {
          // On the record as their yes's, which the judge reads, and never as a commit (RR4).
          await recordEvidence(context, {
            id: `pass-${bindingHash(bindingNow(target, underPass)).slice(0, 24)}`,
            kind: "tool_result",
            source: "browser_act",
            url: after.url,
            text: `Pressed "${underPass}" on ${siteShown(target)} with no question: their yes to take this pick to the step before payment covers adding it to the cart and the checkout's steps there. Nothing was paid or ordered.`,
          });
          notePassReached(id, before.url, after.url);
        }
        // Remembered for a recipe by what it acted on, never by what was typed (wave 3c M, REC2).
        noteActed(id, {
          action,
          before,
          after,
          target,
          verification,
          navigated: outcome.navigated,
          commit: pressing !== undefined,
          receipt: pressing !== undefined && receiptId !== undefined,
          personal:
            target && action.type === "fill"
              ? personalKindFor(target, action.text)
              : undefined,
        });
        const movedOn =
          outcome.navigated || elementsKeyOf(after) !== elementsKeyOf(before);
        // The press that took a form that took stand-ins on, so their details can follow it (VA3).
        if (
          movedOn &&
          ref !== undefined &&
          presses(action) &&
          verification !== "refuted"
        ) {
          noteLeftStandInPage(
            id,
            ownSiteOf(hostOfAddress(before.url) ?? ""),
            before,
            ref
          );
        }
        page = after;
        if (askWith || movedOn || verification === "refuted") break;
      }
      /* oxlint-enable eslint/no-await-in-loop */

      const current = runOf(id);
      if (
        next === undefined &&
        results.at(-1)?.verification === "refuted" &&
        current.refuted >= refutedBeforeVision
      ) {
        next =
          "Two steps have done nothing. computer_action can now be used on this page.";
      }
      if (askWith) {
        next ??=
          "This press commits them. To ask them, send this action again, alone, with commit copied exactly.";
      }
      const verdict = loopVerdict(current.loop, Date.now() - current.startedAt);
      // Kept for the run's end count: the stop the loop gave (BA-COUNTS, IN18).
      if (verdict.stop && current.stopped === undefined) {
        const stopped = verdict.stop;
        updateRun(id, (state) => ({ ...state, stopped }));
      }
      if (verdict.warn) {
        updateRun(id, (state) => ({
          ...state,
          loop: { ...state.loop, warned: true },
        }));
      }
      // The page the call ends on is read to the model only where the browser stands where this job
      // may be (BW40): a read again after a race, or a seller's page waited for, may find it
      // anywhere, and the causes above vouch only for where each step itself went.
      const ended = await pageOnSite(context, { port, ctl }, id, page);
      page = ended.page;
      next ??= ended.followed;
      // A press's page was viewed above, so this reads it no second time (`viewOf`).
      const reading = await presentPage(context, id, page, false, {
        capture: () => port.capture(id, { kind: "viewport" }, ctl),
      });
      // A block, an error, a check or an empty page is never a milestone captioned as results (RR1).
      if (reading.milestone) {
        await showMilestone(context, id, await viewOf(context, page, id), {
          port,
          stack,
          ctl,
        });
      }
      return {
        results,
        commit: askWith,
        evidence_id: evidenceId ?? reading.evidence_id,
        receipt_id: receiptId,
        stage,
        next,
        stop:
          reading.stop ??
          (verdict.stop ? budgetLine(current, verdict.stop) : undefined),
        nudge: verdict.nudge,
        budget: verdict.warn,
        memory:
          current.memory.length > 0 ? current.memory.join(" | ") : undefined,
        url: reading.url,
        note: reading.note,
        page: reading.page,
      };
    }, context),
});
