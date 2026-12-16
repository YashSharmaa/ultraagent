/**
 * What a browser action may do without a person's word, decided on what is really on the page and
 * never on what a model was told. A press that commits them asks, bound to the site, the button
 * and the total the page shows, and is pressed once at most. Their name, email or phone goes into
 * a site only after a yes for that site. A password, a card or a one-time code is never typed by
 * the model at all, and a logged-in step goes only where the market lets one. See decisions BW3
 * and BW6.
 */
import { createHash } from "node:crypto";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import {
  accountActionLine,
  accountActionOf,
  bindingOf,
  bindingText,
  commits,
  commitsByName,
  commitsByWhatItIs,
  choosesGuestCheckout,
  cookieChoice,
  commitsOnThisPage,
  dayOfAGrid,
  enterSends,
  feeLine,
  feesShown,
  fillCopy,
  goesOnToSeller,
  nameOnce,
  onlyAddsToCart,
  opensAnotherPage,
  plainNavigation,
  pressEnding,
  pressQuestionCause,
  railActionOf,
  repeatLine,
  repeatShown,
  sameSlot,
  slotLine,
  slotOf,
  termsLine,
  termsShown,
  totalLine,
  unnamedPressEnding,
} from "@core/browser/commit";
import type { CommitBinding, QuestionCause } from "@core/browser/commit";
import { hostOfAddress, ownSiteOf, siteOf } from "@core/browser/domains";
import { showsPlainStandIn } from "@core/browser/stand-ins";
import { personalKindOf } from "@core/browser/steps";
import type { PersonalKind } from "@core/browser/steps";
import type { ElementTarget } from "@core/ports/browser";
import { confirmationSkipOf } from "@core/browser/verify";
import type { Confirmation } from "@core/browser/verify";
import { chanceOfYes } from "@core/turn/chance";
import { reactionAnswerWindowMs } from "@core/turn/reaction";
import {
  confirmationArtifact,
  confirmationCacheKey,
  confirmationIn,
  confirmationQuestion,
  pressArtifacts,
  pressContextCacheKey,
  pressQuestion,
  pressQuestionId,
  pressThresholds,
  unfinishedIn,
} from "@core/turn/questions";
import controlPlane from "@config/control-plane";
import { picksCashOnDelivery } from "@core/commerce/last-mile";
import { browserProgressOf } from "@core/orchestration/recovery";
import { db } from "@db";
import { evidenceOfTask, readTask } from "@db/services/tasks";
import {
  actionGuardArtifact,
  actionGuardCacheKey,
  actionGuardMs,
  actionGuardQuestion,
  actionGuardQuestionId,
  actionGuardThresholds,
  conflictLine,
  conflictOf,
  goalOf,
} from "@core/browser/action-guard";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";
import { sessionScreenHolds } from "@agent/lib/messaging/screen";
import { confirmedLineFor } from "@agent/lib/decisions/thresholds";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { turnPrompts } from "@agent/lib/registry/turn";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { secondYesForPress } from "@agent/lib/circles/approvals";
import { currencyOfCountry } from "@core/browser/market-search";
import { detailKindsIn, knowDetail } from "./known-details";
import { passCoversPress } from "./offer-pass";
import { commitRefusalOn, moneyLastMileOpen } from "./sites";
import {
  heldByPerson,
  ownedBrowser,
  resumeAfterAsking,
  runOf,
  standInsLeftAnywhere,
  updateRun,
} from "./session";
import type { RunState } from "./session";

export interface CommitFields {
  readonly site: string;
  readonly button: string;
  readonly total: string;
  /** A digest of every amount on the page and every line about what is due, copied as given. */
  readonly check: string;
  /** The fees the page names, as code read them, copied as given: the question names each (RR3). */
  readonly fees?: string | undefined;
  /** How it is paid, where the run chose it: cash on delivery, named in the question (FN5). */
  readonly paidBy?: "cash_on_delivery" | undefined;
  /**
   * What is booked, as the booking's own summary shows it: the day and time, the party and the
   * item, read by code within twelve lines of the total (`slotOf`), named in the question and
   * read again at the press (BA-SLOT-BIND). Left out when the page shows none.
   */
  readonly booked?: readonly string[] | undefined;
  /**
   * The change and cancel terms the page states, or the fare-rules page this run read on the same
   * site states, as code read them (`termsShown`), copied as given: the question names them, and
   * terms that changed since are a different yes (FL-03, decision KF1).
   */
  readonly terms?: string | undefined;
  /**
   * A charge the page says comes later, in its own words ("$0.00 today, then $499.00/year"), as
   * code read it (`repeatShown`), copied as given: the question names it (C3F5, finding 99).
   */
  readonly repeat?: string | undefined;
  /**
   * The site the press sends their order and details to, where that is not the site the page is
   * on: the destination the page states (a link's address, the form's action), or, where it
   * states none, the site a press of it was stopped going to in this run (BW54). The question
   * names it, and a press that would go anywhere else is stopped. Left out otherwise.
   */
  readonly sendsTo?: string | undefined;
}

export interface ActRequest {
  readonly session_id: string;
  /** Left out when the call sends a list, which `browser_act` gates action by action. */
  readonly action?: string | undefined;
  readonly ref?: string | undefined;
  readonly key?: string | undefined;
  readonly text?: string | undefined;
  /** For check: whether it ticks the box, which for the trust floor's boxes asks (RR6). */
  readonly checked?: boolean | undefined;
  readonly commit?: CommitFields | undefined;
}

/**
 * How Playwright reads a key string: split on "+", a "+" at the start of a part being the key
 * itself. Every part but the last is held down, so each one is a key that goes to the page.
 */
function playwrightParts(key: string) {
  const parts: string[] = [];
  let building = "";
  for (const char of key) {
    if (char === "+" && building !== "") {
      parts.push(building);
      building = "";
    } else {
      building += char;
    }
  }
  parts.push(building);
  return parts;
}

/** Keys held with another, by their Playwright names. */
const modifierKeys = new Map([
  ["shift", "Shift"],
  ["control", "Control"],
  ["ctrl", "Control"],
  ["alt", "Alt"],
  ["option", "Alt"],
  ["meta", "Meta"],
  ["cmd", "Meta"],
  ["command", "Meta"],
  ["controlormeta", "ControlOrMeta"],
]);

/** The keys browser_act presses, by their Playwright names. Anything else is typed with fill. */
const namedKeys = new Map([
  ["tab", "Tab"],
  ["escape", "Escape"],
  ["esc", "Escape"],
  ["arrowup", "ArrowUp"],
  ["arrowdown", "ArrowDown"],
  ["arrowleft", "ArrowLeft"],
  ["arrowright", "ArrowRight"],
  ["up", "ArrowUp"],
  ["down", "ArrowDown"],
  ["left", "ArrowLeft"],
  ["right", "ArrowRight"],
  ["backspace", "Backspace"],
  ["delete", "Delete"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "PageUp"],
  ["pagedown", "PageDown"],
  ["page_up", "PageUp"],
  ["page_down", "PageDown"],
  ["enter", "Enter"],
  ["return", "Enter"],
  ["numpadenter", "NumpadEnter"],
  ["space", "Space"],
  ["spacebar", "Space"],
]);

/**
 * Every spelling that reaches a page as Enter or Space, in Playwright's names and its aliases ("\n"
 * and "\r" are Enter, " " is Space) and in the X keysyms a remote browser's keyboard takes
 * (Return, KP_Enter, ISO_Enter, Linefeed, space). Read whatever the case, and with the spaces
 * around a part kept, so "\n" is never trimmed away to nothing.
 */
const enterSpellings = new Set([
  "\n",
  "\r",
  "\r\n",
  "enter",
  "return",
  "numpadenter",
  "kp_enter",
  "iso_enter",
  "3270_enter",
  "linefeed",
]);
const spaceSpellings = new Set([" ", "space", "spacebar", "kp_space"]);

function partPresses(part: string) {
  const lower = part.toLowerCase();
  const bare = lower.trim();
  if (enterSpellings.has(lower) || enterSpellings.has(bare)) return "enter";
  if (lower !== "" && (spaceSpellings.has(lower) || spaceSpellings.has(bare))) {
    return "space";
  }
  // A part of only spaces and line breaks types them, and a line break is Enter.
  if (/^\s+$/u.test(part)) return /[\n\r]/u.test(part) ? "enter" : "space";
  return undefined;
}

/**
 * A key string as browser_act presses it: modifiers, then one named key, each read whatever its
 * case and given back by its Playwright name, so what the gate reads is exactly what is pressed.
 * Undefined for anything else, a raw character such as "\n" included, which is refused.
 */
