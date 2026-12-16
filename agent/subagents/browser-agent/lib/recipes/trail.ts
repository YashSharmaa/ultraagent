/**
 * What a browser run did, step by step, for a recipe to be made from once it is confirmed (wave
 * 3c M, decision REC2). `browser_act` and `site_recipe` add to it; `site_recipe` saves from it.
 * It lives in the worker's session state beside the run. What was typed is never kept here: only
 * digests of its words under a key of this trail's own, so a label or a path that holds any of
 * them can be told apart and kept out of a recipe. The session's own tool calls already hold the
 * words themselves, so the key here exposes nothing new, and it goes with the trail.
 */
import { createHash, randomBytes } from "node:crypto";
import { defineState } from "eve/context";
import { nthOf, pathOf } from "@core/browser/recipes/record";
import type { TrailStep } from "@core/browser/recipes/record";
import type { Verification } from "@core/browser/steps";
import type {
  ElementTarget,
  PageAction,
  PageSnapshot,
} from "@core/ports/browser";

interface Trail {
  /** Where the run was when it first acted. */
  readonly start: string;
  readonly steps: readonly TrailStep[];
  /** This trail's own key for the digests. */
  readonly key: string;
  /** Keyed digests of each word typed or chosen this run, three letters or more. */
  readonly typed: readonly string[];
}

const trails = defineState<Record<string, Trail>>(
  "worker.browser.recipe-trails",
  () => ({})
);

/** The most steps a trail keeps: a recipe holds 40, and dead ends are left out of it. */
const trailMax = 80;

/** The words of a value or a label, as they are compared: lower case, three letters or more. */
function wordsOf(text: string) {
  const lower = text.toLowerCase().normalize("NFKC");
  return [
    ...new Set([lower.trim(), ...lower.split(/[\s,;:/()[\]"'|<>]+/u)]),
  ].filter((word) => word.length >= 3);
}

const digestOf = (key: string, word: string) =>
  createHash("sha256").update(key).update(word).digest("hex").slice(0, 32);

/** The run's trail, or none yet. */
export function trailOf(sessionId: string): Trail | undefined {
  return trails.get()[sessionId];
}

/** Whether some text holds a word typed or chosen in this run. */
export function leaksFor(sessionId: string) {
  const trail = trailOf(sessionId);
  if (!trail) return () => false;
  const typed = new Set(trail.typed);
  return (text: string) =>
    wordsOf(text).some((word) => typed.has(digestOf(trail.key, word)));
}

function append(
  sessionId: string,
  start: string,
  step: TrailStep,
  typed: string | undefined
) {
  trails.update((current) => {
    const was = current[sessionId];
    const key = was?.key ?? randomBytes(32).toString("hex");
    const words =
      typed === undefined
        ? []
        : wordsOf(typed).map((word) => digestOf(key, word));
    return {
      ...current,
      [sessionId]: {
        start: was?.start ?? start,
        key,
        steps: [...(was?.steps ?? []), step].slice(-trailMax),
        typed: [...new Set([...(was?.typed ?? []), ...words])],
      },
    };
  });
}

/** One step `browser_act` took and checked, as a recipe can use it. Scroll and find_text are not. */
export function noteActed(
  sessionId: string,
  input: {
    readonly action: PageAction;
    readonly before: PageSnapshot;
    readonly after: PageSnapshot;
    readonly target: ElementTarget | null;
    readonly verification: Verification | undefined;
    readonly navigated: boolean;
    readonly commit: boolean;
    readonly receipt: boolean;
    readonly personal?: TrailStep["personal"];
  }
) {
  const { action, before, after, target } = input;
  if (action.type === "scroll" || action.type === "find_text") return;
  const ref = "ref" in action ? action.ref : undefined;
  const element =
    ref === undefined
      ? undefined
      : before.elements.find((one) => one.ref === ref);
  const common = {
    commit: input.commit,
    receipt: input.receipt,
    verification: input.verification,
    navigated: input.navigated,
    afterPath: pathOf(after.url),
  };
  const located =
    ref === undefined
      ? {}
      : {
          role: element?.role ?? target?.role,
          name: element?.name ?? target?.name,
          nth: nthOf(before.elements, ref),
          secret: target?.secret === true || element?.secret === true,
        };
  const typed =
    action.type === "fill"
      ? action.text
      : action.type === "select"
        ? action.option
        : undefined;
  append(
    sessionId,
    before.url,
    {
      action: action.type,
      ...located,
      ...common,
      personal: input.personal,
      key: action.type === "press" ? action.key : undefined,
      checked: action.type === "check" ? action.checked : undefined,
      to: action.type === "navigate" ? action.url : undefined,
    },
    typed
  );
}

/** One step a replay ran and checked, so a save after it holds the whole route. */
export function noteReplayed(
  sessionId: string,
  start: string,
  step: TrailStep
) {
  append(sessionId, start, step, undefined);
}

/** What a replay's slots were given, before it runs: those are words typed in this run too. */
export function noteTyped(
  sessionId: string,
  start: string,
  values: readonly string[]
) {
  trails.update((current) => {
    const was = current[sessionId];
    const key = was?.key ?? randomBytes(32).toString("hex");
    const words = values.flatMap(wordsOf).map((word) => digestOf(key, word));
    return {
      ...current,
      [sessionId]: {
        start: was?.start ?? start,
        key,
        steps: was?.steps ?? [],
        typed: [...new Set([...(was?.typed ?? []), ...words])],
      },
    };
  });
}

/** A saved recipe is the run's route now: what comes after starts a new trail from here. */
export function clearTrail(sessionId: string) {
  trails.update((current) => {
    const { [sessionId]: _done, ...rest } = current;
    return rest;
  });
}
