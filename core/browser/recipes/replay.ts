/**
 * A recipe replayed through the browser port, one step at a time, with no model in the loop
 * (decision REC3). Each step finds its element again by role and label, acts once, and is checked
 * before the next: a press must change the page, a step that loaded a page must load one, the path
 * afterwards must be the recorded one, and a field must hold what went in. The first step that is
 * not as recorded stops the replay there, and the run's model takes over from a fresh reading.
 * Nothing is ever tried twice (BW3).
 *
 * A press that commits them is never made here. A step recorded as one, or one the caller's code
 * reads as one on the page as it is now, stops the replay before it, so it is asked about fresh,
 * bound to the site, the label and the total, through the worker's own gate (BW3, REC4). Their
 * details go in only where `share_details` said yes for the site, and a secret field never.
 */
import type {
  ElementTarget,
  PageAction,
  PageSnapshot,
  BrowserPort,
} from "../../ports/browser";
import { PortError } from "../../ports/common";
import type { Ctl } from "../../ports/common";
import { personalKindOf, verify } from "../steps";
import type { PersonalKind } from "../steps";
import { idFreePath, sameLabel } from "./recipe";
import type { Locator, Recipe, RecipeStep } from "./recipe";
import { addressWithoutQuery, nthOf, pathOf } from "./record";
import type { TrailStep } from "./record";

/** What a replay uses of the browser: reading, what a ref is, and one action at a time. */
export type ReplayPort = Pick<BrowserPort, "observe" | "target" | "act">;

/** What the caller decides, by code alone: no model is asked anything during a replay. */
export interface ReplayGuard {
  /** Whether this press, on the element as it is now, commits them. */
  readonly commits: (action: PageAction, target: ElementTarget) => boolean;
  /** Whether this detail of theirs may go into this site now. */
  readonly mayShare: (target: ElementTarget, kind: PersonalKind) => boolean;
  /**
   * The kind of their details a value is, by what the run knows of it, where it may not go to this
   * site whatever the field says (BW55). Left out, a value is read by its field and shape alone.
   */
  readonly detailNotShared?:
    | ((target: ElementTarget, text: string) => PersonalKind | undefined)
    | undefined;
  /** Whether the browser may go to this address: the run's one site, and allowed in the market. */
  readonly mayGo: (address: string) => Promise<boolean>;
  /** Each step once it has run and been checked, for the run's own record. */
  readonly ran?: ((step: TrailStep) => void) | undefined;
}

/** Why a step was not as recorded. Each counts towards the recipe going stale. */
type ReplayFailure =
  | "missing"
  | "covered"
  | "refuted"
  | "missed"
  | "changed"
  | "dialog"
  | "failed";

/** Why the replay would not run a step. None of these is the recipe's fault. */
type ReplayRefusal =
  | "slot_missing"
  | "share_first"
  | "secret_field"
  | "off_site"
  | "line_break";

interface Ran {
  /** Steps run and checked. */
  readonly ran: number;
  readonly page: PageSnapshot;
}

export type ReplayResult =
  | (Ran & { readonly outcome: "done" })
  | (Ran & {
      readonly outcome: "at_commit";
      readonly step: number;
      readonly ref: string;
      readonly action: PageAction;
      readonly target: ElementTarget;
    })
  | (Ran & {
      readonly outcome: "failed";
      readonly step: number;
      readonly cause: ReplayFailure;
    })
  | (Ran & {
      readonly outcome: "refused";
      readonly step: number;
      readonly why: ReplayRefusal;
      readonly slot?: string | undefined;
      readonly kind?: PersonalKind | undefined;
    });

const lineBreak = /[\n\r\v\f\u0085\u2028\u2029]/u;

/** A ref from a find_text line: `[e12]<button>Book`. */
function refOfLine(line: string) {
  return /^\*?\[((?:f\d{1,3}:)?e\d{1,6})\]/u.exec(line)?.[1];
}

type Found =
  | { readonly ref: string; readonly target: ElementTarget }
  | { readonly missing: true }
  | { readonly slot: string };