export function namedKey(key: string | undefined) {
  if (key === undefined) return undefined;
  const parts = playwrightParts(key);
  const last = parts.at(-1) ?? "";
  const pressed = namedKeys.get(last.trim().toLowerCase());
  if (pressed === undefined || last.trim() !== last) return undefined;
  const held = parts
    .slice(0, -1)
    .map((part) => modifierKeys.get(part.toLowerCase()));
  if (held.some((part) => part === undefined)) return undefined;
  return [...held, pressed].join("+");
}

/**
 * A key `computer_action` may press, each part of it: a named key or a modifier, in any case, or
 * one letter or digit. Enter and Space are refused before this, in every spelling.
 */
export function pictureKey(key: string) {
  return playwrightParts(key).every(
    (part) =>
      namedKeys.has(part.toLowerCase()) ||
      modifierKeys.has(part.toLowerCase()) ||
      /^[\p{L}\p{N}]$/u.test(part)
  );
}

/** Whether a key, read every way it can reach a page, is or holds Enter. */
function isEnter(key: string | undefined) {
  if (key === undefined) return false;
  return (
    partPresses(key) === "enter" ||
    playwrightParts(key).some((part) => partPresses(part) === "enter")
  );
}

/**
 * A key that presses whatever has focus: Enter, or Space, alone or with a modifier, in any
 * spelling a browser takes for one, "\n", "\r" and " " included.
 */
export function pressesFocused(key: string | undefined) {
  if (key === undefined) return false;
  return (
    partPresses(key) !== undefined ||
    playwrightParts(key).some((part) => partPresses(part) !== undefined)
  );
}

/** The keys browser_act takes, for what it says when it refuses another. */
export const keysTaken =
  "Tab, Escape, the arrows, Backspace, Delete, Home, End, PageUp, PageDown, Enter or Space, with Shift, Control, Alt or Meta if need be";

/** A line break of any kind, which a field that takes lines turns into Enter. */
export const lineBreak = /[\n\r\v\f\u0085\u2028\u2029]/u;

/** Roles that take typing, where Space is a space. */
const typedInto = new Set(["textbox", "searchbox", "combobox"]);

/**
 * What a press really presses. A click presses the element. Enter in any control of a form, a
 * field, a checkbox, a radio, a select or a stepper, presses that form's default button, wherever
 * on the page it sits, and with none it is still Enter there, which a page can make do anything,
 * so it is named as that. Enter on a button or a link presses that. Space in a field that takes
 * text types a space, and on anything else presses it. Any other key presses nothing.
 */
export function pressedName(request: ActRequest, target: ElementTarget) {
  // A name read twice ("Add to cart Add to cart") is read once, in the gate and the question (RR5).
  const name = nameOnce(target.name);
  // A click into a field that takes text puts the caret there and submits nothing, so it is not a
  // press (RC1: a checkout's promo box was asked about as a commit). One onto a field that
  // something covers lands on what covers it, so that stays a press. Typing and keys stay gated.
  if (request.action === "click") {
    return target.field === "text" && target.covered === undefined
      ? undefined
      : name;
  }
  // Ticking "Create an account" or "Save my details" makes the form's next press one of the trust
  // floor's, so the tick is asked about by its own name (RR6). Unticking, and any other box, is
  // not.
  if (request.action === "check") {
    return request.checked !== false &&
      accountActionOf(name, target.pageText) !== undefined
      ? name
      : undefined;
  }
  // A line break filled into a field that takes lines reaches its page as Enter there, and a page
  // can make that send or pay (the high finding of FX32). One filled into a one-line field is refused.
  if (request.action === "fill") {
    return target.multiline === true && lineBreak.test(request.text ?? "")
      ? `Enter in ${target.name || "a field"}`
      : undefined;
  }
  if (request.action !== "press" || !pressesFocused(request.key)) {
    return undefined;
  }
  const field =
    target.field ?? (typedInto.has(target.role) ? "text" : undefined);
  if (isEnter(request.key)) {
    // Enter in a textarea types a line break and presses nothing in its form, so it is named as
    // Enter there and not as the form's button (FX23's low finding).
    if (target.submits !== undefined && target.multiline !== true) {
      return nameOnce(target.submits);
    }
    if (field !== undefined) return `Enter in ${target.name || "a field"}`;
    return name;
  }
  if (field === "text") return undefined;
  return name;
}

/** The binding a press is checked against, from the page as it is now. */
export function bindingNow(target: ElementTarget, name: string) {
  // Inside a frame, both the page's origin and the frame's are bound, and both must be unchanged.
  const origin =
    target.topOrigin === undefined
      ? target.origin
      : `${target.topOrigin} ${target.origin}`;
  return bindingOf({ origin, name }, target.pageText, target.documentText);
}

/**
 * What the commit fields carry of `pageFacts`, short enough to copy exactly; and, where the page
 * shows the order's lines, of those too, after a dash (BW54), so a yes for one order is no yes
 * for another at the same total. A page with no such lines has the check it had before.
 */
export function checkOf(binding: CommitBinding) {
  const facts = createHash("sha256")
    .update(binding.facts)
    .digest("hex")
    .slice(0, 16);
  if (binding.items === undefined || binding.items === "") return facts;
  return `${facts}-${createHash("sha256").update(binding.items).digest("hex").slice(0, 8)}`;
}

/**
 * Whether what they were asked, or are about to be, is the page as it is now: the site the
 * question names, the button, the total, and every amount and line about what is due.
 */
/**
 * The site a question names: the page's own, for a press inside a frame too, with the frame's
 * site after it when that is another one.
 */
export function siteShown(target: ElementTarget) {
  const own = hostOfAddress(target.origin) ?? target.origin;
  if (target.topOrigin === undefined) return own;
  const top = hostOfAddress(target.topOrigin) ?? target.topOrigin;
  return top === own ? top : `${top} (through ${own})`;
}

/** The site a press's own page is on: the document its control is in, as one-site rules read it. */
function pageSiteOf(target: ElementTarget) {
  return ownSiteOf(hostOfAddress(target.origin) ?? "");
}

/**
 * The site a press goes to as the page states it (BW54): its link's address, or its form's action
 * (the submitter's `formaction` first). Undefined where the page states none, as for a script's
 * own button.
 */
function statedSiteOf(target: ElementTarget) {
  const origin = target.destination?.origin;
  if (origin === undefined) return undefined;
  const site = ownSiteOf(hostOfAddress(origin) ?? "");
  return site === "" ? undefined : site;
}

/**
 * Where a press sends their order and details, for its question and its yes (BW54, BW58): the site
 * the page states, where that is not the site the page is on; or, where it states its own site,
 * the site a press of it was stopped going to in this run (`learned`), so the next question can
 * name it. Undefined where it stays on the page's own site, or the page states nothing (a script's
 * own button: its question never claims to know where it goes).
 */
export function sendsToOf(target: ElementTarget, learned?: string) {
  const stated = statedSiteOf(target);
  if (stated === undefined) return undefined;
  const own = pageSiteOf(target);
  // A destination the page states on another site wins; where it states its own site, a site a
  // press of it was stopped going to says where it really goes (a form whose own submission the
  // page sent elsewhere, BW58).
  const there = stated !== own ? stated : learned;
  if (there === undefined || there === "") return undefined;
  return there === own ? undefined : there;
}

/** A press as a run keeps it, by its question's site and button (BA-QUESTION-CAUSE). */
export function pressKeyOf(target: ElementTarget, name: string) {
  return `${siteShown(target)}|${nameOnce(name).replace(/\s+/gu, " ").trim().toLowerCase()}`;
}

/**
 * The site a press of this was stopped going to in this run (BW54, BW58: only a press whose page
 * stated where it goes is stopped): what its next question names, and its next yes is bound to.
 */
export function learnedGoes(
  sessionId: string,
  target: ElementTarget,
  name: string
) {
  return runOf(sessionId).pressWent?.[pressKeyOf(target, name)];
}

/**
 * What a press may go to, at the instant it is pressed (BW54, the round's D1), where the page
 * stated where it goes (a link's address, a form's action, a submitter's formaction): the site its
 * yes named (the stated one, or the one a press of it was stopped going to), and always the site it
 * is on. The adapter then stops the press's own navigation (the form it submits, the link it
 * follows) to any other site: the page changed its word after the yes. Undefined where the page
 * stated nothing (a script's own button): nothing is stopped at the instant, since the press's
 * handler has run by then under the yes they gave for this page and this total, and the question
 * never claimed to know where it goes. Where it lands is the press's journey (BW51), and nothing
 * can be done there without their word for that site.
 */
