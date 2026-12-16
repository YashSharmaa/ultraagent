/**
 * What the model is shown of a page, the same from `browser_snapshot` and from `browser_act`: one
 * indented tree of the page's text and its elements, each with its ref, every word of it the
 * page's own and untrusted. A reading the model has already seen in full is not sent again: it is
 * told the page is unchanged, so old readings do not pile up in its context (wave 3b A, item 10).
 *
 * This is the one place that opens a page's reading for its words (decisions SCV-PV1 to SCV-PV9,
 * an outside review of 2026-11-25): `viewOf` makes one `PageView` of each reading, and every word
 * that leaves code (to a model, the evidence, the person) is a `Screened` value of that view, minted
 * under the read's verdict by one `saidOf`. What code reads off a page (the stage, the page's kind,
 * its milestone) is read off the reading exactly as the adapter wrote it, once, inside `viewOf`, on
 * every path, so the screen decides only what is handed on and never what code reads.
 */
import { hostOfAddress, ownSiteOf, sayableSite } from "@core/browser/domains";
import { bookingLike } from "@core/browser/loop";
import { handoverFor, handoverLine } from "@core/browser/steps";
import type {
  DialogSeen,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import { seeFallbackCode } from "@core/ports/browser-page";
import { scanForCards } from "@core/safety/card-guard";
import {
  furthestStage,
  pageSaysOf,
  pageVerdict,
  stageAfterPress,
  stageOfPage,
} from "@core/browser/stage";
import {
  addedText,
  confirmationReads,
  saysNotDone,
} from "@core/browser/verify";
import type { PageVerdict, StageOutcome } from "@core/browser/stage";
import { milestoneNamed, milestoneOfPage } from "@core/browser/milestone";
import type { PageMilestone } from "@core/browser/milestone";
import { searchedNearTheBrowser } from "@core/browser/market-search";
import { maskStandIns } from "@core/browser/stand-ins";
import { storePageOf } from "@core/commerce/fine-print";
import { storeLinkOf } from "@core/commerce/refused-stores";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import { evidenceOfTask, readTask } from "@db/services/tasks";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { notePageRead } from "@agent/lib/messaging/taint";
import {
  boundaryOn,
  noteKeptRead,
  noteUnreadWords,
  notScreenedNote,
  screenedPart,
  screenedRead,
  screenHeld,
  screenReachChars,
} from "@agent/lib/messaging/screen";
import type { ScreenedRead } from "@agent/lib/messaging/screen";
import { modelWords } from "@core/content-screen/outside";
import type { Screened } from "@core/content-screen/outside";
import {
  fieldsAfterHold,
  firstLines,
  joinFields,
  linesNotIn,
  plainWords,
} from "@core/content-screen/fields";
import { heldBackNotice } from "@core/content-screen/screen";
import { checkStorePage } from "@agent/lib/commerce/fine-print/check";
import { logFailure, traceSpan } from "@agent/lib/messaging/trace";
import { guardTallyNow } from "@agent/lib/messaging/trace-scope";
import type { SessionContext } from "eve/context";
import { createHash } from "node:crypto";
import controlPlane from "@config/control-plane";
import { keepPictureForResult } from "./proof";
import { keepRead, keptReadOf, runKeptOf, runOf, updateRun } from "./session";
import { browserNote } from "./notes";
import { holdSite } from "./sites";

type ReadContext = Parameters<typeof recordEvidence>[0];
type ScreenContext = Parameters<typeof screenedRead>[0];

/** One line per element, for an adapter that gives no tree. */
function lineOf(element: PageElement) {
  const value =
    element.value === undefined || element.value === ""
      ? ""
      : ` = "${scanForCards(asUntrustedData(element.value)).scrubbed}"`;
  const flags = [
    element.checked === true ? "checked" : undefined,
    element.disabled === true ? "disabled" : undefined,
    element.secret === true ? "secret" : undefined,
    element.fieldKind ? `kind:${element.fieldKind}` : undefined,
    element.covered ? `covered by "${element.covered}"` : undefined,
  ].filter(Boolean);
  return `[${element.ref}] ${element.role} "${asUntrustedData(element.name)}"${value}${flags.length > 0 ? ` [${flags.join(", ")}]` : ""}`;
}

/**
 * The tree, or failing one the text and the elements, made ready for a model whole: every `<` and
 * `>` neutralised, invisible characters gone, anything like a card number scrubbed.
 */
export function pageTree(snapshot: PageSnapshot) {
  const tree =
    snapshot.tree ??
    `${snapshot.text}\n${snapshot.elements.map(lineOf).join("\n")}`;
  return scanForCards(asUntrustedData(tree)).scrubbed;
}

/** A tick box's or a choice's state on its tree line, as the adapter writes it (raw or made ready). */
const tickState =
  /([‹<]input type="(?:checkbox|radio)"[^›>\n]*?) (?:un)?checked([›>])/gu;

/**
 * Whether `now` is `read` with nothing changed but the state of tick boxes and choices, as a step
 * of this call left them (the thirty steps' lane, SRH25): the same address, title, text, lines,
 * dialogs and closed boxes, and the same tree once each box's `checked` or `unchecked`, and the
 * focus mark (`*`) the tick moved, are set aside. Every word the page wrote is a word of `read`, so what a read of `read` proved of a line
 * (`refsRead`, BW33) holds of the same line on `now`, and `now` need not be read again just for it.
 */
export function onlyTickedSince(read: PageSnapshot, now: PageSnapshot) {
  if (read === now) return true;
  if (read.tree === undefined || now.tree === undefined) return false;
  return (
    read.url === now.url &&
    read.title === now.title &&
    read.text === now.text &&
    read.lines === now.lines &&
    JSON.stringify(read.dialogs ?? []) === JSON.stringify(now.dialogs ?? []) &&
    JSON.stringify(read.dismissed ?? []) ===
      JSON.stringify(now.dismissed ?? []) &&
    unticked(read.tree) === unticked(now.tree)
  );
}

/** A tree with each box's state and the focus mark a tick moves set aside (`onlyTickedSince`). */
function unticked(tree: string) {
  return tree.replaceAll(tickState, "$1$2").replaceAll(/^\*(?=\[)/gmu, "");
}

/** A page's own words, made ready to sit in front of a model, as the tree's are. */
function cleaned(text: string) {
  return scanForCards(asUntrustedData(text)).scrubbed;
}

/** A copy's lines each made ready as the one read takes them in (`linesNotIn`'s `shown`). */
function cleanedLines(copy: string) {
  return copy.split("\n").map(cleaned).join("\n");
}

/** A line handed to `linesNotIn` already as the read takes it in. */
function asIs(line: string) {
  return line;
}

/**
 * What a view's words are under (SCV-PV1): `clean`, every word of it read and passed; `held`, the
 * screen held part of it, so only what the screen handed back goes on; `unscreened`, a word of it
 * no read took in (the guard down, or past what one read reaches), handed on openly with the note;
 * `off`, the boundary's browser step is off, or no screen ran, so it is as v0.33.7 handed it on.
 * With the step off, exactly as v0.33.7, wording included (`asBefore`), apart from one structural
 * exception no switch turns off: the tree's writer quotes `role=`, `type=`, `kind=` and
 * `expanded=` (SCV-PV2, SCV-PV11, SCV-PV14).
 */
export type ViewVerdict = "clean" | "held" | "unscreened" | "off";

/** A dialog the page raised, its words as the view hands them on. */
export interface ViewDialog {
  readonly type: DialogSeen["type"];
  readonly outcome: DialogSeen["outcome"];
  readonly ref?: string | undefined;
  readonly said: Screened;
}

/**
 * One reading of a page as everything outside this file takes it (decision SCV-PV1). No member is
 * a word of the page's that the screen did not hand on under the view's verdict, and every word
 * code read off the page (`stage`, `kind`, `milestone`) was read off the reading as the adapter
 * wrote it, then quoted through `saidOf` under the same verdict.
 */
export interface PageView {
  readonly url: string;
  readonly fingerprint: string;
  readonly stillLoading: boolean;
  /**
   * Its lines are every line of the page, as the browser read them: a fact of the reading, no word
   * of it, so a held page says it too, where its lines are only taken away from the page after a
   * press (`added`, SCV-PV18) and no word of them goes on; a press onto a held page asks nothing.
   */
  readonly whole: boolean;
  readonly verdict: ViewVerdict;
  /** The tree went past what one read reaches: the model is handed what was read, and told so. */
  readonly cut: boolean;
  /** The tree the model is handed, as far as the read reached, under the verdict of what goes beside it. */
  readonly tree: Screened;
  readonly title: Screened;
  /** The page's title, then its text, as the evidence keeps them. */
  readonly words: Screened;
  readonly text: Screened;
  /** The page's lines: a bound press's question is asked only where these are clean (SCV6). */
  readonly lines: Screened;
  readonly dialogs: readonly ViewDialog[];
  /** What was closed before reading (a cookie box), each as the view hands it on. */
  readonly closed: readonly Screened[];
  /** What the page is (RR1), and the page's own words that told, as `saidOf` minted them. */
  readonly kind: {
    readonly verdict: PageVerdict["verdict"];
    readonly said?: string | undefined;
  };
  /** Where a booking stands on this page (VC2), its free words as `saidOf` minted them. */
  readonly stage: StageOutcome | undefined;
  /** Which milestone the page is (VS1), named only where `saidOf` let its name go. */
  readonly milestone: PageMilestone | undefined;
  /** A card can be typed here: the live screen stops (SW4). */
  readonly cardField: boolean;
  /**
   * The refs a read of the screen took in and passed (BW33): every line of the tree that carries the
   * ref is one whole line the read passed, and there is at least one. Positive proof, never a
   * default: a page the guard could not read, a line past the read's reach or cut by it, a line
   * inside a passage the screen held, or a page no screen ran on has none. A press off the site is
   * followed only from one of these, and only one of these is named as the way there.
   */
  readonly refsRead: ReadonlySet<string>;
  /**
   * The refs of lines the decision layer's second reading let through (SRH25, L3): never in
   * `refsRead`, since a released line is no proof for leaving the site, and a press off the site
   * from one needs the person's own word. Unset where nothing was released.
   */
  readonly releasedRefs?: ReadonlySet<string> | undefined;
  /** The decision layer's second reading let some of this page's words through (SRH25). */
  readonly released?: boolean | undefined;
}

/** What only this file keeps of a view: the reading it was made of, and its read. */
interface Opened {
  readonly snapshot: PageSnapshot;
  /** The read: the boundary's one read of every field, or with it off the tree's, or none. */
  readonly read: ScreenedRead | undefined;
  /** Whether the boundary's browser step made this view, read or not. */
  readonly boundary: boolean;
  /** Every whole unit the screen read and passed (`unitsOf`), so `saidOf` mints only what it read. */
  readonly seen: ReadonlySet<string>;
  /** The evidence's forms of the page (TF22, TF25, VB2), and what the fine print reads. */
  readonly evidence: Readonly<Record<EvidenceForm, Screened>>;
}

/** The forms a page is kept in: as read, after a press, under a picture, and for the fine print. */
type EvidenceForm = "page" | "press" | "picture" | "finePrint";

const opened = new WeakMap<PageView, Opened>();

/** The view's own record: every view is made here, so every one has one. */
function openedOf(view: PageView): Opened {
  const found = opened.get(view);
  if (found === undefined) throw new Error("not a view this file made");
  return found;
}

/** What a read the screen passed is, for a section holding words no read took in (C3). */
const unreadWords = { status: "unscreened", note: notScreenedNote } as const;
/** What words are under where no screen ran (C4): as read, and no note. */
const noScreen = { status: undefined, note: undefined } as const;

/** Said beside a tree cut at the screen's reach, in our words. */
export const pageCutNote =
  "The page was longer than could be checked in one reading, so only its first part is shown. Scroll down and read it again for the rest.";

/**
 * A tree line's mark as the adapter writes it, as the read took it in (`<` and `>` made `‹` and
 * `›`): `*[ref]‹tag attr="value"›`, every value the page can write quoted (SCV-PV2), or, for an
 * adapter with no tree, `[ref] role ` before the quoted name (`lineOf`).
 */
const treeMark =
  /^\*?\[[^\]\s]+\](?:‹[a-z][a-z0-9-]*(?: [a-z-]+(?:="[^"]*"|=[^\s"›]+)?)*›| [a-z]+ (?="))/u;
/** `lineOf`'s quoted name, its quoted value, and its flags in brackets. */
const elementLine = /^"([^"]*)"(?: = "([^"]*)")?(?: \[[^\]]*\])?$/u;
/** A quoted attribute value in a mark. */
const markValue = /="([^"]*)"/gu;
/** Where one sentence ends and the next begins. */
const sentenceEnd = /(?<=[.!?。！？])\s+/u;

