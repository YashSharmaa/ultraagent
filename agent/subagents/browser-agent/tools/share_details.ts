import controlPlane from "@config/control-plane";
import { sessionScreenHolds } from "@agent/lib/messaging/screen";
import type { ScreenHolds } from "@core/content-screen/holds";
import { viewOf } from "../lib/reading";
import { registeredTool } from "../lib/tool-results";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { hostOfAddress, ownSiteOf } from "@core/browser/domains";
import {
  feeLine,
  feesShown,
  orderBoundOf,
  orderWithValues,
  pinBoxOf,
  repeatLine,
  repeatShown,
  shownAmount,
  slotLine,
  slotOf,
  termsLine,
  termsShown,
  totalIn,
} from "@core/browser/commit";
import { listVaultItems, readVaultSecret } from "@db/services/vault";
import { parseAddressVaultPayload } from "@shared/vault/schema";
import type { AccessScope } from "@shared/identity/access-scope";
import {
  findPlaced,
  readingHoldsStandIn,
  samePage,
  showsStandIn,
  standInFor,
  takesStandIn,
} from "@core/browser/stand-ins";
import { personalKindOf, personalKindsInWords } from "@core/browser/steps";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { holdForAnswer, noteQuestion, releaseAfterAnswer } from "../lib/commit";
import { noteTyped } from "../lib/recipes/trail";
import {
  browserWork,
  resumeAfterAsking,
  runOf,
  standInPagesOf,
  standInsLeft,
  updateRun,
} from "../lib/session";
import { standingBrowser } from "../lib/standing";
import type { RunState, ShownBeside } from "../lib/session";
import { markSwapped, swapInCode } from "../lib/stand-ins";
import { knowDetail } from "../lib/known-details";

const detailSchema = z.enum(["name", "email", "phone", "address", "birthday"]);

const inputSchema = z.object({
  session_id: z.string().min(1),
  /** The site the page is on, as browser_snapshot showed its address. */
  site: z.string().min(1).max(300),
  /** Every detail the form needs from them, so they are asked once. */
  details: z.array(detailSchema).min(1).max(5),
  /**
   * The total the booking will charge, when the task or the page already says it. Then this one
   * question also covers pressing the final button on this site, once, at exactly that total.
   */
  book_total: z.string().max(60).optional(),
  /**
   * With a yes over stand-ins (book_total on the page with the total): their real value for each
   * detail. Nothing is typed before their yes; after it, this goes back to the form, types them in
   * place of every stand-in, reads the form back and comes forward again, in code (VA3).
   */
  their: z
    .array(z.object({ detail: detailSchema, text: z.string().min(1).max(200) }))
    .max(5)
    .optional(),
  /**
   * Only after their yes was given over stand-ins, and only when it says to: their real details,
   * each typed here into the form's field in place of its stand-in (decision WQ3). Every field
   * that took a stand-in on this page must be in it. Asks nothing new.
   */
  fill: z
    .array(
      z.object({
        ref: z.string().min(1).max(16),
        detail: detailSchema,
        text: z.string().min(1).max(200),
      })
    )
    .min(1)
    .max(6)
    .optional(),
});

type ShareInput = z.infer<typeof inputSchema>;

/** The total a call names, as a yes is bound to it, or empty when it names none. */
const totalOf = (input: ShareInput) =>
  input.book_total === undefined ? "" : totalIn(`Total ${input.book_total}`);

/** Their values, when the call sends any. An empty list is none. */
const theirOf = (input: ShareInput) =>
  input.their !== undefined && input.their.length > 0 ? input.their : undefined;

/**
 * Whether this call is the swap: a yes over stand-ins waits on this site, and it sends their
 * values, by field (`fill`) or by detail (`their`). One sent with no such yes waiting is not one,
 * and its values are left out, so the call asks as any first one does.
 */
const isSwap = (run: RunState, input: ShareInput, site: string) =>
  ((input.fill !== undefined && input.fill.length > 0) ||
    theirOf(input) !== undefined) &&
  run.bookPending?.site === site;

/** A swap by detail, done in code, under the yes already given at this total (VA3). */
const theirCovered = (run: RunState, input: ShareInput, site: string) => {
  const their = theirOf(input);
  return (
    their !== undefined &&
    run.bookPending?.site === site &&
    totalOf(input) !== "" &&
    run.bookPending.total === totalOf(input) &&
    input.details.every((kind) => run.shared[site]?.includes(kind) === true) &&
    standInPagesOf(run, site).every((page) =>
      page.fields.every((field) =>
        their.some((one) => one.detail === field.detail)
      )
    )
  );
};