export function goesFor(target: ElementTarget, commit: CommitFields) {
  if (target.destination === undefined) return undefined;
  const own = [
    pageSiteOf(target),
    ownSiteOf(hostOfAddress(target.topOrigin ?? target.origin) ?? ""),
  ];
  // The site their yes named, else the one the page states (its own, where it says so).
  const named = commit.sendsTo ?? statedSiteOf(target);
  const sites = named === undefined ? own : [...own, named];
  return [...new Set(sites.filter((site) => site !== ""))];
}

/**
 * Which part of what they were asked a press no longer matches (BW54), so its refusal and its next
 * question say it: where the press goes, what is being bought, or anything else on the page (the
 * site, the button, the total, an amount, a fee, the terms, a later charge, how it is paid, the
 * slot). Undefined where every part is as asked.
 */
export function changedSinceAsked(
  target: ElementTarget,
  commit: CommitFields,
  now: CommitBinding,
  paidBy?: CommitFields["paidBy"],
  terms = "",
  learned?: string
): "page" | "destination" | "items" | undefined {
  const rest =
    // The change and cancel terms the question named are the ones code reads now (KF1).
    (commit.terms ?? "") === terms &&
    commit.site.trim().toLowerCase() === siteShown(target).toLowerCase() &&
    commit.button.replace(/\s+/gu, " ").trim().toLowerCase() === now.name &&
    commit.total.replace(/\s+/gu, "").toLowerCase() === now.total &&
    // The fees the question names are the page's, as code reads them now (RR3).
    (commit.fees ?? "") === feesShown(target.pageText) &&
    // And the charge it names as coming later (C3F5).
    (commit.repeat ?? "") === repeatShown(target.pageText) &&
    // How it is paid, as the run chose it, so a yes to cash on delivery is not a yes to more (FN5).
    commit.paidBy === paidBy &&
    // What is booked, as the summary shows it now: a day, time, party or item that changed after
    // the yes is a different booking, with or without an amount (BA-SLOT-BIND).
    sameSlot(commit.booked, slotOf(target.pageText, now.name));
  if (!rest) return "page";
  // Where it goes: a press that would send their order to another site than the one the question
  // named, or to one where it named none, is a different yes (BW54).
  if ((commit.sendsTo ?? "") !== (sendsToOf(target, learned) ?? "")) {
    return "destination";
  }
  const [askedFacts = "", askedOrder = ""] = commit.check
    .trim()
    .toLowerCase()
    .split("-");
  const [factsNow = "", orderNow = ""] = checkOf(now).split("-");
  // The order: a line of it added, taken out or changed (BW54), by every line of the order, the
  // check's second part. Code knows only that its lines changed, and says only that (BW61).
  if (askedOrder !== orderNow) return "items";
  // Every amount and line about what is due (`pageFacts`), the check's first part.
  if (askedFacts !== factsNow) return "page";
  // And the check whole, as it was compared before BW54: one with anything more is not this one.
  if (commit.check.trim().toLowerCase() !== checkOf(now)) return "page";
  return undefined;
}

/**
 * The change and cancel terms a press's question names (FL-03, decision KF1): the page's own, or
 * else the last ones this run read on the same site, as a fare-rules page or panel showed them
 * before the final page.
 */
export function termsFor(sessionId: string, target: ElementTarget) {
  const own = termsShown(target.pageText);
  if (own !== "") return own;
  const site = siteOf(hostOfAddress(target.topOrigin ?? target.origin) ?? "");
  return runOf(sessionId).termsSeen?.[site] ?? "";
}

/** Keeps the change and cancel terms a page this run reached states, by its site (KF1). */
export function noteTerms(sessionId: string, target: ElementTarget) {
  const terms = termsShown(target.pageText);
  if (terms === "") return;
  const site = siteOf(hostOfAddress(target.topOrigin ?? target.origin) ?? "");
  if (runOf(sessionId).termsSeen?.[site] === terms) return;
  updateRun(sessionId, (run) => ({
    ...run,
    termsSeen: { ...run.termsSeen, [site]: terms },
  }));
}

/** How a press on this site is paid, as this run chose it, for its question and its binding. */
export function paidByOn(sessionId: string, target: ElementTarget) {
  const site = siteOf(hostOfAddress(target.topOrigin ?? target.origin) ?? "");
  return runOf(sessionId).cashOnDelivery?.includes(site) === true
    ? ("cash_on_delivery" as const)
    : undefined;
}

export function bindingHash(binding: CommitBinding) {
  return createHash("sha256").update(bindingText(binding)).digest("hex");
}

/**
 * The press a yes is for, kept once per task (BW3): its binding's hash, as before. Where a press of
 * it was stopped at the instant it went because the page sent it to a site its yes did not name
 * (BW54, BW56), its navigation never left, so the press their next yes is for (naming where it
 * goes now) is one of its own, once too: the hash then names that site.
 */
export function pressHashFor(
  sessionId: string,
  target: ElementTarget,
  name: string,
  binding: CommitBinding,
  sendsTo: string | undefined
) {
  if (runOf(sessionId).pressWent?.[pressKeyOf(target, name)] === undefined) {
    return bindingHash(binding);
  }
  return createHash("sha256")
    .update(`${bindingText(binding)}\u0000after a stop\u0000${sendsTo ?? ""}`)
    .digest("hex");
}

/** The commit fields a press is asked with, every one read off the page by code. */
export function commitFieldsOf(
  binding: CommitBinding,
  target: ElementTarget,
  name: string,
  paidBy?: CommitFields["paidBy"],
  terms = "",
  /** The site a press of it was stopped going to this run, where the page states none (BW54). */
  learned?: string
): CommitFields {
  const base: CommitFields = {
    site: siteShown(target),
    button: name,
    total: binding.total,
    check: checkOf(binding),
  };
  const fields: CommitFields =
    paidBy === undefined ? base : { ...base, paidBy };
  const fees = feesShown(target.pageText);
  const booked = slotOf(target.pageText, name);
  const withFees = fees === "" ? fields : { ...fields, fees };
  const withTerms = terms === "" ? withFees : { ...withFees, terms };
  const repeat = repeatShown(target.pageText);
  const withRepeat = repeat === "" ? withTerms : { ...withTerms, repeat };
  const withBooked =
    booked.length === 0 ? withRepeat : { ...withRepeat, booked };
  // Where it goes (BW54), only where it is another site than the page's.
  const sendsTo = sendsToOf(target, learned);
  return sendsTo === undefined ? withBooked : { ...withBooked, sendsTo };
}

/** Why a commit was sent back, with exactly what the call has to say for them to be asked. */
function askWith(fields: CommitFields) {
  return `This press commits them. To ask them, call browser_act again with the same action and commit: ${JSON.stringify(fields)}, copied exactly. Nothing was pressed.`;
}

export function personalKindFor(target: ElementTarget, text: string) {
  return target.secret === true
    ? undefined
    : personalKindOf(target.fieldKind, text);
}

/** A field that only searches: words of theirs inside a search are not read as a detail (BW55). */
function searchesOnly(target: ElementTarget) {
  return target.role === "searchbox" || target.fieldKind === "search";
}

/**
 * Every kind of their details a fill is gated as (BW6, BW42, BW55): what its field's words and its
 * value's shape say (`personalKindFor`), and what the run knows the value to be, whatever the field
 * calls it: one of their details whole, or one of them as words of its own inside a longer note
 * ("call Asha on arrival"), which is gated as that detail too (the closed side), except in a field
 * that only searches. A value read as their name, email, phone or address by its field or shape is
 * known from then on, so the same value in a box labelled anything else is still that detail.
 */
function detailKindsFor(
  sessionId: string,
  target: ElementTarget,
  text: string
): readonly PersonalKind[] {
  if (target.secret === true) return [];
  const read = personalKindFor(target, text);
  // A day is read by its field (BW42, BW47) and never kept: the same day in a date's own field is
  // no detail of theirs.
  if (read !== undefined && read !== "birthday") {
    knowDetail(sessionId, text, read);
  }
  const known = detailKindsIn(sessionId, text);
  return [
    ...new Set([
      ...(read === undefined ? [] : [read]),
      ...known.whole,
      ...(searchesOnly(target) ? [] : known.inside),
    ]),
  ];
}

/** The first kind of their details a fill would carry to a site it was not shared for, or none. */
export function detailNotShared(
  sessionId: string,
  target: ElementTarget,
  text: string
) {
  return detailKindsFor(sessionId, target, text).find(
    (kind) => !mayShare(sessionId, target, kind)
  );
}

export function mayShare(
  sessionId: string,
  target: ElementTarget,
  kind: PersonalKind
) {
  // The site as every one-site rule reads it (BW41): a yes given for one tenant of a shared hosting
  // name is not one for the next.
  const site = ownSiteOf(hostOfAddress(target.origin) ?? "");
  return runOf(sessionId).shared[site]?.includes(kind) === true;
}