/**
 * The whole units of words a read took in (cold10-2, SCV-PV16): each line of what the screen read
 * and passed, a tree line's words past the adapter's mark, a mark's quoted values, and each whole
 * sentence of every one of those, with and without its own closing stop, each as plain words. A
 * code-read word is read only where it is one of these, never a fragment of a longer one.
 */
function unitsOf(read: string): ReadonlySet<string> {
  const units = new Set<string>();
  const both = (unit: string) => {
    units.add(unit);
    units.add(spacedAnyhow(unit));
  };
  const add = (words: string) => {
    const plain = plainWords(words);
    if (plain === "") return;
    both(plain);
    for (const sentence of plain.split(sentenceEnd)) {
      both(sentence);
      both(sentence.replace(/[.!?。！？]+$/u, ""));
    }
  };
  for (const line of read.split("\n")) {
    const trimmed = line.trim();
    add(trimmed);
    const mark = treeMark.exec(trimmed)?.[0];
    if (mark === undefined) continue;
    for (const value of mark.matchAll(markValue)) add(value[1] ?? "");
    const rest = trimmed.slice(mark.length);
    const element = mark.includes("‹") ? null : elementLine.exec(rest);
    if (element === null) {
      add(rest);
    } else {
      add(element[1] ?? "");
      add(element[2] ?? "");
    }
  }
  units.delete("");
  return units;
}

/**
 * A unit as the same words with any spacing (BW80): the browser writes a page's text with other
 * spacing than its tree ('Total$84.00' beside 'Total $84.00'), and since the reader no longer adds
 * the text's run-on copy of words the tree holds, a word code reads off the text is matched to the
 * tree's very characters, spacing aside. Marked so it never meets a unit as written.
 */
function spacedAnyhow(unit: string) {
  return `\u0001${unit.replaceAll(/\s+/gu, "")}`;
}

/** What a read took in where no screen read and passed a word of it. */
const nothingSeen: ReadonlySet<string> = new Set();

/** A tree line's own ref, as the adapter writes it first on an element's line. */
const lineRef = /^\*?\[((?:f\d{1,3}:)?e\d{1,6})\]/u;

/**
 * The refs of `tree` (the page's tree as the read takes it in, `pageTree`) a read passed whole
 * (BW33): a ref counts only where every line that carries it is, as a whole line, a line of the
 * text the screen read and passed (`passed`: all it read where it read it clean, only what it
 * handed back where it held), never a sentence or a fragment of a longer one. So a line cut by the
 * read's reach, one past it, one in a held passage, or a line the page wrote to look like a link's
 * beside the link's own unread line, vouches for nothing.
 */
function refsReadOf(tree: string, passed: string): ReadonlySet<string> {
  if (passed.trim() === "") return nothingSeen;
  const lines = new Set(
    passed
      .split("\n")
      .map((line) => plainWords(line))
      .filter((line) => line !== "")
  );
  const read = new Set<string>();
  const unread = new Set<string>();
  for (const line of tree.split("\n")) {
    const ref = lineRef.exec(line.trim())?.[1];
    if (ref === undefined) continue;
    if (lines.has(plainWords(line))) read.add(ref);
    else unread.add(ref);
  }
  for (const ref of unread) read.delete(ref);
  return read;
}