/**
 * Their real details going in where stand-ins were, which their earlier yes already covers: the
 * same site and total that yes named, and every detail already given (decision WQ3).
 */
function swapCovered(
  run: RunState,
  input: ShareInput,
  site: string,
  snapshot: PageSnapshot
) {
  const pending = run.bookPending;
  const total = totalOf(input);
  // Every field that took a stand-in on this page gets their detail, and nothing else is filled
  // here: a swap of some of them would leave the rest standing in (audit of wave 3c, VA3).
  const page = standInPagesOf(run, site).find((one) =>
    samePage(one.url, snapshot.url)
  );
  const fill = input.fill ?? [];
  const recorded =
    page?.fields.map((field) => ({
      ref: findPlaced(snapshot, field),
      detail: field.detail,
    })) ?? [];
  const everyOne =
    page !== undefined &&
    recorded.every(
      ({ ref, detail }) =>
        ref !== undefined &&
        fill.some((one) => one.ref === ref && one.detail === detail)
    ) &&
    fill.every((one) =>
      recorded.some(
        ({ ref, detail }) => ref === one.ref && detail === one.detail
      )
    );
  return (
    input.fill !== undefined &&
    pending?.site === site &&
    total !== "" &&
    pending.total === total &&
    input.details.every((kind) => run.shared[site]?.includes(kind) === true) &&
    input.fill.every(({ detail }) => input.details.includes(detail)) &&
    everyOne
  );
}

/**
 * On a booking, a yes asked before any total shows is the first of two questions. So the first
 * time on a site, with no total named or shown, stand-ins go in first and the question waits for
 * the page with the total (WQ3). A form that will not take them asks here, as before.
 */
function standInsFirst(
  run: RunState,
  input: ShareInput,
  site: string,
  snapshot: PageSnapshot,
  offered: boolean
) {
  return (
    offered &&
    run.loop.booking &&
    totalOf(input) === "" &&
    totalIn(snapshot.text) === "" &&
    run.standIns?.includes(site) !== true &&
    run.bookPending === undefined
  );
}

/** A yes asked after stand-ins went in is bound to the total the page it is asked on shows. */
function standInTotalWrong(
  run: RunState,
  input: ShareInput,
  site: string,
  snapshot: PageSnapshot
) {
  const total = totalOf(input);
  return (
    run.standIns?.includes(site) === true &&
    !isSwap(run, input, site) &&
    total !== "" &&
    totalIn(snapshot.text) !== total
  );
}

/**
 * Each field it would type their detail into, checked before any is typed: a field for that
 * detail that takes text and holds no secret, and a value that is no stand-in and no line.
 */
async function swapTargets(
  port: BrowserPort,
  ctl: Ctl,
  sessionId: string,
  fill: NonNullable<ShareInput["fill"]>
) {
  const checked = await Promise.all(
    fill.map(async ({ ref, detail, text }) => {
      const found = await port.target(sessionId, { ref }, ctl);
      return (
        found?.enabled === true &&
        !showsStandIn(text) &&
        !/[\r\n]/u.test(text) &&
        takesStandIn(found, detail, personalKindOf(found.fieldKind, text))
      );
    })
  );
  return checked.every(Boolean);
}

/**
 * The page read through the screen, as its one view reads it (SCV-PV8), then the hold the session
 * stands under (BRF8). The total, the summary's slot and the fees and terms beside it are still
 * read off the page as the browser wrote it: they bind the yes to exactly what the final press
 * will be checked against (`changedSinceAsked`, G12), so the question names what binds, and a page the
 * screen held or could not read says so in the question by this hold.
 */
async function screenHoldAsked(
  context: Parameters<ApprovalPolicy<ShareInput>>[0],
  snapshot: PageSnapshot,
  sessionId: string
): Promise<ScreenHolds["reason"]> {
  await viewOf(context, snapshot, sessionId, { read: true });
  return (await sessionScreenHolds(context.session.auth)).reason;
}

/**
 * What the page names beside the total, read by code as the final press reads it (`commitFieldsOf`):
 * its fees, its change and cancel terms (or the last this run read on the site), and a charge that
 * comes later (C3F5). The question names each, and the yes covers the press only while they stay.
 */