/** The most a quick question about one press waits, and no answer asks them. */
const pressQuestionMs = 1500;
/** How much of the page the question reads. */
const pressPageChars = 2000;

/**
 * Whether a press commits them, beyond the lists. The lists are the floor. On a page about money,
 * consent or an account, anything that is not plain navigation asks, a link and a label with no
 * words included, because a store can call its button anything. Elsewhere plain navigation and a
 * bare symbol move around, and for anything else, a link's label included, the decision model is
 * asked, and a yes, a likely yes or no answer asks them. `computer_action` asks this too.
 */
export async function pressCommits(
  context: Parameters<typeof ownedBrowser>[0],
  stack: Awaited<ReturnType<typeof ownedBrowser>>["stack"],
  target: ElementTarget,
  name: string
) {
  // Going on from a list of sellers to one seller's own site commits nothing: its pages, where a
  // press that books or pays is asked about, come next (F03, decision KF5).
  if (goesOnToSeller({ ...target, name })) return false;
  if (pressCommitsByCode(target, name)) return true;
  // Choosing a guest checkout makes no account and pays for nothing, so no model is asked: the
  // live audit's "Continue as Guest" on a store's checkout was asked as a commit (FS11).
  if (choosesGuestCheckout(name)) return false;
  // A cookie or consent box's own choice is the worker's to settle, and no model is asked (W19).
  if (cookieChoice({ ...target, name })) return false;
  // A link is asked about as a button is: a store's "Get it now" can be a link that orders. A
  // label that is only a symbol or a picture goes to the model too: an arrow forward or a picture
  // of a cart can order as surely as words can (a low finding of FX32). A commit word in a label
  // code left open goes to the model too, whatever navigation words are beside it (BR11). A day
  // the page's own date grid writes on the cell is navigation, and no model is asked (C3).
  if (
    (plainNavigation(name, target.role) ||
      dayOfAGrid({ name, dayOf: target.dayOf })) &&
    !commits({ role: target.role, name }) &&
    accountActionOf(name, target.pageText) === undefined
  ) {
    return false;
  }
  // A link with words that only opens another page, a product or a listing, is reading, and no
  // model is asked: what orders, pays, books or fills a cart never reads as one (BR4, BR11).
  if (
    opensAnotherPage({
      role: target.role,
      name,
      path: target.path,
      search: target.search,
      nearText: target.nearText,
      goesTo: target.goesTo,
    })
  ) {
    return false;
  }
  const identity = taskWorkerIdentity(context.session.auth);
  try {
    // With the box round the button and where it goes (BA-QUESTION-CAUSE): on the labelled set it
    // misses 0 of 200 commits on Jev and 2 on Decisions where the label and page alone missed 38
    // and 130, and asks none of the 100 others either way (decisions PJ10, B4Y7).
    // The question's words are the registry's view for the market: one this process cannot read
    // fails as the call does, and asks them (decision PRG80).
    const prompts = await turnPrompts({
      taskId: identity?.taskId,
      market: identity?.market ?? "",
    });
    const question = pressQuestion(
      prompts,
      name,
      target.pageText.slice(0, pressPageChars),
      { near: target.nearText, goesTo: target.goesTo }
    );
    const result = await stack.llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(pressContextCacheKey, [
          pressArtifacts.inContext,
        ]),
        alreadyPaidFor: true,
      },
      {
        market: identity?.market ?? "",
        signal: AbortSignal.any([
          context.abortSignal ?? new AbortController().signal,
          AbortSignal.timeout(pressQuestionMs),
        ]),
        correlationHash: identity?.subjectHash,
        trace: identity
          ? { traceId: identity.traceId, artifactSet: prompts.set }
          : undefined,
      }
    );
    const chance = chanceOfYes(
      result.answers.find(({ id }) => id === pressQuestionId)
    );
    // No answer, a refusal, or a value with no chance asks them (decision QQ1): read as certain, a
    // bare `false` pressed, where WJ9's lowest real commit read 0.45 and so came back `false`.
    if (chance === undefined) return true;
    return chance >= pressThresholds.asksFrom;
  } catch (cause) {
    logFailure("press question", cause);
    return true;
  }
}

/** The most the question about a bound press's page waits: late is unclear, never confirmed. */
const confirmationMs = 3000;

/**
 * What the question read off a bound press's page: its answer (`said`), and whether it positively
 * read the page as not yet finished (`unfinished`, decision QY1), which only an answer given can.
 */
export interface ConfirmationRead {
  readonly said: Confirmation;
  readonly unfinished: boolean;
}
const notRead: ConfirmationRead = { said: "unclear", unfinished: false };
/** No question asked: the press stays unconfirmed and leaves no receipt (VC1, SCV6). */
export const notConfirmed = notRead;

/**
 * What the decision layer reads off the page a bound press left: whether it confirms the booking
 * or payment succeeded (decision VC1). Jev answers, with Decisions as the failover, through the
 * judge family's chain. Only a clear "succeeded" counts; a refusal, a failed call or a late one
 * is `unclear`, so the press stays unconfirmed and leaves no receipt. The page and what the press
 * brought are the reading's lines, and the question always sees all of both: a page not read
 * whole, or longer than the question reads, is unclear without asking, because a failure line
 * past a cut would never be read (decisions VC3 and BB1).
 */
export async function confirmationOf(
  context: Parameters<typeof ownedBrowser>[0],
  stack: Awaited<ReturnType<typeof ownedBrowser>>["stack"],
  input: {
    readonly button: string;
    readonly page: string;
    readonly added: string;
    /** The readings before and after it both held every line the page showed. */
    readonly whole: boolean;
  }
): Promise<ConfirmationRead> {
  if (confirmationSkipOf(input) !== undefined) return notRead;
  const identity = taskWorkerIdentity(context.session.auth);
  try {
    // A registry this process cannot read fails as the call does: unclear, never confirmed.
    const prompts = await turnPrompts({
      taskId: identity?.taskId,
      market: identity?.market ?? "",
    });
    const question = confirmationQuestion(prompts, {
      button: input.button,
      page: input.page,
      added: input.added,
    });
    const result = await stack.llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(confirmationCacheKey, [
          confirmationArtifact,
        ]),
        alreadyPaidFor: true,
      },
      {
        market: identity?.market ?? "",
        signal: AbortSignal.any([
          context.abortSignal ?? new AbortController().signal,
          AbortSignal.timeout(confirmationMs),
        ]),
        correlationHash: identity?.subjectHash,
        trace: identity
          ? { traceId: identity.traceId, artifactSet: prompts.set }
          : undefined,
      }
    );
    return {
      said: confirmationIn(
        result.answers,
        confirmedLineFor(identity?.market ?? "")
      ),
      unfinished: unfinishedIn(result.answers),
    };
  } catch (cause) {
    logFailure("confirmation question", cause);
    return notRead;
  }
}

/**
 * What code alone says: the lists, a press on a page about money, consent or an account, Enter in
 * a box that sends, and a press that raised a confirm which commits them.
 */
export function pressCommitsByCode(target: ElementTarget, name: string) {
  if (
    commitsOnThisPage({
      role: target.role,
      name,
      dayOf: target.dayOf,
      pageText: target.pageText,
      path: target.path,
      search: target.search,
      nearText: target.nearText,
      goesTo: target.goesTo,
      boxText: target.boxText,
      boxHolds: target.boxHolds,
      boxTool: target.boxTool,
    })
  ) {
    return true;
  }
  return name.startsWith("Enter in ") && enterSends(target);
}

/** The binding for a press that raised a confirm: the page, with the confirm's words last. */
export function withConfirm(
  target: ElementTarget,
  confirm: string | undefined
) {
  return confirm === undefined
    ? target
    : {
        ...target,
        pageText: `${target.pageText}\n${confirm}`,
        documentText:
          target.documentText === undefined
            ? undefined
            : `${target.documentText}\n${confirm}`,
      };
}