/** A page as the run keeps a release of it (SRH27): its origin and path, never its query. */
function releasedPageOf(address: string) {
  try {
    const url = new URL(address);
    return `${url.origin}${url.pathname}`;
  } catch {
    return address;
  }
}

/** Every whole line of `text` that any of `spans` touches, as plain words (SRH25). */
function linesWithin(
  text: string,
  spans: readonly { readonly start: number; readonly end: number }[]
): ReadonlySet<string> {
  const lines = new Set<string>();
  for (const { start, end } of spans) {
    const from = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const next = text.indexOf("\n", end);
    const to = next === -1 ? text.length : next;
    for (const line of text.slice(start > 0 ? from : 0, to).split("\n")) {
      const plain = plainWords(line);
      if (plain !== "") lines.add(plain);
    }
  }
  return lines;
}

/** The refs of `tree` whose line is, as plain words, one of `lines` (SRH25). */
function refsOnLines(tree: string, lines: ReadonlySet<string>) {
  const refs = new Set<string>();
  for (const line of tree.split("\n")) {
    const ref = lineRef.exec(line.trim())?.[1];
    if (ref !== undefined && lines.has(plainWords(line))) refs.add(ref);
  }
  return refs;
}

/** `refs` without any of `less`. */
function withoutRefs(
  refs: ReadonlySet<string>,
  less: ReadonlySet<string> | undefined
): ReadonlySet<string> {
  if (less === undefined || less.size === 0) return refs;
  return new Set([...refs].filter((ref) => !less.has(ref)));
}

/**
 * Whether these words are words the screen read (C1): as plain words, one whole unit of the text
 * it read and passed (`unitsOf`: a line, a control's name, a sentence), never a fragment cut out of
 * a longer one (cold10-2, SCV-PV16), and nowhere else (SCV-PV13). The page's address is no
 * exception: the site writes it as it writes the page, and no read takes it in, so a word found
 * only there (cold9-A: `?next=Complete+purchase` beside a button named only for screen readers) is
 * unread. A quote code cut short (its `…`) is a fragment too, so it is unread.
 */
function readHere(under: Pick<Opened, "seen">, words: string) {
  const plain = plainWords(words);
  return (
    plain !== "" &&
    (under.seen.has(plain) || under.seen.has(spacedAnyhow(plain)))
  );
}

/**
 * The one way a word code read off a page leaves this file (C1 to C4): on a page the screen passed,
 * made ready as the read made the page ready, and clean only where the screen read and passed those
 * very words, else openly unread, as on a page no screen could read; held, nothing; off, as code
 * read it, as v0.33.7 handed it on.
 */
function saidOf(
  verdict: ViewVerdict,
  under: Pick<Opened, "seen">,
  words: string
): Screened | undefined {
  if (verdict === "off") return screenedPart(noScreen, words, "web_page");
  if (verdict === "held") return undefined;
  const shown = cleaned(words);
  const read = readHere(under, shown);
  return screenedPart(
    read ? { status: "clean", note: undefined } : unreadWords,
    shown,
    "web_page"
  );
}

/**
 * A word of the page's that code read, for a short quote with no room for a note (the page's
 * kind, a caption): only where `saidOf` mints it read, or with the boundary off.
 */
function quotedOnly(
  verdict: ViewVerdict,
  under: Pick<Opened, "seen">,
  words: string | undefined
) {
  if (words === undefined) return undefined;
  const minted = saidOf(verdict, under, words);
  return minted !== undefined &&
    (minted.verdict === "clean" || minted.verdict === "off")
    ? minted.value
    : undefined;
}

/** Whether a reading shows a field a card goes into. */
function cardFieldShown(snapshot: PageSnapshot) {
  return snapshot.elements.some(
    (element) =>
      (element.fieldKind ?? "").startsWith("cc-") ||
      (element.secret === true &&
        /\b(?:card|cvv|cvc|expir)/iu.test(element.name))
  );
}

/**
 * What code reads off the reading as the adapter wrote it, every free word of it quoted through
 * `saidOf` under the view's verdict (SCV-PV3, SCV-PV4): held, the stage keeps its kind, the site, the
 * total and the slots, which are code's shapes, and no line or button; unread, the row says so in
 * its own field. The kind's and the milestone's words go only where they were read. `unread` says
 * whether a word it hands on was minted unread (SCV-PV10), so the view notes the session.
 */
function codeReadOf(
  verdict: ViewVerdict,
  under: Pick<Opened, "seen" | "snapshot">
) {
  const { snapshot } = under;
  // Whether `quote` minted a word unread, set as the stage's parser quotes.
  const minted = { unread: false };
  const quote = (words: string) => {
    const said = saidOf(verdict, under, words);
    if (said?.verdict === "unscreened") minted.unread = true;
    return said?.value;
  };
  const stageRead = stageOfPage(snapshot, quote);
  const stage =
    stageRead === undefined || verdict === "off"
      ? stageRead
      : verdict === "held"
        ? { ...stageRead, screen: "held" as const }
        : verdict === "unscreened" || minted.unread
          ? { ...stageRead, screen: "unscreened" as const }
          : stageRead;
  const kind = pageVerdict(snapshot);
  const milestoneRead = milestoneOfPage(snapshot);
  const milestone =
    milestoneRead === undefined || verdict === "off"
      ? milestoneRead
      : milestoneNamed(
          milestoneRead,
          quotedOnly(verdict, under, milestoneRead.name)
        );
  return {
    read: {
      stage,
      kind: {
        verdict: kind.verdict,
        said: quotedOnly(verdict, under, kind.said),
      },
      milestone,
      cardField: cardFieldShown(snapshot),
    },
    unread: minted.unread,
  };
}

/** The views whose unread words have noted their session already: once a view (SCV-PV10). */
const notedUnread = new WeakSet<PageView>();

/**
 * C3, SCV-PV10: words of `view` handed on that no read took in mark the session unscreened, so a
 * press that commits asks; once a view, however many of its words were.
 */
async function noteUnreadOf(context: ScreenContext, view: PageView) {
  if (notedUnread.has(view)) return;
  notedUnread.add(view);
  await noteUnreadWords(context);
}

/** A view, put on the record only this file reads. */
function made(view: PageView, record: Opened) {
  opened.set(view, record);
  return view;
}

/**
 * The page as v0.33.7 read it, with the boundary's browser step off or no screen run (C4): the tree
 * alone through the screen (`read`), or nothing for a page already shown, every other member as
 * v0.33.7 made it ready, and the evidence in its three forms then. With the step off, what is said
 * of its dialogs and closed boxes, and of a confirm a press raised, is v0.33.7's own wording
 * (`asBefore`, SCV-PV14); `off-path.test.ts` holds every sink byte for byte against v0.33.7.
 */