function shownBeside(run: RunState, site: string, text: string): ShownBeside {
  const terms = termsShown(text);
  // And the order's own lines, read as the press's check reads them (BW54, BW61): bound, never
  // named, so the final press goes on this yes only while the page shows the same order.
  const order = orderBoundOf(text);
  const shown: ShownBeside = {
    fees: feesShown(text),
    terms: terms === "" ? (run.termsSeen?.[site] ?? "") : terms,
    repeat: repeatShown(text),
  };
  return order === "" ? shown : { ...shown, order };
}

/**
 * What a yes asked over a page that showed stand-ins is bound to once their own values replaced
 * them (WQ3, BW61): the order's lines as they read with each stand-in put as their value, so the
 * final press goes on that yes over the same order with their details in.
 */
function shownOnceSwapped(
  shown: ShownBeside | undefined,
  values: readonly {
    readonly detail: z.infer<typeof detailSchema>;
    readonly text: string;
  }[]
): ShownBeside | undefined {
  if (shown?.order === undefined) return shown;
  return {
    ...shown,
    order: orderWithValues(
      shown.order,
      values.map(({ detail, text }) => ({ from: standInFor(detail), to: text }))
    ),
  };
}

/** "the total, fees and terms": what the press is bound to, as the question says it. */
function boundWords(shown: ShownBeside | undefined) {
  const named = [
    "total",
    ...(shown?.fees ? ["fees"] : []),
    ...(shown?.terms ? ["terms"] : []),
    ...(shown?.repeat ? ["later charge"] : []),
  ];
  if (named.length === 1) return undefined;
  return `${named.slice(0, -1).join(", ")} and ${named.at(-1) ?? ""}`;
}

/** The question's lines about fees, terms and a later charge, and what the press stays bound to. */
function shownLines(sessionId: string, callId: string, total: string) {
  let shown: ShownBeside | undefined;
  try {
    shown = runOf(sessionId).shownAsked?.[callId];
  } catch {
    shown = undefined;
  }
  const bound = boundWords(shown);
  return {
    lines: `${feeLine(shown?.fees)}${termsLine(shown?.terms)}${repeatLine(shown?.repeat)}`,
    until:
      bound === undefined
        ? `only if the total is still ${total}`
        : `only if the ${bound} are still these`,
  };
}

/** The screen's hold line for a details question asked under one (BRF8), or nothing. */
function screenLineOf(sessionId: string, callId: string | undefined) {
  if (callId === undefined) return "";
  try {
    const held = runOf(sessionId).screenAsked?.[callId];
    if (held === undefined) return "";
    return held === "attack_found"
      ? controlPlane.copy.commerce.screenHoldAttack
      : controlPlane.copy.commerce.screenHoldUnread;
  } catch {
    return "";
  }
}

