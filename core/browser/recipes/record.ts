/**
 * What a run did, step by step, as a recipe can be made from it (decision REC2). A step is kept
 * by what it acted on (its role, its label and which of its like it was), never by its ref, and
 * by what was typed only as a slot. A recipe is made only from a confirmed run: a booking or a
 * purchase only once its one press was asked about, made and seen through (a receipt), anything
 * else only when its last step was confirmed. Anything in it that could be the person, a label
 * or a path holding what they typed, an email or a phone number, refuses the whole recipe rather
 * than keeping part of them.
 */
import type { PersonalKind, Verification } from "../steps";
import {
  maskedLabel,
  maxRecipeSteps,
  idFreePath,
  recipeVersion,
  valueLike,
} from "./recipe";
import type { Locator, Recipe, RecipeSlot, RecipeStep } from "./recipe";

/** One action of a run, as it is remembered for a recipe. What was typed is never here. */
export interface TrailStep {
  readonly action:
    | "click"
    | "fill"
    | "select"
    | "check"
    | "press"
    | "navigate"
    | "back";
  /** What it acted on, read off the page before the action. */
  readonly role?: string | undefined;
  readonly name?: string | undefined;
  readonly nth?: number | undefined;
  /** For a fill: which of their details it was, if one. */
  readonly personal?: PersonalKind | undefined;
  /** It acted on a field that takes a password, a card or a code. Such a run makes no recipe. */
  readonly secret?: boolean | undefined;
  readonly key?: string | undefined;
  readonly checked?: boolean | undefined;
  /** For navigate: the address's origin and path. */
  readonly to?: string | undefined;
  /** It was a press that commits them, asked about and bound. */
  readonly commit: boolean;
  /** That press was seen through: the page showed what it was for. */
  readonly receipt: boolean;
  readonly verification?: Verification | undefined;
  readonly navigated: boolean;
  /** The address's path afterwards. */
  readonly afterPath: string;
}

/** Which of the elements with this role and label the one at `ref` is, in page order. */
export function nthOf(
  elements: readonly {
    readonly ref: string;
    readonly role: string;
    readonly name: string;
  }[],
  ref: string
) {
  const found = elements.find((element) => element.ref === ref);
  if (!found) return 0;
  const alike = elements.filter(
    (element) => element.role === found.role && element.name === found.name
  );
  return Math.max(
    0,
    alike.findIndex((element) => element.ref === ref)
  );
}