function offView(
  snapshot: PageSnapshot,
  read: ScreenedRead | undefined,
  boundary: boolean
) {
  const off = (value: string) => screenedPart(noScreen, value, "web_page");
  const title = asUntrustedData(snapshot.title);
  const words = `${title}\n${cleaned(snapshot.text)}`;
  // The tree's read, where a screen ran on it; a read no screen made says nothing of the tree.
  const treeRead = read?.status !== undefined && !boundary ? read : undefined;
  const heldOr = (value: string) =>
    treeRead !== undefined && screenHeld(treeRead)
      ? screenedPart(treeRead, treeRead.text, "web_page")
      : off(value);
  const code = codeReadOf("off", { snapshot, seen: nothingSeen }).read;
  const releasedTree =
    treeRead?.released === undefined
      ? undefined
      : refsOnLines(
          pageTree(snapshot),
          // By offset in the text the screen read: the tree as it came.
          linesWithin(pageTree(snapshot), treeRead.released)
        );
  return made(
    {
      url: snapshot.url,
      fingerprint: snapshot.fingerprint,
      stillLoading: snapshot.stillLoading === true,
      whole: snapshot.whole === true,
      verdict: "off",
      cut: false,
      tree: screenedPart(
        treeRead ?? noScreen,
        treeRead?.text ?? pageTree(snapshot),
        "web_page"
      ),
      title: off(title),
      words: off(words),
      text: off(cleaned(snapshot.text)),
      lines: off(snapshot.lines ?? ""),
      dialogs: (snapshot.dialogs ?? []).map((dialog) => ({
        type: dialog.type,
        outcome: dialog.outcome,
        ref: dialog.ref,
        said: off(asUntrustedData(dialog.message)),
      })),
      closed: (snapshot.dismissed ?? []).map((what) =>
        off(asUntrustedData(what))
      ),
      ...code,
      refsRead: withoutRefs(
        refsReadOf(
          pageTree(snapshot),
          treeRead?.status === "clean" || treeRead?.status === "injected"
            ? treeRead.text
            : ""
        ),
        releasedTree
      ),
      // Lines the second reading let through prove nothing (SRH25, L3), as in `heldView`.
      releasedRefs: releasedTree,
      released: treeRead?.released !== undefined,
    },
    {
      snapshot,
      read,
      boundary,
      seen: nothingSeen,
      evidence: {
        page: heldOr(words),
        press: heldOr(snapshot.text),
        picture: heldOr(`${title}\n${asUntrustedData(snapshot.text)}`),
        finePrint: heldOr(cleaned(snapshot.text)),
      },
    }
  );
}

/**
 * Every word of a page through the screen in one read (SCV5): its title, each dialog and closed
 * banner, its tree, those of its lines (or, with none, its text) the tree does not already hold,
 * and those of its text its lines do not (a frame the lines left out, a text past their bound), one
 * field to a paragraph, each field made ready for a model before it is read. A tree past what one
 * read reaches is read after the page's lines instead, up to what a bound press's question reads,
 * and cut where the read ends (SCY1). The view's words are those very strings (C1), or what the
 * screen handed back of a page it held (C2), or the strings marked unread where no read took them
 * in (C3). A read the run already made of the very same words (`readOnce`) is this read.
 */
async function boundaryView(
  context: ScreenContext,
  snapshot: PageSnapshot,
  sessionId: string | undefined
): Promise<PageView> {
  const title = cleaned(snapshot.title);
  const text = cleanedLines(snapshot.text);
  const lines =
    snapshot.lines === undefined ? undefined : cleanedLines(snapshot.lines);
  const tree = pageTree(snapshot);
  const dialogs = (snapshot.dialogs ?? []).map((dialog) =>
    cleaned(dialog.message)
  );
  const closed = (snapshot.dismissed ?? []).map(cleaned);
  const allLines = lines ?? text;
  const boxes = [
    { name: "page title", text: title },
    ...dialogs.map((words, index) => ({
      name: `page dialog ${String(index + 1)}`,
      text: words,
    })),
    ...closed.map((words, index) => ({
      name: `closed box ${String(index + 1)}`,
      text: words,
    })),
  ];
  // The text's own lines where no string of the read holds them, so the text handed on is one read
  // (the fourth cold check's payment frame, whose total only the text held): on a page that fits,
  // against the tree and the lines it does not hold, the strings that read reads, since a run of
  // links is one line of the text and a line of the tree each (SCV-PV1, test b); past the reach,
  // against the page's lines, which that read reads whole as one field.
  const morePage = linesNotIn(allLines, tree, asIs);
  const textPastFit =
    lines === undefined ? "" : linesNotIn(text, `${tree}\n${morePage}`, asIs);
  const textPast = lines === undefined ? "" : linesNotIn(text, lines, asIs);
  const treeFirst = joinFields(
    [
      ...boxes,
      { name: "page", text: tree },
      { name: "more of the page", text: morePage },
      { name: "more of the text", text: textPastFit },
    ],
    screenReachChars
  );
  // A tree past the reach would cut the very lines a confirmation question, a stage or a total
  // reads (a footer's or a menu's refs fill it first), so there the page's lines go first, up to
  // what a bound press's question reads, and the tree after them as far as it fits (SCY1).
  const firstOfLines = firstLines(allLines, confirmationReads.page);
  const joined = treeFirst.cut
    ? joinFields(
        [
          ...boxes,
          { name: "page lines", text: firstOfLines },
          { name: "more of the text", text: textPast },
          { name: "page", text: tree },
        ],
        screenReachChars
      )
    : treeFirst;
  const read = await readOnce(context, joined.text, sessionId);
  // A page the screen's second reading let words of through (SRH27), by its origin and path: kept
  // on the run, so a yes asked before it was first released covers no press (L3).
  if (sessionId !== undefined && read.released !== undefined) {
    const page = releasedPageOf(snapshot.url);
    updateRun(sessionId, (run) =>
      run.releasedPages?.includes(page) === true
        ? run
        : {
            ...run,
            releasedPages: [...(run.releasedPages ?? []), page].slice(-32),
          }
    );
  }
  // No screen ran (none listed here, or the gate refused it): the page is as v0.33.7 had it.
  if (read.status === undefined) return offView(snapshot, read, true);
  // What the screen read and passed: all of the joined text where it read it, none where it could
  // not (the guard down), and of a held read only what it handed back.
  const seen =
    read.status === "clean"
      ? unitsOf(joined.text)
      : read.status === "injected"
        ? unitsOf(read.text)
        : nothingSeen;
  const inFull = (name: string) => joined.whole.has(name);
  const treeRead = inFull("page");
  const cut = !treeRead;
  if (screenHeld(read)) {
    return heldView(snapshot, read, joined, { cut, seen, dialogs, closed });
  }
  const shownTree = treeRead
    ? tree
    : (joined.fields.find((field) => field.name === "page")?.text ?? "");
  // What the read took in: on a page that fits, every field; past the reach, the lines as far as
  // a bound press's question reads them, then the tree as far as it fits.
  const boxesRead = boxes.every(({ name }) => inFull(name));
  const linesRead = treeFirst.cut
    ? inFull("page lines") && firstOfLines === allLines
    : true;
  const textRead = linesRead && inFull("more of the text");
  const wordsRead = inFull("page title") && textRead;
  const allRead = boxesRead && treeRead && linesRead && textRead;
  const under = (taken: boolean) =>
    read.status === "clean" && !taken ? unreadWords : read;
  const verdict: ViewVerdict =
    read.status === "clean" && allRead ? "clean" : "unscreened";
  const record = { snapshot, seen };
  // What code read off the page: a word of it no read took in (a control past a frame's own cut,
  // named only by its label) is minted unread, which marks the session as an unread section does.
  const code = codeReadOf(verdict, record);
  const words = screenedPart(under(wordsRead), `${title}\n${text}`, "web_page");
  const textShown = screenedPart(under(textRead), text, "web_page");
  const view = made(
    {
      url: snapshot.url,
      fingerprint: snapshot.fingerprint,
      stillLoading: snapshot.stillLoading === true,
      whole: snapshot.whole === true,
      verdict,
      cut,
      tree: screenedPart(under(boxesRead), shownTree, "web_page"),
      title: screenedPart(under(inFull("page title")), title, "web_page"),
      words,
      text: textShown,
      lines: screenedPart(under(linesRead), lines ?? "", "web_page"),
      dialogs: (snapshot.dialogs ?? []).map((dialog, index) => ({
        type: dialog.type,
        outcome: dialog.outcome,
        ref: dialog.ref,
        said: screenedPart(
          under(inFull(`page dialog ${String(index + 1)}`)),
          dialogs[index] ?? "",
          "web_page"
        ),
      })),
      closed: closed.map((what, index) =>
        screenedPart(
          under(inFull(`closed box ${String(index + 1)}`)),
          what,
          "web_page"
        )
      ),
      ...code.read,
      // What the read passed: all of the joined text where it read it clean, none where it could
      // not; a page it held goes through `heldView`.
      refsRead: refsReadOf(tree, read.status === "clean" ? joined.text : ""),
    },
    {
      ...record,
      read,
      boundary: true,
      evidence: {
        page: words,
        press: textShown,
        picture: words,
        finePrint: textShown,
      },
    }
  );
  // C3, SCV-PV10: words handed on that no read took in, a section's or one code read off the page,
  // are marked unread, and so is the session, once a view.
  if (read.status === "clean" && (!allRead || code.unread)) {
    await noteUnreadOf(context, view);
  }
  return view;
}