/** Asked every time, after checking the site is the one the page is really on. */
const shareGate: ApprovalPolicy<ShareInput> = async (context) => {
  const input = context.toolInput;
  if (!input) return "user-approval";
  try {
    // Where the browser stands, checked before the page is read for their question (BW40).
    const {
      port,
      ctl,
      stack,
      page: snapshot,
    } = await standingBrowser(context, input.session_id);
    const actual = ownSiteOf(hostOfAddress(snapshot.url) ?? "");
    if (ownSiteOf(input.site) !== actual) {
      return {
        type: "denied",
        reason: `The page is on ${actual}, so ask about ${actual}. Nothing was shared.`,
      };
    }
    const run = runOf(input.session_id);
    if (isSwap(run, input, actual) && input.fill === undefined) {
      return theirCovered(run, input, actual)
        ? "not-applicable"
        : {
            type: "denied",
            reason:
              "their is only for their details in place of stand-ins, after their yes to this site at this book_total, with the same details and a value for every detail that took a stand-in. Nothing was typed.",
          };
    }
    if (isSwap(run, input, actual) && input.fill !== undefined) {
      if (!swapCovered(run, input, actual, snapshot)) {
        return {
          type: "denied",
          reason:
            "fill is only for their details in place of stand-ins, after their yes to this site at this book_total, with the same details, on the form that took them, and with every field there that took a stand-in. Nothing was typed.",
        };
      }
      return (await swapTargets(port, ctl, input.session_id, input.fill))
        ? "not-applicable"
        : {
            type: "denied",
            reason:
              "Each fill goes to a field for that detail that takes text, with their own value. Nothing was typed.",
          };
    }
    const offered =
      (
        await stack.authorize(
          {
            tool: "fill_stand_ins",
            port: "browser",
            effectClass: "reversible",
            features: ["bookingStandIns"],
          },
          ctl
        )
      ).outcome === "allow";
    if (standInsFirst(run, input, actual, snapshot, offered)) {
      return {
        type: "denied",
        reason:
          "This page shows no total yet, so a yes here would leave the final press to ask again. Fill this form with fill_stand_ins, continue to the page with the total, and call share_details there with that book_total: one question then covers both. Nothing was shared.",
      };
    }
    if (standInTotalWrong(run, input, actual, snapshot)) {
      return {
        type: "denied",
        reason: `This page shows ${totalIn(snapshot.text) || "no total"}, so book_total is that. Nothing was shared.`,
      };
    }
    // What the summary shows booked, read by code beside its total, for the question to name and
    // the yes to be bound to (BA-SLOT-BIND). Only a yes that also covers the final press has one.
    const booked =
      totalOf(input) === "" ? [] : slotOf(snapshot.lines ?? snapshot.text, "");
    // And the fees, terms and later charge beside that total, named and bound the same way (C3F5).
    const shown =
      totalOf(input) === ""
        ? undefined
        : shownBeside(run, actual, snapshot.lines ?? snapshot.text);
    // A yes that covers the final press is asked for knowing what the screen holds (BRF8, WGD5):
    // the page it is about is read through the screen first, as the worker reads a page (this
    // tool reads it raw, for its total and summary, and the worker may not have read it yet),
    // and a hold the session stands under is said in the question.
    const held =
      totalOf(input) === ""
        ? undefined
        : await screenHoldAsked(context, snapshot, input.session_id);
    updateRun(input.session_id, (current) => ({
      ...current,
      slotsAsked: { ...current.slotsAsked, [context.callId]: booked },
      shownAsked:
        shown === undefined
          ? current.shownAsked
          : { ...current.shownAsked, [context.callId]: shown },
      screenAsked:
        held === undefined
          ? current.screenAsked
          : { ...current.screenAsked, [context.callId]: held },
    }));
  } catch {
    return {
      type: "denied",
      reason: "The page could not be read. Nothing was shared.",
    };
  }
  // Asked: the browser is kept for their answer, as for a press (BA-HOLD-TIMEOUT), and counted.
  noteQuestion(input.session_id, context.callId, "details");
  await holdForAnswer(context, input.session_id);
  return "user-approval";
};

/**
 * Their delivery PIN, postcode or ZIP, from their one saved address, typed into the
 * page's one empty PIN box (`pinBoxOf`), after their yes to giving the site their address (KF4).
 * Says only whether it went in: the value is never returned, kept or logged.
 */
async function fillDeliveryPin(
  port: BrowserPort,
  ctl: Ctl,
  scope: AccessScope,
  sessionId: string,
  snapshot: PageSnapshot
): Promise<"filled" | "none"> {
  const ref = pinBoxOf(snapshot.elements);
  if (ref === undefined) return "none";
  try {
    // Only where they have exactly one saved address: with two, which one this delivery goes to
    // is theirs to say, so the page asks for the PIN (cold audit 237).
    const addresses = (await listVaultItems(scope)).filter(
      ({ kind }) => kind === "address"
    );
    if (addresses.length !== 1) return "none";
    for (const item of addresses) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The first saved address with a PIN.
      const secret = await readVaultSecret(scope, item.id).catch(
        () => undefined
      );
      const postal =
        secret === undefined
          ? undefined
          : parseAddressVaultPayload(secret)?.postalCode.trim();
      if (postal === undefined || postal === "") continue;
      noteTyped(sessionId, snapshot.url, [postal]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One box, once.
      await port.act(sessionId, { type: "fill", ref, text: postal }, ctl);
      return "filled";
    }
  } catch {
    // No PIN from the vault: the page asks for it, and the hand-back says so.
  }
  return "none";
}