/** The element a locator names on the page as it is now, by role and label, then by words. */
async function locate(
  port: ReplayPort,
  id: string,
  ctl: Ctl,
  page: PageSnapshot,
  at: Locator,
  values: Readonly<Record<string, string>>
): Promise<Found> {
  const label = at.slot === undefined ? at.name : values[at.slot];
  if (label === undefined || label.trim() === "") {
    return { slot: at.slot ?? "" };
  }
  const alike = page.elements.filter(
    (element) => element.role === at.role && sameLabel(element.name, label)
  );
  let ref = (alike[at.nth] ?? (at.slot === undefined ? undefined : alike[0]))
    ?.ref;
  if (ref === undefined && at.slot !== undefined) {
    // A value they gave in other words than the label: one element that holds it, and only one.
    const holding = page.elements.filter(
      (element) =>
        element.role === at.role &&
        element.name.toLowerCase().includes(label.trim().toLowerCase())
    );
    if (holding.length === 1) ref = holding[0]?.ref;
  }
  if (ref === undefined) {
    // Further down the page than a reading goes: found by its words, never pressing anything.
    const outcome = await port.act(
      id,
      { type: "find_text", text: label.slice(0, 200) },
      ctl
    );
    const matches: string[] = [];
    for (const line of outcome.found ?? []) {
      const found = refOfLine(line);
      if (found !== undefined) matches.push(found);
    }
    /* oxlint-disable eslint/no-await-in-loop -- Each match is read in turn until one is the element. */
    let seen = 0;
    for (const candidate of matches) {
      const target = await port.target(id, { ref: candidate }, ctl);
      if (target && target.role === at.role && sameLabel(target.name, label)) {
        if (seen === (at.slot === undefined ? at.nth : 0)) {
          return { ref: candidate, target };
        }
        seen += 1;
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return { missing: true };
  }
  const target = await port.target(id, { ref }, ctl);
  return target ? { ref, target } : { missing: true };
}

/** The action a step takes on the element found, with the value its slot was given. */
function actionOf(
  step: Exclude<RecipeStep, { kind: "navigate" } | { kind: "back" }>,
  ref: string,
  values: Readonly<Record<string, string>>
): PageAction | { readonly slot: string } {
  switch (step.kind) {
    case "click":
      return { type: "click", ref };
    case "fill": {
      const text = values[step.slot];
      return text === undefined
        ? { slot: step.slot }
        : { type: "fill", ref, text };
    }
    case "select": {
      const option = values[step.slot];
      return option === undefined
        ? { slot: step.slot }
        : { type: "select", ref, option };
    }
    case "check":
      return { type: "check", ref, checked: step.checked };
    case "press":
      return { type: "press", key: step.key, ref };
  }
  return { slot: "" };
}

/** Where a page is, for comparing with what was recorded. */
const recordedPath = (url: string) => idFreePath(pathOf(url));

/** Whether a step that has run left the page where it was recorded to. */
function asRecorded(
  step: RecipeStep,
  beforeUrl: string,
  afterUrl: string,
  navigated: boolean
): ReplayFailure | undefined {
  if (step.expect.navigates && !navigated && afterUrl === beforeUrl) {
    return "missed";
  }
  if (
    step.expect.path !== undefined &&
    recordedPath(afterUrl) !== step.expect.path
  ) {
    return "changed";
  }
  return undefined;
}

/** A confirm the page raised and that was turned down: the worker's own press handles that. */
const confirmTurnedDown = (page: PageSnapshot) =>
  (page.dialogs ?? []).some(
    (dialog) => dialog.type === "confirm" && dialog.outcome === "dismissed"
  );

/**
 * Whether a step is checked against the page as it was just before it. A press that need not load
 * a page is refuted only by comparing the two, and a check reads its box back; a field, a choice
 * or a press that must load a page is checked by what comes back from the act itself.
 */
const needsFreshBefore = (step: RecipeStep) =>
  step.kind === "check" ||
  ((step.kind === "click" || step.kind === "press") && !step.expect.navigates);

/**
 * Replay a recipe on a browser the caller owns. It starts at the recipe's address unless the page
 * is already there, and stops at the first press that commits them, the first step not as
 * recorded, or the first step it may not take.
 */
export async function replayRecipe(input: {
  readonly port: ReplayPort;
  readonly sessionId: string;
  readonly ctl: Ctl;
  readonly recipe: Recipe;
  /** What each slot holds this time, from the run's own task. */
  readonly values: Readonly<Record<string, string>>;
  readonly guard: ReplayGuard;
}): Promise<ReplayResult> {
  const result = await replaySteps(input);
  // A replay that stopped after a field it did not read back reads the page once more, so what
  // the run's model is shown is the page as it is.
  return result.stale
    ? {
        ...result.result,
        page: await input.port.observe(input.sessionId, input.ctl),
      }
    : result.result;
}

async function replaySteps(input: Parameters<typeof replayRecipe>[0]) {
  const { port, sessionId: id, ctl, recipe, values, guard } = input;
  let page = await port.observe(id, ctl);
  let ran = 0;
  /**
   * The reading is from before the last field or choice, on the same document: refs on it still
   * stand, and it is read again before anything that needs the page as it is now.
   */
  let stale = false;
  const ended = (result: ReplayResult) => ({ result, stale });
  const slotOf = (name: string) =>
    recipe.slots.find((slot) => slot.name === name);
  const failed = (step: number, cause: ReplayFailure): ReplayResult => ({
    outcome: "failed",
    step,
    cause,
    ran,
    page,
  });
  const refused = (
    step: number,
    why: ReplayRefusal,
    more: { readonly slot?: string; readonly kind?: PersonalKind } = {}
  ): ReplayResult => ({ outcome: "refused", step, why, ran, page, ...more });

  if (addressWithoutQuery(page.url) !== recipe.start) {
    if (!(await guard.mayGo(recipe.start)))
      return ended(refused(0, "off_site"));
    await port.act(id, { type: "navigate", url: recipe.start }, ctl);
    page = await port.observe(id, ctl);
    if (addressWithoutQuery(page.url) !== recipe.start) {
      return ended(failed(0, "missing"));
    }
  }
  /** Read the page again, when the reading in hand is from before the last field. */
  const readAgain = async () => {
    page = await port.observe(id, ctl);
    stale = false;
    return confirmTurnedDown(page);
  };

  /* oxlint-disable eslint/no-await-in-loop -- Each step is checked on the page the one before it left. */
  for (const [index, step] of recipe.steps.entries()) {
    if (stale && needsFreshBefore(step) && (await readAgain())) {
      return ended(failed(index, "dialog"));
    }
    const before = page;
    if (step.kind === "navigate" || step.kind === "back") {
      if (step.kind === "navigate" && !(await guard.mayGo(step.to))) {
        return ended(refused(index, "off_site"));
      }
      const outcome = await port.act(
        id,
        step.kind === "navigate"
          ? { type: "navigate", url: step.to }
          : { type: "back" },
        ctl
      );
      page = await port.observe(id, ctl);
      stale = false;
      const wrong = asRecorded(step, before.url, page.url, outcome.navigated);
      if (wrong) return ended(failed(index, wrong));
      ran += 1;
      guard.ran?.({
        action: step.kind,
        to: step.kind === "navigate" ? step.to : undefined,
        commit: false,
        receipt: false,
        verification: "confirmed",
        navigated: outcome.navigated,
        afterPath: pathOf(page.url),
      });
      continue;
    }

    let found = await locate(port, id, ctl, page, step.at, values);
    if ("missing" in found && (stale || page.stillLoading === true)) {
      // Read again once: a field may have changed the page, and a reading waits for a page to
      // finish loading.
      if (await readAgain()) return ended(failed(index, "dialog"));
      found = await locate(port, id, ctl, page, step.at, values);
    }
    if ("slot" in found) {
      return ended(refused(index, "slot_missing", { slot: found.slot }));
    }
    if ("missing" in found) return ended(failed(index, "missing"));
    const { ref, target } = found;
    if (target.secret === true) return ended(refused(index, "secret_field"));

    const action = actionOf(step, ref, values);
    if ("slot" in action) {
      return ended(refused(index, "slot_missing", { slot: action.slot }));
    }
    if (action.type === "fill") {
      if (lineBreak.test(action.text))
        return ended(refused(index, "line_break"));
      const kind =
        (step.kind === "fill" ? slotOf(step.slot)?.personal : undefined) ??
        personalKindOf(target.fieldKind, action.text);
      if (kind !== undefined && !guard.mayShare(target, kind)) {
        return ended(refused(index, "share_first", { kind }));
      }
      // A detail of theirs known by its value, whatever the field says (BW55).
      const known = guard.detailNotShared?.(target, action.text);
      if (known !== undefined) {
        return ended(refused(index, "share_first", { kind: known }));
      }
    }
    const pressing = step.kind === "click" || step.kind === "press";
    if (pressing && (step.commit || guard.commits(action, target))) {
      return ended({
        outcome: "at_commit",
        step: index,
        ref,
        action,
        target,
        ran,
        page,
      });
    }
    if (action.type === "click" && target.covered !== undefined) {
      return ended(failed(index, "covered"));
    }

    let outcome;
    try {
      outcome = await port.act(id, action, ctl);
    } catch (cause) {
      // A choice that is not there, or focus that moved: not as recorded. Anything else is the
      // browser's own trouble, and goes up as it is.
      if (
        cause instanceof PortError &&
        /^browser\.(option_missing|focus_moved)$/u.test(cause.code)
      ) {
        return ended(failed(index, "failed"));
      }
      throw cause;
    }
    if (
      (action.type === "fill" || action.type === "select") &&
      !outcome.navigated
    ) {
      // Checked by what the act said the field holds. The page is read before anything needs it.
      stale = true;
    } else {
      page = await port.observe(id, ctl);
      stale = false;
      if (confirmTurnedDown(page)) return ended(failed(index, "dialog"));
    }
    const element = page.elements.find((one) => one.ref === ref);
    if (pressing) {
      const verdict = verify({
        before,
        after: page,
        afterText: page.text,
        navigated: outcome.navigated,
        targetStillThere: element !== undefined && element.disabled !== true,
      });
      if (verdict === "refuted") return ended(failed(index, "refuted"));
    }
    if (action.type === "fill" && outcome.holds !== undefined) {
      return ended(failed(index, "missed"));
    }
    if (
      action.type === "check" &&
      element?.checked !== undefined &&
      element.checked !== action.checked
    ) {
      return ended(failed(index, "missed"));
    }
    const wrong = asRecorded(step, before.url, outcome.url, outcome.navigated);
    if (wrong) return ended(failed(index, wrong));
    ran += 1;
    guard.ran?.({
      action: step.kind,
      role: target.role,
      name: target.name,
      nth: nthOf(before.elements, ref),
      personal: step.kind === "fill" ? slotOf(step.slot)?.personal : undefined,
      key: step.kind === "press" ? step.key : undefined,
      checked: step.kind === "check" ? step.checked : undefined,
      commit: false,
      receipt: false,
      verification: "confirmed",
      navigated: outcome.navigated,
      afterPath: pathOf(outcome.url),
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return ended({ outcome: "done", ran, page });
}