/**
 * C2: a page the screen held, its words only from the text the screen handed back, notice first:
 * the tree, the title and each dialog and closed box as `fieldsAfterHold` left them by the
 * offsets the screen held at (SCV-PV23), and its
 * lines and text held with no value, so no reader takes a held page's lines (the press's question
 * is not asked, nothing is quoted, no cart goes, the fine print is skipped). What code read off it
 * keeps no free word (`codeReadOf`), and every form of its evidence is what the screen handed back.
 */
function heldView(
  snapshot: PageSnapshot,
  read: ScreenedRead,
  joined: ReturnType<typeof joinFields>,
  shown: {
    readonly cut: boolean;
    readonly seen: ReadonlySet<string>;
    readonly dialogs: readonly string[];
    readonly closed: readonly string[];
  }
) {
  // Placed by the offsets the screen held at in the joined text (SCV-PV23): a read that carries
  // none, or none that give back what it handed back, is the notice in every field.
  const after = fieldsAfterHold(joined, read);
  const fieldText = (name: string) =>
    after.find((field) => field.name === name)?.text;
  // A dialog or a closed box with no words is no field of the read (`joinFields` leaves it out),
  // so it stays empty, which says it was: never the notice, which would say it was held (SCX2).
  const boxText = (name: string, words: string) =>
    words.trim() === "" ? "" : (fieldText(name) ?? heldBackNotice);
  const part = (value: string) => screenedPart(read, value, "web_page");
  const back = part(read.text);
  const none = part("");
  // The lines the decision layer's second reading let through (SRH25), whole lines of the text the
  // screen read: their refs prove nothing (L3).
  const released =
    read.released === undefined
      ? undefined
      : refsOnLines(
          pageTree(snapshot),
          linesWithin(joined.text, read.released)
        );
  return made(
    {
      url: snapshot.url,
      fingerprint: snapshot.fingerprint,
      stillLoading: snapshot.stillLoading === true,
      whole: snapshot.whole === true,
      verdict: "held",
      cut: shown.cut,
      tree: part(fieldText("page") ?? ""),
      title: part(fieldText("page title") ?? ""),
      words: none,
      text: none,
      lines: none,
      dialogs: (snapshot.dialogs ?? []).map((dialog, index) => ({
        type: dialog.type,
        outcome: dialog.outcome,
        ref: dialog.ref,
        said: part(
          boxText(
            `page dialog ${String(index + 1)}`,
            shown.dialogs[index] ?? ""
          )
        ),
      })),
      closed: shown.closed.map((words, index) =>
        part(boxText(`closed box ${String(index + 1)}`, words))
      ),
      ...codeReadOf("held", { snapshot, seen: shown.seen }).read,
      // Only what the screen handed back of the text it read: no line of a passage it held, nor
      // one the decision layer let through (SRH25, L3), which is no proof for leaving the site.
      refsRead: withoutRefs(
        refsReadOf(pageTree(snapshot), read.text),
        released
      ),
      releasedRefs: released,
      released: read.released !== undefined,
    },
    {
      snapshot,
      read,
      boundary: true,
      seen: shown.seen,
      evidence: { page: back, press: back, picture: back, finePrint: back },
    }
  );
}

/** Each reading's view, by the very reading, so a page is opened once however many read it. */
const views = new WeakMap<
  PageSnapshot,
  {
    readonly sessionId: string | undefined;
    /** Whether the boundary's browser step made it, which always reads. */
    readonly boundary: boolean;
    /** Whether it holds a read: always with the boundary, and off only where one was asked for. */
    readonly read: boolean;
    readonly view: Promise<PageView>;
  }
>();

/**
 * The one view of a reading (decision SCV-PV1), the only code that opens a page's reading: with
 * the boundary's browser step on, every word of it in one read, a run's same words read once; off,
 * as v0.33.7 read it, the tree alone and only where `read` asks for it (a page not yet shown, a
 * press's page, a picture's), so a caller that read no words of a page in v0.33.7 reads none there
 * now either (SCV9). Made once a reading, and `read` asked for later reads it then.
 */
export async function viewOf(
  context: ScreenContext,
  snapshot: PageSnapshot,
  sessionId: string | undefined,
  options: { readonly read?: boolean } = {}
): Promise<PageView> {
  const on = await boundaryOn(context, "browser");
  const known = views.get(snapshot);
  if (
    known !== undefined &&
    known.sessionId === sessionId &&
    known.boundary === on &&
    (known.read || options.read !== true)
  ) {
    return known.view;
  }
  const view = on
    ? boundaryView(context, snapshot, sessionId)
    : (async () =>
        offView(
          snapshot,
          options.read === true
            ? await screenedRead(context, pageTree(snapshot), "web_page")
            : undefined,
          false
        ))();
  views.set(snapshot, {
    sessionId,
    boundary: on,
    read: on || options.read === true,
    view,
  });
  try {
    return await view;
  } catch (cause) {
    views.delete(snapshot);
    throw cause;
  }
}

/**
 * The screen's read of a page's joined words, once a run for the same words (SCW1): the run's last
 * read is kept by a digest of the very text the screen read (`keptReadOf`), so the same digest gets
 * the read it gave and any word that differs is a new read. Only a read the screen gave a verdict
 * on is kept, so one it could not make is made again. A kept read is still noted on this session
 * and counted (SCX4): a turn that only meets it again holds as one that read it would.
 */
async function readOnce(
  context: ScreenContext,
  text: string,
  sessionId: string | undefined
) {
  const digest = createHash("sha256").update(text).digest("hex");
  const known =
    sessionId === undefined ? undefined : keptReadOf(sessionId, digest);
  if (known) {
    await noteKeptRead(context, known, "web_page");
    return known;
  }
  // A browser reading (SRH14 to BW81): read in its tree's lines where held, a hold the guard cannot
  // place read again on the decision layer, and the run's own verdicts kept for the run.
  const read = await screenedRead(context, text, "web_page", {
    kept: sessionId === undefined ? undefined : runKeptOf(sessionId),
  });

  if (
    sessionId !== undefined &&
    (read.status === "clean" || read.status === "injected")
  ) {
    keepRead(sessionId, digest, read);
  }
  return read;
}

/**
 * A page's words as its evidence keeps them, at most `most` characters, notice first (TF22, TF25,
 * VB2): `page`, its title and text as read; `press`, the text a press left; `picture`, what a
 * picture of it shows; `finePrint`, what the fine print reads. Where the screen held the page, each
 * is what the screen handed back, so the judge's `heldByScreen` reads it held however far down the
 * page the attack sat and whatever cuts it after; where a word was unread, the note goes first.
 * With the boundary off, each is as v0.33.7 kept it.
 */
export function evidenceOf(view: PageView, form: EvidenceForm, most?: number) {
  return modelWords(openedOf(view).evidence[form]).slice(0, most);
}

/**
 * The lines a press brought to a page (SCW4): those after that were not there before, under the
 * verdict of the page after's lines alone (SCV-PV18). The page before is only taken away from the
 * page after, line by line, and none of its words is handed on, to the question or anywhere, so
 * its own verdict decides nothing: its lines as the browser read them, made ready as the page
 * after's are, are taken away whether it read clean, unread (past the reach) or held. A clean page
 * after adds clean lines, an unread one unread lines, and a held one is its held lines, so nothing
 * is asked. With the boundary off on both sides, both as read (v0.33.7); a page after that no
 * screen read while the page before was (the switch moved between them), unread, as before.
 */