/** An origin and a path, with no query and no fragment. Undefined for what is not an address. */
export function addressWithoutQuery(address: string) {
  const match = /^(https?:\/\/[^/?#]+)(\/[^?#]*)?/iu.exec(address.trim());
  if (!match) return undefined;
  return `${(match[1] ?? "").toLowerCase()}${match[2] ?? "/"}`;
}

/** The path of an address, with no query. */
export function pathOf(address: string) {
  const match = /^https?:\/\/[^/?#]+(\/[^?#]*)?/iu.exec(address.trim());
  return match?.[1] ?? "/";
}

/** An email or a phone number, or a long run of digits such as an account or booking number. */
const lookslikeSomeone =
  /[^\s@]+@[^\s@]+\.[^\s@]+|\+?\d[\d\s().-]{7,}\d|\d{6,}/u;

/** A slot's name from a field's label: "Party size" is `party_size`. */
function slugOf(label: string, fallback: string) {
  const slug = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .replace(/^(\d)/u, "n$1")
    .slice(0, 32);
  return /^[a-z]/u.test(slug) ? slug : fallback;
}

export type CompileRefusal =
  | "too_short"
  | "not_confirmed"
  | "no_receipt"
  | "secret_field"
  | "personal_value"
  | "too_long"
  | "not_an_address";

/**
 * A recipe from what a run did, or why none can be made. `leaks` says whether some text holds any
 * of what was typed this run; the caller holds that, so this never sees a value.
 */
export function compileRecipe(
  trail: readonly TrailStep[],
  options: {
    readonly site: string;
    readonly flow: string;
    /** Where the run started. */
    readonly start: string;
    /** A booking or a purchase: it needs a receipt. */
    readonly booking: boolean;
    readonly leaks: (text: string) => boolean;
  }
): { readonly recipe: Recipe } | { readonly refused: CompileRefusal } {
  const start = addressWithoutQuery(options.start);
  if (start === undefined) return { refused: "not_an_address" };
  // What did nothing is no part of the route. A recipe ends at its first press that commits.
  const done = trail.filter((step) => step.verification !== "refuted");
  const firstCommit = done.findIndex((step) => step.commit);
  const kept = firstCommit === -1 ? done : done.slice(0, firstCommit + 1);
  if (kept.length < 2) return { refused: "too_short" };
  if (kept.length > maxRecipeSteps) return { refused: "too_long" };
  if (kept.some((step) => step.secret === true)) {
    return { refused: "secret_field" };
  }
  const last = kept.at(-1);
  if (firstCommit !== -1 && last?.receipt !== true) {
    return { refused: "no_receipt" };
  }
  if (options.booking && firstCommit === -1) return { refused: "no_receipt" };
  if (firstCommit === -1 && last?.verification !== "confirmed") {
    return { refused: "not_confirmed" };
  }

  const slots: RecipeSlot[] = [];
  const slotFor = (
    label: string,
    fallback: string,
    slot: Omit<RecipeSlot, "name">
  ) => {
    const base = slugOf(label, fallback);
    let name = base;
    for (let at = 2; slots.some((taken) => taken.name === name); at += 1) {
      name = `${base}_${String(at)}`;
    }
    slots.push({ name, ...slot });
    return name;
  };
  const someone = (text: string) =>
    lookslikeSomeone.test(text) || options.leaks(text);
  if (someone(start)) return { refused: "personal_value" };

  const steps: RecipeStep[] = [];
  for (const step of kept) {
    const afterPath = idFreePath(step.afterPath);
    if (someone(afterPath)) return { refused: "personal_value" };
    const expect = { navigates: step.navigated, path: afterPath };
    if (step.action === "back") {
      steps.push({ kind: "back", expect });
      continue;
    }
    if (step.action === "navigate") {
      const to = addressWithoutQuery(step.to ?? "");
      if (to === undefined) return { refused: "not_an_address" };
      if (someone(to)) return { refused: "personal_value" };
      steps.push({ kind: "navigate", to, expect });
      continue;
    }
    const role = (step.role ?? "").slice(0, 40) || "other";
    const label = (step.name ?? "").replace(/\s+/gu, " ").trim().slice(0, 200);
    const nth = Math.min(50, Math.max(0, step.nth ?? 0));
    if (step.action === "fill" || step.action === "select") {
      if (someone(label)) return { refused: "personal_value" };
      const at: Locator = { role, name: label, nth };
      const slot = slotFor(label, "value", {
        hint: label.slice(0, 120) || "a value",
        personal: step.personal,
      });
      steps.push({ kind: step.action, at, slot, expect });
      continue;
    }
    // A label shaped like a value, a time or a date, is what this run chose: a slot. So is one
    // that holds what they typed, such as a suggestion picked after typing a city, whose hint
    // then says nothing of it. A press that commits keeps its label, or it is no recipe.
    let at: Locator;
    if (someone(label)) {
      if (step.commit) return { refused: "personal_value" };
      const slot = slotFor("", "choice", {
        hint: `a ${role} named with something typed before it`,
      });
      at = { role, slot, nth: 0 };
    } else if (valueLike(label) && !step.commit) {
      const slot = slotFor("", "choice", {
        hint: `a ${role} labelled like "${maskedLabel(label)}"`,
      });
      at = { role, slot, nth: 0 };
    } else {
      at = { role, name: label, nth };
    }
    if (step.action === "check") {
      steps.push({
        kind: "check",
        at,
        checked: step.checked ?? true,
        expect,
      });
    } else if (step.action === "press") {
      steps.push({
        kind: "press",
        at,
        key: step.key ?? "Enter",
        commit: step.commit,
        expect,
      });
    } else {
      steps.push({ kind: "click", at, commit: step.commit, expect });
    }
  }
  if (slots.length > 16) return { refused: "too_long" };
  return {
    recipe: {
      version: recipeVersion,
      site: options.site,
      flow: options.flow,
      start,
      steps,
      slots,
    },
  };
}