/** Every number on the page, its separators taken out, as the adapter reads a confirm's. */
export function numbersOn(target: ElementTarget) {
  return [
    ...new Set(
      (
        `${target.pageText}\n${target.documentText ?? ""}`.match(
          /\d[\d.,'’ ]*\d|\d/gu
        ) ?? []
      ).map((number) => number.replace(/[^\d]/gu, ""))
    ),
  ];
}

/**
 * The approval for `browser_act`. A press that commits, and nothing else, waits for a person.
 * One that cannot be read waits too, because what nobody can see is not known to be harmless.
 */
/**
 * Why a press that commits them by what it is (its label, what is beside it, where it goes) is not
 * made on this page: it is on a real site, which goes no further than the step before payment. A
 * press only the page around it makes a commit is asked about, as anywhere (decision RV1).
 */
export async function realSiteRefusalFor(
  target: ElementTarget,
  name: string,
  /** The worker's market: where N4 is open, the press is asked about instead (RR3). */
  market?: string
) {
  if (
    !commitsByName({
      role: target.role,
      name,
      dayOf: target.dayOf,
      path: target.path,
      search: target.search,
      nearText: target.nearText,
      goesTo: target.goesTo,
    }) &&
    accountActionOf(name, target.pageText) === undefined
  ) {
    return undefined;
  }
  return (
    (await commitRefusalOn(target.topOrigin ?? target.origin, market)) ??
    (await commitRefusalOn(target.origin, market))
  );
}

/** The worker's market, for N4's question (RR3). */
export function marketOf(
  context: Pick<Parameters<typeof ownedBrowser>[0], "session">
) {
  return taskWorkerIdentity(context.session.auth)?.market;
}

/**
 * A press nobody can read is asked about on a test site, and on a real site not made at all: it
 * could be the one that pays, and real sites go no further than the step before it (RV1).
 */
async function unreadableOnReal(sessionId: string) {
  const site = runOf(sessionId).site;
  const refused =
    site === undefined ? undefined : await commitRefusalOn(`https://${site}/`);
  return refused === undefined
    ? ("user-approval" as const)
    : {
        type: "denied" as const,
        reason:
          "On a real site nothing is pressed that cannot be read. Read the page again and act on an element with words, or report where it stopped. Nothing was pressed.",
      };
}

export const actGate: ApprovalPolicy<ActRequest> = async (context) => {
  const asSent = context.toolInput;
  if (!asSent) return "user-approval";
  const request = { ...asSent, ref: cleanRef(asSent.ref) };
  // Ticking one of the trust floor's boxes is gated as a press is (RR6).
  const ticking = request.action === "check" && request.checked !== false;
  if (request.action === "press" && namedKey(request.key) === undefined) {
    // A raw character, "\n" or "\r" among them, can be Enter to the browser, and no list of
    // spellings is sure to know every one. Only named keys are pressed, and text goes in by fill.
    return {
      type: "denied",
      reason: `Only named keys are pressed here: ${keysTaken}. Type text with fill. Nothing was pressed.`,
    };
  }
  const fillsLines =
    request.action === "fill" && lineBreak.test(request.text ?? "");
  const pressing =
    request.action === "click" ||
    (request.action === "press" && pressesFocused(request.key)) ||
    fillsLines ||
    ticking;
  if (request.action !== "fill" && !pressing) {
    return request.commit ? "user-approval" : "not-applicable";
  }
  if (!request.ref) {
    // Enter or Space with no element named presses whatever has focus, which nobody can read.
    return pressing
      ? {
          type: "denied",
          reason:
            "Enter and Space press whatever has focus, which nothing here can read. Send the ref of the field or button the key is for, and it goes there and nowhere else. Nothing was pressed.",
        }
      : "not-applicable";
  }
  let target: ElementTarget | null;
  let stack: Awaited<ReturnType<typeof ownedBrowser>>["stack"];
  try {
    const owned = await ownedBrowser(context, request.session_id);
    ({ stack } = owned);
    target = await owned.port.target(
      request.session_id,
      { ref: request.ref },
      owned.ctl
    );
    // The change and cancel terms of any page this run acts on, a fare-rules panel's included, so
    // the booking's question can name them when its own page does not (FL-03, decision KF1).
    if (target) noteTerms(request.session_id, target);
  } catch (cause) {
    // While they hold the browser nothing is pressed whatever they say, so nothing is asked.
    if (heldByPerson(cause)) {
      return {
        type: "denied",
        reason: `${cause.message} Nothing was pressed.`,
      };
    }
    return pressing
      ? await unreadableOnReal(request.session_id)
      : "not-applicable";
  }
  if (!target) {
    // After their own press that commits, a press nobody can read is not made either.
    if (pressing && runOf(request.session_id).personCommitted === true) {
      return {
        type: "denied",
        reason:
          "They may have done this already. Read the page and tell them what it shows. Nothing was pressed.",
      };
    }
    return pressing
      ? await unreadableOnReal(request.session_id)
      : "not-applicable";
  }

  if (fillsLines && target.multiline !== true) {
    return {
      type: "denied",
      reason:
        "A line break is not typed into a one-line field, because Enter there can submit its form. Fill the text without it. Nothing was typed.",
    };
  }
  if (request.action === "fill") {
    if (target.secret === true) {
      return {
        type: "denied",
        reason:
          "That field takes a password, a card or a one-time code, and those are never typed here. Use fill_from_vault for a saved login, and hand a code or a card over to them.",
      };
    }
    // By its field, its shape, and what the run knows the value to be (BW55).
    const kind = detailNotShared(
      request.session_id,
      target,
      request.text ?? ""
    );
    if (kind) {
      return {
        type: "denied",
        reason: `Their ${kind} goes into ${hostOfAddress(target.origin) ?? "this site"} only after they say yes. Call share_details for this site with every detail the form needs, then fill it.`,
      };
    }
    if (!fillsLines) return "not-applicable";
  }

  const name = pressedName(request, target);
  // Choosing cash on delivery is how they pay, not a payment: it is chosen only where the money
  // last mile is open (N5, decision FN5), and then the order's own question names it.
  if (
    name !== undefined &&
    (request.action === "click" || request.action === "check") &&
    picksCashOnDelivery(name)
  ) {
    if (!(await moneyLastMileOpen(marketOf(context)))) {
      return { type: "denied", reason: controlPlane.copy.commerce.codNotOpen };
    }
    const site = siteOf(hostOfAddress(target.topOrigin ?? target.origin) ?? "");
    updateRun(request.session_id, (run) => ({
      ...run,
      cashOnDelivery: [...new Set([...(run.cashOnDelivery ?? []), site])],
    }));
    return "not-applicable";
  }
  // A press that raised a confirm which commits them is one, bound to the confirm's words too.
  const confirm = runOf(request.session_id).confirms[request.ref];
  if (
    name === undefined ||
    (confirm === undefined &&
      !(await pressCommits(context, stack, target, name)))
  ) {
    return request.commit ? "user-approval" : "not-applicable";
  }
  // They pressed something that commits themselves while they held it (plan 3.10, wave 3b C):
  // no press that commits follows in this run, asked about or not.
  if (runOf(request.session_id).personCommitted === true) {
    return {
      type: "denied",
      reason:
        "They may have done this already. Read the page and tell them what it shows. Nothing was pressed.",
    };
  }
  // Their yes to our own "take number N to the step before payment" is a yes to the cart and the
  // checkout's steps on that pick's site, bound to its price: those go with no question (RR4).
  if (
    confirm === undefined &&
    !request.commit &&
    (await passCoversPress(context, request.session_id, target, name, stack)) &&
    // The action guard (KF3): a summary that books another party, day or time than they asked
    // goes to their question, whatever the pass covered.
    (await goalConflictFor(context, target, name)) === undefined
  ) {
    return "not-applicable";
  }
  // On a real site nothing that commits them is pressed, so nothing is asked either: the browser
  // goes to the last step before payment and hands the page over (decision RV1). Where N4 is
  // open, the founders are asked instead, bound to the site, the action, the total and any fee.
  const onReal = await realSiteRefusalFor(target, name, marketOf(context));
  if (onReal) return { type: "denied", reason: onReal };
  // Nothing is ever booked under a stand-in (WQ3, audit of wave 3c VA3): not while the page shows
  // one no page shows by chance, and not while a field that took one, on any site in the run, has
  // not had their own detail typed in and read back. A checkout on another site, a payment frame
  // or a redirect is no way round it (VB3). Asking would not help: a yes would book a stand-in.
  if (
    showsPlainStandIn(`${target.pageText}\n${target.documentText ?? ""}`) ||
    standInsLeftAnywhere()
  ) {
    return {
      type: "denied",
      reason:
        "Stand-ins are still in this booking. Their own details go in place of every one first, through share_details, and nothing is booked under a stand-in. Nothing was pressed.",
    };
  }
  const bound = withConfirm(target, confirm);
  const now = bindingNow(bound, name);
  const paidBy = paidByOn(request.session_id, bound);
  const terms = termsFor(request.session_id, bound);
  const learned = learnedGoes(request.session_id, bound, name);
  const fields = commitFieldsOf(now, bound, name, paidBy, terms, learned);
  // The action guard's code check (KF3): what the page books against what they asked.
  const conflict = await goalConflictFor(context, bound, name);
  if (!request.commit) {
    // A press that commits is in reach, so from here this run has the booking budget (RC2).
    updateRun(request.session_id, (run) =>
      run.loop.booking ? run : { ...run, loop: { ...run.loop, booking: true } }
    );
    return {
      type: "denied",
      reason:
        conflict === undefined
          ? askWith(fields)
          : `The page's booking is not what they asked:${conflictLine(conflict)} Set it back to what they asked on the page if it can be, and read it again. If it can't, ${askWith(fields).slice("This press commits them. ".length)} They are told the difference when asked.`,
    };
  }
  const changed = changedSinceAsked(
    bound,
    request.commit,
    now,
    paidBy,
    terms,
    learned
  );
  if (changed !== undefined) {
    // Asked before, and what it is for or where it goes changed since: its next question says so.
    noteRebound(request.session_id, bound, name, changed);
    return {
      type: "denied",
      reason: `The page does not show that. ${askWith(fields)}`,
    };
  }
  // Over a cap they agreed with someone in their circle, a press that commits them waits for that
  // person's tap too, bound to this site and this total, whatever else they said yes to (9A, CR10).
  const owner = taskWorkerIdentity(context.session.auth);
  const principal = context.session.auth.current?.principalId;
  if (owner && principal?.startsWith("better-auth:") === true) {
    const waits = await secondYesForPress({
      taskId: owner.taskId,
      userId: principal.slice("better-auth:".length),
      market: owner.market,
      subjectHash: owner.subjectHash,
      site: fields.site,
      button: fields.button,
      total: fields.total,
      // A trial's "$0.00 today, then $499.00/year" is held by the cap on what comes later (C3F5).
      repeat: fields.repeat,
      currency: currencyOfCountry(owner.market) ?? "",
    }).catch((cause: unknown) => {
      // A check that could not run holds the press: it fails closed, never open (XJ2).
      logFailure("second yes", cause);
      return "Whether someone in their circle has to agree to this could not be checked just now. Nothing was pressed: stop here and hand back.";
    });
    if (waits !== undefined) return { type: "denied", reason: waits };
  }
  // Whether it commits them by what it is (its name, what is beside it, where it goes), an account
  // action, or a confirm it raised: only such a question says "That commits you", or that no total
  // can be read (C3). One asked on the decision model's reading or the page round it says it may,
  // an amount alone among them, which a real site refused above where N4 is closed (RV1).
  const byName = commitsByWhatItIs({
    role: target.role,
    name,
    dayOf: target.dayOf,
    path: target.path,
    search: target.search,
    nearText: target.nearText,
    goesTo: target.goesTo,
  });
  const named =
    byName ||
    confirm !== undefined ||
    accountActionOf(name, bound.pageText) !== undefined;
  // The content screen found an attack, or could not read, in this session (GU2, WGD5): no
  // standing yes covers a press that commits them. It is asked, saying why.
  const screened = await sessionScreenHolds(context.session.auth);
  // A yes asked for under the same hold, or under an attack already found, with that hold's line
  // in its question, was given knowing it: it is no earlier yes, and the checks below bind it to
  // this site, total and slot as any (BRF8). A hold that is new since, or worse, still asks.
  const heldWhenAsked = runOf(request.session_id).bookAt?.heldWhenAsked;
  // A page the screen's second reading let words of through since they were asked, other than one
  // they were asked on, makes their yes an earlier one (SRH27, L3): the press asks.
  const askedOver = runOf(request.session_id).bookAt?.releasedPagesWhenAsked;
  const releasedSince = (runOf(request.session_id).releasedPages ?? []).some(
    (page) => !(askedOver ?? []).includes(page)
  );
  const knownWhenAsked =
    heldWhenAsked !== undefined &&
    !releasedSince &&
    (heldWhenAsked === "attack_found" || heldWhenAsked === screened.reason);
  // Said on every such press, with no earlier yes too, so a yes is never given without knowing
  // the screen held the job, and kept for the hand-back (CO-4, QZ3).
  if (screened.askBeforeCommit && !knownWhenAsked) {
    // Kept on the job, so a job that ends here says this press was held, and why (CO-4).
    await keepHeldPress(context, {
      site: fields.site,
      button: fields.button,
      reason: screened.reason ?? "not_screened",
    });
    updateRun(request.session_id, (run) => ({
      ...run,
      pendingQuestion: {
        callId: context.callId,
        cause: "screen_hold",
        press: `${fields.site}|${fields.button}`,
        named,
      },
      goalNotes: {
        ...run.goalNotes,
        [context.callId]: `${reboundLine(run, bound, name)}${screenHoldLine(screened.reason, hadEarlierYes(run))}`,
      },
    }));
    takeRebound(request.session_id, bound, name);
    return "user-approval";
  }
  // They already said yes to this press when they said yes to sharing their details: the same
  // site, exactly the total that question named, and the fees, terms and later charge it named
  // (C3F5). Anything else asks (decision BW18).
  const booked = runOf(request.session_id).bookAt;
  if (
    booked !== undefined &&
    // Never an account, a password or a setting, whatever else a yes covered (RR6).
    accountActionOf(name, bound.pageText) === undefined &&
    now.total !== "" &&
    booked.total === now.total &&
    booked.site ===
      siteOf(hostOfAddress(bound.topOrigin ?? bound.origin) ?? "") &&
    // And what is booked as their yes named it: a slot that changed since asks (BA-SLOT-BIND).
    sameSlot(booked.booked, slotOf(bound.pageText, name)) &&
    // And the fees, terms and later charge their yes named: any that changed since asks (C3F5).
    (booked.shown?.fees ?? "") === (fields.fees ?? "") &&
    (booked.shown?.terms ?? "") === (fields.terms ?? "") &&
    (booked.shown?.repeat ?? "") === (fields.repeat ?? "") &&
    // And the order their yes was asked over, by every line of it as the page draws them, read
    // the same way here and there (BW54, BW61), on the site it named: another order, or a press
    // that sends it on to another site, asks.
    (booked.shown?.order ?? "") === (now.items ?? "") &&
    fields.sendsTo === undefined &&
    !runOf(request.session_id).pressed.includes(
      pressHashFor(request.session_id, bound, name, now, fields.sendsTo)
    ) &&
    // The action guard (KF3): nothing that books another party, day or time than they asked goes
    // unasked, and the decision model, outside the browsing model, has to read the press as doing
    // what they asked and nothing more. Anything less asks them.
    conflict === undefined &&
    (await pressMatchesAsk(context, stack, bound, fields))
  ) {
    return "not-applicable";
  }
  // Why it would be asked (BA-QUESTION-CAUSE), said as one code, and counted by `listGate` once
  // its call is asked whole: a list that holds this press is refused, and asks nothing.
  const press = `${fields.site}|${fields.button}`;
  const cause = pressQuestionCause({
    confirm: confirm !== undefined,
    askedBefore:
      runOf(request.session_id).askedPresses?.includes(press) === true,
    byCode: pressCommitsByCode(target, name),
    byName,
  });
  updateRun(request.session_id, (run) => {
    // The question says what changed since an earlier yes of theirs (BW54), and names a booking
    // that differs from what they asked (KF3).
    const said = `${reboundLine(run, bound, name)}${conflict === undefined ? "" : conflictLine(conflict)}`;
    return {
      ...run,
      pendingQuestion: { callId: context.callId, cause, press, named },
      goalNotes:
        said === ""
          ? run.goalNotes
          : { ...run.goalNotes, [context.callId]: said },
    };
  });
  takeRebound(request.session_id, bound, name);
  return "user-approval";
};

/**
 * A press their yes was given for whose page changed what it is for or where it goes (BW54), kept
 * so its next question says so. `yesGiven` where the press was made on a yes (the re-read just
 * before it); otherwise only a press already asked about or covered by their yes at the details
 * step: a first question has no earlier yes to speak of.
 */
export function noteRebound(
  sessionId: string,
  target: ElementTarget,
  name: string,
  changed: ReturnType<typeof changedSinceAsked>,
  yesGiven = false
) {
  if (changed !== "items" && changed !== "destination") return;
  const key = pressKeyOf(target, name);
  updateRun(sessionId, (run) =>
    yesGiven ||
    run.bookAt !== undefined ||
    run.askedPresses?.includes(`${siteShown(target)}|${name}`) === true
      ? { ...run, rebound: { ...run.rebound, [key]: changed } }
      : run
  );
}

/** What a press's next question says of what changed since their earlier yes (BW54), or nothing. */
function reboundLine(run: RunState, target: ElementTarget, name: string) {
  const changed = run.rebound?.[pressKeyOf(target, name)];
  const { commerce } = controlPlane.copy;
  if (changed === "items") return commerce.pressOrderChanged;
  if (changed === "destination") return commerce.pressSendsChanged;
  return "";
}

/** Said once: the question that says it is the one asked now. */
function takeRebound(sessionId: string, target: ElementTarget, name: string) {
  const key = pressKeyOf(target, name);
  if (runOf(sessionId).rebound?.[key] === undefined) return;
  updateRun(sessionId, (run) => {
    const { [key]: _said, ...rest } = run.rebound ?? {};
    return { ...run, rebound: rest };
  });
}

/** What they asked, from the job's own record: read for the guard, kept nowhere (KF3). */
async function askedWords(context: Parameters<typeof ownedBrowser>[0]) {
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return undefined;
  try {
    const task = await readTask(db, identity.taskId);
    return task?.request;
  } catch (cause) {
    logFailure("action guard task", cause);
    return undefined;
  }
}

/**
 * The action guard's code check (KF3): the page's booking summary (`slotOf`) against the party,
 * time and weekday their own words named. Undefined where nothing contradicts them, or where
 * their words or the summary name none.
 */
export async function goalConflictFor(
  context: Parameters<typeof ownedBrowser>[0],
  target: ElementTarget,
  name: string
) {
  const booked = slotOf(target.pageText, name);
  if (booked.length === 0) return undefined;
  const asked = await askedWords(context);
  return asked === undefined ? undefined : conflictOf(goalOf(asked), booked);
}

/**
 * The action guard's typed question (KF3), for a press that would go with no question of its
 * own: whether it does what they asked and nothing more. Only a clear yes is true; no words to
 * hold it to, a refusal, a failed call or a late one is false, so they are asked.
 */
export async function pressMatchesAsk(
  context: Parameters<typeof ownedBrowser>[0],
  stack: Awaited<ReturnType<typeof ownedBrowser>>["stack"],
  target: ElementTarget,
  fields: CommitFields
) {
  const asked = await askedWords(context);
  if (asked === undefined || asked.trim() === "") return false;
  const identity = taskWorkerIdentity(context.session.auth);
  try {
    // A registry this process cannot read fails as the call does: they are asked.
    const prompts = await turnPrompts({
      taskId: identity?.taskId,
      market: identity?.market ?? "",
    });
    const question = actionGuardQuestion(prompts, {
      asked,
      button: fields.button,
      site: fields.site,
      total: fields.total,
      booked: fields.booked ?? [],
      page: target.pageText,
    });
    const result = await stack.llm.decide(
      {
        route: "judge",
        family: "judge",
        input: [],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(actionGuardCacheKey, [
          actionGuardArtifact,
        ]),
        alreadyPaidFor: true,
      },
      {
        market: identity?.market ?? "",
        signal: AbortSignal.any([
          context.abortSignal ?? new AbortController().signal,
          AbortSignal.timeout(actionGuardMs),
        ]),
        correlationHash: identity?.subjectHash,
        trace: identity
          ? { traceId: identity.traceId, artifactSet: prompts.set }
          : undefined,
      }
    );
    const chance = chanceOfYes(
      result.answers.find(({ id }) => id === actionGuardQuestionId)
    );
    return chance !== undefined && chance >= actionGuardThresholds.goesFrom;
  } catch (cause) {
    logFailure("action guard question", cause);
    return false;
  }
}

/**
 * A question this run asked, by its call, and why (BA-QUESTION-CAUSE). The check eve runs again
 * after their answer is the same call, so a question is counted once whatever is asked twice.
 */
export function noteQuestion(
  sessionId: string,
  callId: string,
  cause: QuestionCause,
  press?: string,
  /** Whether the press commits them by what it is (C3): `false` asks it as one that may. */
  named?: boolean
) {
  updateRun(sessionId, (run) =>
    run.questions?.[callId] === undefined
      ? {
          ...run,
          questions: { ...run.questions, [callId]: cause },
          askedPresses:
            press === undefined
              ? run.askedPresses
              : [...new Set([...(run.askedPresses ?? []), press])],
          unnamedAsks:
            named === false
              ? [...(run.unnamedAsks ?? []), callId]
              : run.unnamedAsks,
        }
      : run
  );
}

/** The questions a run asked, by cause, for its end count and the bench (BA-QUESTION-CAUSE). */
export function questionsOf(sessionId: string) {
  const counts = new Map<QuestionCause, number>();
  for (const cause of Object.values(runOf(sessionId).questions ?? {})) {
    counts.set(cause, (counts.get(cause) ?? 0) + 1);
  }
  return counts;
}

/**
 * Keep the browser for as long as a question about it can be answered: the hour a tapped answer
 * counts (`reactionAnswerWindowMs`), past the adapter's idle reaper and never past its age
 * (BA-HOLD-TIMEOUT, decision BB4). The job waits a day for a yes, and a browser idle for 10 minutes
 * was gone when about three answers in ten came. Where the adapter holds nothing (a vendor's, with
 * an idle time of its own) or the market's gate refuses a hold, the question still goes, and the
 * browser keeps its own idle time: nothing is said, as a hold is no part of the question.
 */
export async function holdForAnswer(
  context: Parameters<typeof ownedBrowser>[0],
  sessionId: string
) {
  // The wait starts here when no step has ended yet, so their answer gives all of it back to the
  // run's clock (`resumeAfterAsking`). The check eve runs again after their yes changes nothing.
  updateRun(sessionId, (run) =>
    run.lastStepAt === undefined ? { ...run, lastStepAt: Date.now() } : run
  );
  try {
    const { port, ctl } = await ownedBrowser(context, sessionId);
    await port.hold(sessionId, Date.now() + reactionAnswerWindowMs, ctl);
  } catch {
    // No hold: the browser keeps its own idle time, as before.
  }
}

/**
 * Their answer came, so the browser is back on its own idle time (BA-HOLD-TIMEOUT). A release that
 * fails leaves the hold to run out by itself, and never stops what their answer said to do.
 */
/**
 * A gate that asks every time, holding the browser for their answer as a press's question does
 * (BA-HOLD-TIMEOUT, F05): an upload, a saved login or address, an authenticator code and a card
 * from Link, so a yes tapped after the browser's 10-minute idle still finds it open. The browser
 * comes from the call's own `pick`, and a call that names none asks without holding.
 */
export function askedHolding<Input>(
  pick: (input: Input) => string | undefined
): ApprovalPolicy<Input> {
  return async (context) => {
    const sessionId =
      context.toolInput === undefined ? undefined : pick(context.toolInput);
    if (sessionId !== undefined && sessionId !== "") {
      await holdForAnswer(context, sessionId);
    }
    return "user-approval" as const;
  };
}

/** After their answer to a gate that held the browser: the wait back to the run, the hold off. */
export async function answeredHolding(
  context: Parameters<typeof ownedBrowser>[0],
  sessionId: string
) {
  try {
    resumeAfterAsking(sessionId);
    await releaseAfterAnswer(await ownedBrowser(context, sessionId), sessionId);
  } catch {
    // No run kept, not theirs, or gone: the tool's own call says so.
  }
}

export async function releaseAfterAnswer(
  owned: Pick<Awaited<ReturnType<typeof ownedBrowser>>, "port" | "ctl">,
  sessionId: string
) {
  try {
    await owned.port.hold(sessionId, 0, owned.ctl);
  } catch {
    // The hold ends at its own time, an hour at most.
  }
}

/** Why a gate refused, when it said. */
const reasonSchema = z.object({ reason: z.string() });

/** One action of a list, as `browser_act` takes it. */
type ListedAction = Omit<ActRequest, "session_id">;
/** A `browser_act` call: one action, or a list of them. */
type ListRequest = ActRequest & {
  readonly actions?: readonly ListedAction[] | undefined;
};

/** One action, or a list of them, gated: what `listGate` decides before it holds anything. */
const gateOfList: ApprovalPolicy<ListRequest> = async (context) => {
  const input = context.toolInput;
  if (!input) return "user-approval";
  const { actions, ...single } = input;
  if (!actions || actions.length === 0) {
    return actGate({ ...context, toolInput: single });
  }
  if (single.action !== undefined) {
    return {
      type: "denied",
      reason:
        "Send either one action or a list of actions, not both. Nothing was done.",
    };
  }
  if (actions.length === 1) {
    return actGate({
      ...context,
      toolInput: { ...actions[0], session_id: input.session_id },
    });
  }
  for (const action of actions) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each action is read against the page in order.
    const verdict = await actGate({
      ...context,
      toolInput: { ...action, session_id: input.session_id },
    });
    if (verdict === "user-approval") {
      return {
        type: "denied",
        reason:
          "A press that commits them goes alone, in a call of its own, so they are asked about it and nothing else. Nothing was done.",
      };
    }
    if (verdict !== "not-applicable") {
      return {
        type: "denied",
        reason: `In this list: ${reasonSchema.safeParse(verdict).data?.reason ?? "one action needs asking about."} Send that action alone. Nothing was done.`,
      };
    }
  }
  return "not-applicable";
};