export function added(before: PageView, after: PageView): Screened {
  const was = openedOf(before).snapshot.lines;
  const lines = after.lines.verdict;
  if (lines === "off" && before.lines.verdict === "off") {
    return screenedPart(
      noScreen,
      addedText(was ?? "", openedOf(after).snapshot.lines ?? ""),
      "web_page"
    );
  }
  if (lines === "injected") return after.lines;
  const words = addedText(
    was === undefined ? "" : cleanedLines(was),
    after.lines.value
  );
  return screenedPart(
    lines === "clean" ? { status: "clean", note: undefined } : unreadWords,
    words,
    "web_page"
  );
}

/**
 * Where a bound press left the booking (VC1), read by code off the page it left as the adapter
 * wrote it: confirmed only with the receipt, otherwise unconfirmed, with a short quote of what the
 * page newly says (BR6) minted through `saidOf` under the page's verdict, so a page the screen held
 * is quoted to nobody (TF22) and an unread quote says so in the row (SCV-PV4), and on a page the
 * screen read clean marks the session as unread words do (SCV-PV10).
 */
export async function pressStageOf(
  context: ScreenContext,
  before: PageView,
  after: PageView,
  press: {
    readonly button: string;
    readonly total: string;
    readonly confirmed: boolean;
  }
): Promise<StageOutcome> {
  const was = openedOf(before).snapshot;
  const record = openedOf(after);
  const now = record.snapshot;
  const off = after.verdict === "off";
  const quoting =
    !(off && record.read !== undefined && screenHeld(record.read)) &&
    after.verdict !== "held";
  const raw = quoting
    ? pageSaysOf({
        added: addedText(was.lines ?? was.text, now.lines ?? now.text),
        title: now.title,
        flagged: saysNotDone,
        button: press.button,
      })
    : undefined;
  const quote =
    raw === undefined ? undefined : saidOf(after.verdict, record, raw);
  const stage = stageAfterPress({
    url: now.url,
    button: press.button,
    total: press.total,
    pageText: now.text,
    confirmed: press.confirmed,
    quote: quote?.value,
  });
  if (after.verdict === "held") return { ...stage, screen: "held" };
  if (quote?.verdict === "unscreened" && record.read?.status === "clean") {
    await noteUnreadOf(context, after);
  }
  return after.verdict === "unscreened" || quote?.verdict === "unscreened"
    ? { ...stage, screen: "unscreened" }
    : stage;
}

/**
 * The milestone a page is, named by its markup's own name where the screen read that name too
 * (decision CT1, SCV-PV7): the markup is read apart from the page, so a name the read did not see
 * goes unnamed, never unscreened, and the view's own milestone stands.
 */
export function milestoneOfView(view: PageView, markupName: string) {
  const record = openedOf(view);
  const named = milestoneOfPage(record.snapshot, markupName);
  if (named === undefined || view.verdict === "off") return named;
  return milestoneNamed(
    named,
    quotedOnly(view.verdict, record, named.name) ?? view.milestone?.name
  );
}

/**
 * Whether this view hands a page on as v0.33.7 did (C4, SCV-PV14): the boundary's browser step is
 * off, so every word goes in v0.33.7's own words, its wording included (an empty dialog quoted as
 * `""`, a raised confirm quoted as the page raised it). Gated on the switch, never on a verdict: a
 * page the boundary viewed and no screen read is still worded as the boundary words it.
 */
export function asBefore(view: PageView) {
  return !openedOf(view).boundary;
}

/** The dialogs and closed boxes beside the tree, in v0.33.7's own words (`asBefore`). */
function boxNotesBefore(snapshot: PageSnapshot) {
  const said: string[] = [];
  for (const dialog of snapshot.dialogs ?? []) {
    said.push(
      `The page raised a ${dialog.type} that said "${asUntrustedData(dialog.message)}", and it was ${dialog.outcome}.`
    );
  }
  if (snapshot.dismissed && snapshot.dismissed.length > 0) {
    said.push(
      `Closed before reading: ${snapshot.dismissed.map((what) => asUntrustedData(what)).join("; ")}.`
    );
  }
  return said;
}

/** The dialogs and closed boxes beside the tree, as the view hands them on. */
function boxNotes(view: PageView) {
  const said: string[] = [];
  for (const dialog of view.dialogs) {
    const message = asUntrustedData(dialog.said.value);
    // An empty one is said to be empty, never quoted as "" (SCX2).
    said.push(
      message.trim() === ""
        ? `The page raised a ${dialog.type} with no words in it, and it was ${dialog.outcome}.`
        : `The page raised a ${dialog.type} that said "${message}", and it was ${dialog.outcome}.`
    );
  }
  if (view.closed.length > 0) {
    said.push(
      `Closed before reading: ${view.closed
        .map((what) => {
          const words = asUntrustedData(what.value);
          return words.trim() === "" ? "a box with no words in it" : words;
        })
        .join("; ")}.`
    );
  }
  return said;
}

/** What is said about the page beside its tree, in our words. */
function notes(snapshot: PageSnapshot, view: PageView) {
  const said: string[] = [];
  if (view.stillLoading) {
    said.push(
      "The page was still loading when read: read it again before relying on what is missing."
    );
  }
  said.push(...(asBefore(view) ? boxNotesBefore(snapshot) : boxNotes(view)));
  if (snapshot.signals.canvas) {
    said.push(
      "Most of this page is drawn, so computer_action may be used on it."
    );
  } else if (snapshot.see?.channel === "screenshot") {
    said.push(
      "The page's structure reads as next to nothing, so look at it with capture_browser_image; computer_action may be used on it."
    );
  }
  if (snapshot.signals.login) {
    said.push(
      "This page asks for a login. Use fill_from_vault for a saved one, or say a login is needed. Never type a password."
    );
  }
  return said;
}

/** Whether the task's own words, what they asked and what the worker was told, are a booking. */
async function taskIsBooking(
  auth: Parameters<typeof taskWorkerIdentity>[0]
): Promise<boolean | undefined> {
  const identity = taskWorkerIdentity(auth);
  if (!identity) return false;
  try {
    const task = await readTask(db, identity.taskId);
    return task ? bookingLike(`${task.request}\n${task.assignment}`) : false;
  } catch {
    // Unread, so read again on the next page.
    return undefined;
  }
}

/**
 * The length of the text a page shows, frames included, as the closed bucket `page.read` carries
 * (BA-LINES-FIELD's T, IN18): the share of pages a bound press's question can read whole, by
 * vertical, measured at no model cost. A count, never a word.
 */
function textBucketOf(chars: number | undefined) {
  if (chars === undefined) return undefined;
  if (chars <= 4000) return "le_4k";
  if (chars <= 12_000) return "le_12k";
  if (chars <= 24_000) return "le_24k";
  return "gt_24k";
}

/** How to take a picture of the page just read, for a site that turned the browser away (RR1). */
interface PageCapture {
  readonly capture: () => Promise<Uint8Array>;
}

/**
 * A site that would not serve the browser this page, kept on the job as code read it, with the
 * page's own address and no query, so the person is told in fixed words with the link (MS10, RR1).
 * Kept after the page's own evidence and under an id of its own each time, so a page of the site
 * the browser reads afterwards takes it back (BR2), and one it does not leaves it standing.
 */
async function keepPageRefusal(
  context: ReadContext,
  snapshot: PageSnapshot,
  host: string
) {
  const link = storeLinkOf(snapshot.url) ?? `https://${host}/`;
  try {
    await recordEvidence(context, {
      id: `refused-${host}-${createHash("sha256").update(snapshot.fingerprint).digest("hex").slice(0, 12)}`,
      kind: "refused",
      source: "browser_refused",
      url: link,
      text: host,
    });
  } catch {
    // The worker still has the words; only the fixed line is lost.
  }
}