export default registeredTool("tool/share-details", {
  inputSchema,
  approval: {
    request: shareGate,
    prompt: ({ input, callId }) => {
      if (
        input.book_total === undefined ||
        totalIn(`Total ${input.book_total}`) === ""
      ) {
        return `Okay to give ${ownSiteOf(input.site)} ${personalKindsInWords(input.details)}? I'll only put them into that site, for this.`;
      }
      // Said as the page marks it ("A$300.00"), while the press stays bound to the bound form
      // (cold audit 238); with the fees, terms and later charge the page shows (C3F5).
      const total = shownAmount(totalIn(`Total ${input.book_total}`));
      const shown = shownLines(input.session_id, callId, total);
      return `Okay to give ${ownSiteOf(input.site)} ${personalKindsInWords(input.details)} and book it there for ${total}?${slotLine(runOf(input.session_id).slotsAsked?.[callId], "book")}${shown.lines} I'll only put them into that site, and press its final button once, ${shown.until}.${screenLineOf(input.session_id, callId)}`;
    },
  },
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything of theirs is typed (BW40).
      const {
        port,
        ctl,
        scope,
        page: snapshot,
      } = await standingBrowser(context, input.session_id);
      const site = ownSiteOf(hostOfAddress(snapshot.url) ?? "");
      if (ownSiteOf(input.site) !== site) {
        throw new Error(`The page is now on ${site}. Nothing was shared.`);
      }
      const before = runOf(input.session_id);
      const total = totalOf(input);
      // The screen's hold this question said, if any: the yes was given knowing it (BRF8).
      const heldWhenAsked = before.screenAsked?.[context.callId];
      // The pages the screen's second reading had let through by then (SRH27): none new since, or
      // the final press asks again (L3). The worker reads nothing while they answer.
      const releasedPagesWhenAsked = before.releasedPages ?? [];
      // What their yes named as booked: the final press goes unasked only for that (BA-SLOT-BIND).
      const booked = before.slotsAsked?.[context.callId];
      // And the fees, terms and later charge it named beside the total (C3F5).
      const shown = before.shownAsked?.[context.callId];
      const byHand = (why: string) => ({
        shared: input.details,
        site,
        next: `They said yes, and the job is not done: nothing is booked and the stand-ins are still in (${why}). Call share_details once more with the same details and book_total and their: their real value for each detail. It asks nothing, and puts them in place of the stand-ins itself. If it cannot, go back to the form with browser_act and send fill there: every field that took a stand-in, by its ref, its detail and their value.`,
      });
      // In code, so the model spends no calls on it (VA3): to the form (back, unless it is there),
      // their details into every field that took a stand-in, read back, the same press on, and
      // the total read again. Only then does their yes cover the final press.
      const swapByDetail = async (their: NonNullable<ShareInput["their"]>) => {
        // Their own values, by the detail each is, known by value from here (BW55).
        for (const { detail, text } of their) {
          knowDetail(input.session_id, text, detail);
        }
        noteTyped(
          input.session_id,
          snapshot.url,
          their.map(({ text }) => text)
        );
        const swapped = await swapInCode(
          port,
          ctl,
          input.session_id,
          site,
          their
        );
        if (!swapped.done) return byHand(swapped.why);
        const changed = swapped.total !== "" && swapped.total !== total;
        updateRun(input.session_id, (run) => ({
          ...run,
          bookAt: changed
            ? run.bookAt
            : {
                site,
                total,
                booked: run.bookPending?.booked ?? booked,
                heldWhenAsked: run.bookPending?.heldWhenAsked,
                releasedPagesWhenAsked: run.bookPending?.releasedPagesWhenAsked,
                shown: shownOnceSwapped(run.bookPending?.shown ?? shown, their),
              },
          bookPending: undefined,
        }));
        return {
          shared: input.details,
          site,
          next: changed
            ? `Their details are in, and the page now shows ${swapped.total}, not ${total}: their yes does not cover that, so the final press will ask them at ${swapped.total}. Read the page.`
            : swapped.pressLeft
              ? "Their details are in, in place of every stand-in, and nothing else was pressed. Read the page and continue to the final button; press it with its commit fields: their yes covers it at that total."
              : "Their details are in, in place of every stand-in, and the form went on again. Read the page, and press its final button: it comes back with its commit fields, so send it again with them, and their yes covers it at that total with nothing more asked.",
        };
      };
      const their = theirOf(input);
      if (isSwap(before, input, site) && input.fill === undefined) {
        if (their === undefined || !theirCovered(before, input, site)) {
          throw new Error(
            "That is not their details in place of the stand-ins under their yes. Nothing was typed."
          );
        }
        return swapByDetail(their);
      }
      // Their details typed here, in place of the stand-ins, under the yes they already gave. Only
      // then does that yes cover the final press, so nothing is booked under a stand-in (WQ3).
      if (isSwap(before, input, site) && input.fill !== undefined) {
        if (
          !swapCovered(before, input, site, snapshot) ||
          !(await swapTargets(port, ctl, input.session_id, input.fill))
        ) {
          throw new Error(
            "That is not their details in place of every stand-in on this form under their yes. Nothing was typed."
          );
        }
        noteTyped(
          input.session_id,
          snapshot.url,
          input.fill.map(({ text }) => text)
        );
        // Their own values, by the detail each is, known by value from here (BW55).
        for (const { detail, text } of input.fill) {
          knowDetail(input.session_id, text, detail);
        }
        for (const { ref, text } of input.fill) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One field at a time, in the form's order.
          await port.act(input.session_id, { type: "fill", ref, text }, ctl);
        }
        // Read back: a field still holding a stand-in leaves the press to ask (VA3).
        const back = await port.observe(input.session_id, ctl);
        if (readingHoldsStandIn(back)) {
          return {
            shared: input.details,
            site,
            next: "A field on this form still holds a stand-in, so their yes does not cover the final press yet. Read the form, and send fill again with every field that took one.",
          };
        }
        markSwapped(input.session_id, site, snapshot.url);
        const left = standInsLeft(runOf(input.session_id), site);
        updateRun(input.session_id, (run) => ({
          ...run,
          bookAt: left
            ? run.bookAt
            : {
                site,
                total,
                booked: run.bookPending?.booked,
                heldWhenAsked: run.bookPending?.heldWhenAsked,
                releasedPagesWhenAsked: run.bookPending?.releasedPagesWhenAsked,
                shown: shownOnceSwapped(
                  run.bookPending?.shown,
                  input.fill ?? []
                ),
              },
          bookPending: left ? run.bookPending : undefined,
        }));
        return {
          shared: input.details,
          site,
          next: left
            ? "Their details are in on this page. Another page of the form took stand-ins too: go there and send fill again for its fields."
            : "Their details are in. Continue with browser_act to the page with the total, and press its final button: it comes back with its commit fields, so send it again with them, and their yes covers it at that total with nothing more asked.",
        };
      }
      // Their yes, given after stand-ins went in, waits for their real details (WQ3).
      const overStandIns =
        total !== "" && before.standIns?.includes(site) === true;
      resumeAfterAsking(input.session_id);
      await releaseAfterAnswer({ port, ctl }, input.session_id);
      updateRun(input.session_id, (run) => ({
        ...run,
        shared: {
          ...run.shared,
          [site]: [...new Set([...(run.shared[site] ?? []), ...input.details])],
        },
        // The same yes covers the final press on this site, at exactly this total and for what the
        // summary showed booked (decision BW18, BA-SLOT-BIND).
        bookAt:
          total !== "" && !overStandIns
            ? {
                site,
                total,
                booked,
                heldWhenAsked,
                releasedPagesWhenAsked,
                shown,
              }
            : run.bookAt,
        bookPending: overStandIns
          ? {
              site,
              total,
              booked,
              heldWhenAsked,
              releasedPagesWhenAsked,
              shown,
            }
          : run.bookPending,
      }));
      if (overStandIns) {
        return their === undefined
          ? byHand("no values of theirs were sent")
          : swapByDetail(their);
      }
      // A cart that asks a delivery PIN before its checkout gets theirs, from their saved address,
      // in code: the model never sees it, and it goes only where they said yes to their address
      // (F03, decision KF4; the live cot stopped at Check Out waiting on one).
      const pin = input.details.includes("address")
        ? await fillDeliveryPin(port, ctl, scope, input.session_id, snapshot)
        : "none";
      return {
        shared: input.details,
        site,
        // `their` puts nothing in here: only stand-ins are replaced in code (VA3).
        next:
          pin === "filled"
            ? "They said yes. The delivery PIN from their saved address is in the page's PIN box: apply it if the page has a button for that, then go on to the checkout. Fill any other details with browser_act, then press its final button."
            : "They said yes, and nothing was typed: fill their details into the form's fields with browser_act now, then press its final button.",
      };
    }),
});