/**
 * The approval for a `browser_act` call: one action is gated as `actGate` gates it, and a list
 * action by action, where anything that needs asking about, or is refused, refuses the list. A
 * press that commits them, and a fill that needs their yes, always go alone. While they are asked,
 * the browser is held for their answer (`holdForAnswer`).
 */
export const listGate: ApprovalPolicy<ListRequest> = async (context) => {
  const verdict = await gateOfList(context);
  const sessionId = context.toolInput?.session_id;
  if (verdict === "user-approval" && sessionId !== undefined) {
    // Asked, and why (BA-QUESTION-CAUSE): the cause the gate read for this very call. A commit
    // sent for a press no rule reads as one is asked all the same, as the model's.
    const pending = runOf(sessionId).pendingQuestion;
    const ours = pending?.callId === context.callId ? pending : undefined;
    noteQuestion(
      sessionId,
      context.callId,
      ours?.cause ?? "press_model",
      ours?.press,
      ours?.named
    );
    await holdForAnswer(context, sessionId);
  }
  return verdict;
};

/**
 * A ref as the reading shows it, "[e5]" or "*[f2:e5]", or as it is, "e5": the same ref. A model
 * copies what it sees, brackets and all.
 */
export function cleanRef(ref: string | undefined) {
  return ref
    ?.trim()
    .replace(/^\*?\[/u, "")
    .replace(/\]$/u, "");
}