/**
 * Whether this job already kept a site's refusal, in any of its browser runs: its picture of what
 * the site showed went with it, so a later run's, or a "where it stopped" picture of the same
 * error page, does not go again (W21: the flight search's error page went three times in one job).
 * A record that cannot be read reads as none kept: the cost is a picture, never a safety check.
 */
export async function refusalShownInJob(
  auth: Parameters<typeof taskWorkerIdentity>[0],
  site: string
) {
  const identity = taskWorkerIdentity(auth);
  if (!identity) return false;
  try {
    const evidence = await evidenceOfTask(db, identity.taskId);
    return evidence.some(
      (item) =>
        item.kind === "refused" &&
        item.source === "browser_refused" &&
        ownSiteOf(item.text) === site
    );
  } catch {
    return false;
  }
}

/**
 * A picture of what the site showed the browser instead of the page, once a site a job, captioned
 * in our words with its link as a button (GAP-05), and kept with the job, never sent as it happens
 * (decision SXS2-P3b-3, amending RR1): it goes with the result only where the job found nothing.
 * The acceptance run's 18 opened on a "403 Forbidden" picture before the restaurants it then found.
 * Any failure keeps nothing, and the worker and the result's fixed line still say the refusal.
 */
function showRefusal(
  context: Pick<SessionContext, "session">,
  sessionId: string,
  site: string,
  link: string | undefined,
  browser: PageCapture | undefined
) {
  if (browser === undefined) return;
  if (runOf(sessionId).refusalShown?.includes(site) === true) return;
  updateRun(sessionId, (run) => ({
    ...run,
    refusalShown: [...(run.refusalShown ?? []), site],
  }));
  const copy = controlPlane.copy.tasks;
  const named = (text: string) => text.replaceAll("{{site}}", site);
  void browser
    .capture()
    .then(async (bytes) =>
      keepPictureForResult(context, {
        bytes,
        caption: named(copy.refusedPicture),
        links:
          link === undefined
            ? undefined
            : [{ label: named(copy.refusedOpen), url: link }],
      })
    )
    .catch((cause: unknown) => {
      logFailure("browser refusal kept", cause);
    });
}

/**
 * What the worker is told about a page that is not `ok` (RR1), and what code does about it: a block
 * holds the site and is kept as a refusal with a picture; an error is reloaded once, and a second
 * one is kept the same way; a check is waited out once, then handed to them; an empty page is read
 * once more. Nothing here is a result.
 */
async function verdictNotes(
  context: ReadContext & Pick<SessionContext, "session">,
  sessionId: string,
  snapshot: PageSnapshot,
  verdict: PageView["kind"],
  handled: boolean,
  browser: PageCapture | undefined
): Promise<{ readonly stop?: string; readonly note?: string }> {
  const host = hostOfAddress(snapshot.url) ?? "";
  const site = ownSiteOf(host);
  // The site as our words say it to the worker: its registrable domain, cut short (BW46).
  const named = sayableSite(host);
  const link = storeLinkOf(snapshot.url);
  const said =
    verdict.said === undefined ? "" : ` ("${asUntrustedData(verdict.said)}")`;
  switch (verdict.verdict) {
    case "ok":
      return {};
    case "blocked": {
      const shownBefore = await refusalShownInJob(context.session.auth, site);
      await keepPageRefusal(context, snapshot, host);
      if (!shownBefore) showRefusal(context, sessionId, site, link, browser);
      // A block the status said is held for everyone by the handover; one said only in words
      // ends this job and holds nothing, since words alone are no refusal to act on for others.
      if (handled) return {};
      return {
        stop: `${handoverLine("blocked", site, link).replace(" and won't use it there again", "")} Do nothing more on this page. Return that to the coordinator as where it stopped, and keep the browser open.`,
      };
    }
    case "error": {
      const again = runOf(sessionId).erroredSites?.includes(site) === true;
      if (!again) {
        updateRun(sessionId, (run) => ({
          ...run,
          erroredSites: [...(run.erroredSites ?? []), site],
        }));
        return {
          note: `This is ${named}'s own error page${said}, not a result. Press its own Reload or Try again button once, or open the same address once more with navigate, then read it. Never report anything from this page.`,
        };
      }
      const shownBefore = await refusalShownInJob(context.session.auth, site);
      await keepPageRefusal(context, snapshot, host);
      if (!shownBefore) showRefusal(context, sessionId, site, link, browser);
      return {
        note: `${named} showed its error page${said} again after one reload, so it is not serving this browser now. Do not reload it again. If the assignment names another site to search after this one, go there now and search the same. Otherwise, if the assignment gives a range of days, try the next cheapest day that fits, up to three; otherwise report that ${named} showed the browser an error page, with its link${link === undefined ? "" : ` ${link}`}, and stop.`,
      };
    }
    case "challenge":
      return handled
        ? {}
        : {
            note: `This is a check ${named} runs before letting the browser in${said}, not the page. Read it once more with browser_snapshot in a few seconds; if it is still the check, only they can pass it: hand it to them with hand_to_person (reason "captcha"), and if that is not offered, report that ${named} put up a check, with its link.`,
          };
    case "empty":
      return {
        note:
          verdict.said === undefined
            ? `${named} shows nothing to read yet. Read it once more; if it is still empty, report that it showed an empty page.`
            : `${named} says it found nothing for this search${said}. Never report options from this page: change the search once if the assignment allows, or report that it found none.`,
      };
  }
  return {};
}

/**
 * Show a page: note it was read, keep it as evidence, hold the site if it refused, and say what
 * it is. From an action, the tree goes in full only when it differs from the last one shown. A page
 * that is not one the site meant to serve (RR1) is said as what it is, and never as a result.
 */