/** Whether this is a ref a reading gives: e5, or f2:e5 inside a frame. */
export function isRef(ref: string) {
  return /^(?:f\d{1,3}:)?e\d{1,6}$/u.test(ref);
}

/**
 * Whether this run holds a yes of theirs that a press could stand on: their yes at the details
 * step (`bookAt`), or their yes to our own offer, as the gate read it (`offerPass`). A pass the
 * gate has not read yet counts as none, so the question never speaks of a yes it cannot name.
 */
function hadEarlierYes(run: RunState) {
  return (
    run.bookAt !== undefined ||
    (run.offerPass !== undefined && run.offerPass !== null)
  );
}

/**
 * Why a held session's press is asked: an attack found, or a read that could not be screened.
 * "Rather than going ahead on your earlier yes" only where there was one (CO-5: said on a store
 * run with no yes at all).
 */
function screenHoldLine(reason: string | undefined, earlierYes: boolean) {
  const { commerce } = controlPlane.copy;
  if (reason === "attack_found") {
    return earlierYes
      ? commerce.screenHoldAttack
      : commerce.screenHoldAttackNoYes;
  }
  return earlierYes
    ? commerce.screenHoldUnread
    : commerce.screenHoldUnreadNoYes;
}

/**
 * A press the content screen held, kept on the job by code (CO-4): the site, the button and why,
 * once a press. The hand-back says it was not made unless a press of it is kept afterwards.
 */