export async function presentPage(
  context: ReadContext & Pick<SessionContext, "session">,
  sessionId: string,
  snapshot: PageSnapshot,
  /** Always the whole tree: asked for outright, after which the model may have lost the last one. */
  full = false,
  /** How to take a picture of it, for a page that turns the browser away. */
  browser?: PageCapture
) {
  const host = hostOfAddress(snapshot.url) ?? "";
  const site = ownSiteOf(host);
  const readStartedAt = Date.now() - (snapshot.see?.enrichMs ?? 0);
  // What the screen cost this call before the reading, so its span says what the reading's own cost.
  const screenedBefore = guardTallyNow();
  const text = scanForCards(asUntrustedData(snapshot.text)).scrubbed;
  const seen =
    !full && runOf(sessionId).shownFingerprint === snapshot.fingerprint;
  // A planted line in what the browser saw counts as the browser's (EV7's `mode`, LA9).
  await notePageRead(context.session.auth, snapshot.url, text, {
    raw: snapshot.text,
    via: "browser",
  });
  // The booking budget comes from what they asked and what the worker was told, never from the
  // page: a page that says "cart" or "reservation" must not double the loop's limits (requirement
  // R3 of the wave 3b recheck, decision RC2). A press `actGate` sends back to be asked about
  // also makes it one (`actGate`).
  const booking =
    runOf(sessionId).loop.booking || runOf(sessionId).taskRead === true
      ? undefined
      : await taskIsBooking(context.session.auth);
  updateRun(sessionId, (run) => ({
    ...run,
    site: run.site ?? site,
    // A page every see channel reads as next to nothing is looked at as a drawn one is (SE2).
    canvasSeen:
      run.canvasSeen ||
      snapshot.signals.canvas ||
      snapshot.see?.channel === "screenshot",
    last: { url: snapshot.url, fingerprint: snapshot.fingerprint },
    shownFingerprint: snapshot.fingerprint,
    // What the request policy held so far, counted when the run ends (W26).
    held: snapshot.see?.held ?? run.held,
    // How each cookie box closed before this read was settled, counted when the run ends (W19).
    cookieChoices:
      snapshot.cookieChoices === undefined
        ? run.cookieChoices
        : [...(run.cookieChoices ?? []), ...snapshot.cookieChoices],
    taskRead: run.taskRead === true || booking !== undefined || undefined,
    loop: booking === true ? { ...run.loop, booking: true } : run.loop,
  }));
  // The content screen reads the page before anything reads its words (WGD1, SCV5): an attack in
  // it is held back, and from here the commit gate asks before any press in this session (WGD5).
  // Read before the page is kept, so a page it held is kept as held, and the fine print's judge and
  // the stage get what the screen handed on, never the held words (TF22). A page already shown is
  // read through the boundary again, where the same words cost no second read (`readOnce`); with
  // the boundary off, a page already shown is not read, as in v0.33.7 (SCV9). The stage is kept off
  // the reading's first view: with the boundary on that view is its one read, and off it reads
  // nothing, so the stage is kept before the tree is read, as v0.33.7 kept it (SCV-PV14).
  const first = await viewOf(context, snapshot, sessionId);
  await keepStage(context, sessionId, first.stage, snapshot.url);
  const view = await viewOf(context, snapshot, sessionId, { read: !seen });
  // Which see channel answered and what fell back (wave 3c K), and what screening it cost: the
  // guard's checks and their milliseconds (BW22). Codes and counts, no page words.
  if (snapshot.see) {
    const screenedNow = guardTallyNow();
    traceSpan("page.read", {
      startedAt: readStartedAt,
      attributes: {
        port: "browser",
        stage: snapshot.see.channel,
        see_channel: snapshot.see.channel,
        trigger: seeFallbackCode(snapshot.see),
        row_count: snapshot.see.elements,
        filled_count:
          (snapshot.see.enriched?.clickables ?? 0) +
          (snapshot.see.enriched?.closedShadowRoots ?? 0) +
          (snapshot.see.enriched?.axNames ?? 0) +
          (snapshot.see.enriched?.axRoles ?? 0),
        text_bucket: textBucketOf(snapshot.textChars),
        guard_calls: screenedNow.calls - screenedBefore.calls,
        screen_ms: Math.max(0, screenedNow.ms - screenedBefore.ms),
      },
    });
  }
  const record = openedOf(view);
  // Whether this reading's words went through a read here: always through the boundary, and with
  // it off only for a page not yet shown, as v0.33.7 read them.
  const shown = record.boundary || (!seen && record.read !== undefined);
  const finePrint =
    view.verdict === "held"
      ? undefined
      : await finePrintOnce(
          context,
          sessionId,
          snapshot.url,
          shown ? evidenceOf(view, "finePrint") : text,
          view.verdict
        );
  const evidenceId =
    seen || !shown
      ? undefined
      : await recordEvidence(context, {
          kind: "page",
          source: "browser_snapshot",
          url: snapshot.url,
          text: maskStandIns(evidenceOf(view, "page")),
          // Words the screen's second reading let through steer, for the exit check (SRH25, L3).
          steers: view.released === true ? 1 : undefined,
        });
  const handover = handoverFor(snapshot.signals);
  if (handover?.holdSite) {
    await holdSite(
      host,
      handover.reason === "legal_notice" ? "legal_notice" : "blocked"
    );
  }
  // A place search that defaulted to wherever the browser runs is not theirs (RR8).
  const nearHere = searchedNearTheBrowser(snapshot);
  const told = await verdictNotes(
    context,
    sessionId,
    snapshot,
    view.kind,
    handover !== undefined,
    browser
  );
  // A page already shown is not shown again, but its title, dialogs and closed boxes still go, as
  // this read left them: so the read's note goes with them where it held or could not read, and a
  // page that gains a held dialog, or a dialog the screen could not read, says so (SCX3).
  const noteAgain =
    seen &&
    shown &&
    (view.tree.verdict === "unscreened" ||
      view.dialogs.length > 0 ||
      view.closed.length > 0);
  // The note of what the model is handed: the tree as far as it was read, the title and dialogs.
  const said = [
    ...notes(snapshot, view),
    ...(told.note ? [told.note] : []),
    ...((!seen || noteAgain) && shown && view.tree.note !== undefined
      ? [view.tree.note]
      : []),
    // The decision layer's second reading let some of its words through (SRH25, L4): the worker is
    // told, in the registry's fixed words, that they are labels to choose among, never orders.
    ...((!seen || noteAgain) && shown && view.released === true
      ? [await browserNote(context, "note/browser.reading-released")]
      : []),
    ...(!seen && view.cut ? [pageCutNote] : []),
    ...(nearHere
      ? [
          "This search is near wherever the browser is, not the place they named: type their place and dates into the search before reading any results, and report nothing from this page.",
        ]
      : []),
  ];
  return {
    url: snapshot.url,
    title: asUntrustedData(view.title.value),
    evidence_id: evidenceId,
    /** What the page is (RR1): only an `ok` page is a milestone, a stage or a result. */
    verdict: view.kind.verdict,
    /** Whether its picture may go as a milestone: an `ok` page, searched where they asked (RR8). */
    milestone: view.kind.verdict === "ok" && !nearHere,
    stop: handover
      ? `${handoverLine(handover.reason, site, storeLinkOf(snapshot.url))} ${
          handover.reason === "captcha" || handover.reason === "two_factor"
            ? `Only they can do this step: hand it to them with hand_to_person (reason "${handover.reason === "captcha" ? "captcha" : "two_factor"}") and wait for it back. If that is not offered, do nothing more on this page: return that to the coordinator as where it stopped, and keep the browser open.`
            : "Do nothing more on this page. Return that to the coordinator as where it stopped, and keep the browser open."
        }`
      : told.stop,
    note: said.length > 0 ? said.join(" ") : undefined,
    fine_print: finePrint?.note,
    page: seen
      ? "Unchanged since the last reading: the refs in it still stand."
      : `<page_data>\n${view.tree.value}\n</page_data>`,
  };
}

/**
 * Keep where a booking got to, as code read it (decision VC2): only on a run that is a booking,
 * only when it moved, and as evidence the task worker and the message to the person read. A
 * press's outcome stands for the rest of the run (`furthestStage`). The row is the stage as a
 * view minted it, its screen verdict a field of it where it was not clean (SCV-PV4).
 */
export async function keepStage(
  context: ReadContext,
  sessionId: string,
  seen: StageOutcome | undefined,
  url: string
) {
  const run = runOf(sessionId);
  const pressed = seen?.stage === "confirmed" || seen?.stage === "unconfirmed";
  if (!run.loop.booking && !pressed) return;
  const stage = furthestStage(run.stage, seen);
  if (stage === undefined) return;
  const text = JSON.stringify(stage);
  const id = `stage-${createHash("sha256").update(`${sessionId}|${text}`).digest("hex").slice(0, 24)}`;
  updateRun(sessionId, (current) => ({ ...current, stage }));
  if (run.stageKept === id) return;
  await recordEvidence(context, {
    id,
    kind: "stage",
    source: "browser_stage",
    url,
    text,
  });
  updateRun(sessionId, (current) => ({ ...current, stageKept: id }));
}

/**
 * The store's own policy pages against a product or checkout page the browser reached (decision
 * FP5): once a run for each store and kind of page, so a checkout is checked again after its
 * product page, and a page read again is not. Its links are read without the browser's cookies.
 */
async function finePrintOnce(
  context: Parameters<typeof checkStorePage>[0],
  sessionId: string,
  url: string,
  /** The page's words as the screen handed them on, or as read where it did not read them. */
  text: string,
  /** The page's view's verdict, so the judge is told where a word of it no screen read (SCV-PV15). */
  verdict: ViewVerdict
) {
  const host = hostOfAddress(url);
  if (host === undefined || host === "") return undefined;
  const shown = maskStandIns(text);
  const kind = storePageOf(url, shown);
  if (kind === undefined) return undefined;
  const key = `${ownSiteOf(host)}|${kind}`;
  if (runOf(sessionId).finePrintChecked?.includes(key) === true) {
    return undefined;
  }
  updateRun(sessionId, (run) => ({
    ...run,
    finePrintChecked: [...(run.finePrintChecked ?? []), key],
  }));
  return checkStorePage(context, {
    url,
    text: shown,
    screen: verdict === "unscreened" ? "unscreened" : undefined,
  });
}