async function keepHeldPress(
  context: Parameters<typeof recordEvidence>[0],
  held: {
    readonly site: string;
    readonly button: string;
    readonly reason: "attack_found" | "not_screened";
  }
) {
  try {
    await recordEvidence(context, {
      id: `screen-held-${createHash("sha256").update(`${held.site}|${held.button}|${held.reason}`).digest("hex").slice(0, 24)}`,
      kind: "tool_result",
      source: "screen_hold",
      text: JSON.stringify(held),
    });
  } catch (cause) {
    // The question still goes; only the hand-back's line is lost.
    logFailure("screen held press", cause);
  }
}

/** What they are asked, from the fields the gate checked against the page. */
export function actPrompt({
  input,
  callId,
}: {
  readonly input: ActRequest;
  readonly callId?: string;
}) {
  if (input.commit) {
    // The gate held each of these to the page before this was asked (`changedSinceAsked`).
    const action = accountActionOf(input.commit.button);
    // A press asked though nothing reads it as committing by what it is says it may commit them,
    // and names a total only where the page shows one (C3). A press the gate did not record
    // (another process, an older run) keeps the words that say it commits them.
    const unnamed = askedUnnamed(input.session_id, callId);
    // A cart add charges nothing, so no line asks them to check what it charges (CO-5). A press
    // that names a seller may still book or charge there, so it keeps the line (QZ1).
    const cartAdd = action === undefined && onlyAddsToCart(input.commit.button);
    const money =
      action === undefined &&
      !((cartAdd || unnamed) && input.commit.total === "")
        ? totalLine(input.commit.total)
        : "";
    // A cancel says it cancels, and how it is paid is said where the run chose it (FN5, FN7).
    const cancels =
      action === undefined && railActionOf(input.commit.button) === "cancelled"
        ? ` That cancels it on ${input.commit.site}.`
        : "";
    const cash =
      input.commit.paidBy === "cash_on_delivery"
        ? " You pay in cash when it arrives."
        : "";
    // What is booked, as the page's summary shows it, or that it could not be read (BA-SLOT-BIND).
    const slot =
      action === undefined
        ? slotLine(input.commit.booked, input.commit.button)
        : "";
    // Where it goes, where that is another site than the one they are on (BW54).
    const sends =
      input.commit.sendsTo === undefined || input.commit.sendsTo === ""
        ? ""
        : fillCopy(controlPlane.copy.commerce.pressSendsTo, {
            site: input.commit.sendsTo,
            page: input.commit.site,
          });
    return `Okay to press "${input.commit.button}" on ${input.commit.site}?${accountActionLine(action, input.commit.site)}${cancels}${money}${slot}${sends}${feeLine(input.commit.fees)}${termsLine(input.commit.terms)}${repeatLine(input.commit.repeat)}${cash}${goalNoteOf(input.session_id, callId)}${unnamed ? unnamedPressEnding : pressEnding(input.commit.button)}`;
  }
  return "Okay to press this in the browser? I couldn't read what it is.";
}

/** Whether the gate asked this call's press as one nothing reads as committing by what it is (C3). */
function askedUnnamed(sessionId: string, callId: string | undefined) {
  if (callId === undefined) return false;
  try {
    return runOf(sessionId).unnamedAsks?.includes(callId) === true;
  } catch {
    return false;
  }
}

/** What a question says of a booking that differs from what they asked, by its call (KF3). */
function goalNoteOf(sessionId: string, callId: string | undefined) {
  if (callId === undefined) return "";
  try {
    return runOf(sessionId).goalNotes?.[callId] ?? "";
  } catch {
    return "";
  }
}

const pressId = (hash: string) => `press-${hash.slice(0, 32)}`;

/**
 * Pressed already, on this task, by any try of it. A row is written before the press, so a press
 * that may have landed counts whether or not anything came back. And while any press on the task
 * may have landed, one with nothing after it to say it finished, no press that commits them goes,
 * whatever its hash (OR-RESUME-RECORDS (a)): a changed total or fee on a fresh page was a new
 * hash, asked afresh after a pause or a death in the press's window, and could press twice (NL2).
 */
export async function pressedBefore(
  context: Parameters<typeof recordEvidence>[0],
  sessionId: string,
  hash: string
) {
  if (runOf(sessionId).pressed.includes(hash)) return true;
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return false;
  const evidence = await evidenceOfTask(db, identity.taskId);
  return (
    evidence.some(({ id }) => id === pressId(hash)) ||
    browserProgressOf(evidence).pressed !== undefined
  );
}

export async function notePress(
  context: Parameters<typeof recordEvidence>[0],
  hash: string,
  shown: CommitFields,
  url: string
) {
  // On the ledger before the press, from the worker's own identity, because a worker's session has
  // no turn of its own for the capture hook to read. The same key as the hook's, so it is one row.
  const identity = taskWorkerIdentity(context.session.auth);
  if (identity && context.callId) {
    auditLater({
      type: "purchase.submitted",
      actor: { kind: "agent" },
      effectClass: "irreversible",
      target: { kind: "tool_call", id: context.callId },
      reasonCode: "browser_act",
      subject: identity.subjectHash,
      market: identity.market,
      channel: identity.channel,
      traceId: identity.traceId,
      dedupeKey: `tool:${context.callId}:purchase.submitted`,
    });
  }
  return recordEvidence(context, {
    id: pressId(hash),
    kind: "tool_result",
    source: "browser_act",
    url,
    text: `Pressed "${shown.button}" on ${shown.site} once, after they said yes. The page showed a total of ${shown.total || "nothing"}.`,
  });
}
