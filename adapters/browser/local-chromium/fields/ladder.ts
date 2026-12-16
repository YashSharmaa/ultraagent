/**
 * The field ladder (BW27), as the press ladder is for presses: a fill, a choice or a tick goes in
 * by the gentlest way that works, each way tried at most once, and each ending in a read-back by
 * code that the field now holds what was asked, never a model's word for it.
 *
 * - `direct`: the field's own fill, select or check, as before.
 * - `pressed`: one press on the field through the press ladder (so never through what covers it),
 *   then the text typed as keys into the field that press focused, for a box that is no native
 *   field or one that takes text only once pressed; for a checkbox drawn over a hidden one, one
 *   press on the box a person presses for it.
 * - `listed`: a list opened by one press on its face and the option pressed, found by its words in
 *   the page by code; or a hidden native select's option chosen as a person's choice is.
 * - `dated`: a day asked as `YYYY-MM-DD` set in a native date field, typed in the format the field
 *   names, or walked to on its calendar, month by month, and its day pressed (BW29).
 *
 * A field no way can reach says why as a code, by what the page shows (`BrowserFieldError`): it
 * is never a bare five-second timeout again. After typing into a field that suggests, the
 * suggestions that appeared come back as refs, and where exactly one of them is the asked text by
 * code (the same airport code, the same exact name) it is pressed, as a select's option is (BW28).
 */
import { errors } from "playwright-core";
import type { Frame, JSHandle, Locator, Page } from "playwright-core";
import { z } from "zod";
import {
  BrowserFieldError,
  BrowserFocusMovedError,
  BrowserOptionMissingError,
  maxSuggestions,
} from "@core/ports/browser";
import type { FieldBlock, FieldRung } from "@core/ports/browser";
import { inPage, matchOption, refAttribute } from "@core/ports/browser-page";
import { dayOfIso, formatDay, holdsDay } from "./dates";
import {
  calendarStep,
  checkStandIn,
  chooseHiddenOption,
  fieldHolds,
  fieldState,
  focusedField,
  keyGuard,
  suggestionsOf,
} from "./programs";
import type { FieldState, KeyGuard, KeyGuardRead } from "./programs";

/** What the ladder needs of the browser it works in, for one ref's frame. */
export interface FieldDeps {
  readonly frame: Frame;
  readonly page: Page;
  /** The ref's frame prefix (`f2:`), or none for the page itself. */
  readonly prefix: string;
  /** One press up the press ladder: true where it may have landed. Never sent twice. */
  readonly press: (ref: string) => Promise<boolean>;
  /** The page's own settle after an action of the ladder's. */
  readonly settle: () => Promise<void>;
  /** How long one direct way waits for its field to be ready. */
  readonly waitMs: number;
  /** How long a field that suggests is given for its suggestions to show, at most. */
  readonly suggestWaitMs: number;
  /** Whether this text holds a detail of theirs the browser keeps sealed (their name, an email). */
  readonly keptDetail: (text: string) => boolean;
  /** Whether this page's site has moved focus away from a field while it was typed into (BW38). */
  readonly movesFocus: () => boolean;
  /** Notes that this page's site moved focus away from a field while it was typed into. */
  readonly movedFocus: () => void;
}

/** What a fill made of its field. */
export interface Filled {
  readonly rung?: FieldRung | undefined;
  /** The ref the text went into, where a press moved it into a field of its own. */
  readonly into: string;
  readonly suggestions?: readonly string[] | undefined;
  readonly chose?: string | undefined;
}

/** How long a field that is not shown or still moving is given to settle: short, never five seconds. */
const settleFieldMs = 1500;
const pollMs = 150;
/** The most months a calendar is walked for one day: two years either way. */
const mostMonths = 24;

const selectorOf = (ref: string) => `[${refAttribute}="${ref}"]`;

const stateWire: z.ZodType<FieldState> = z.object({
  found: z.boolean(),
  kind: z
    .enum(["input", "select", "editable", "opener", "checkable", "other"])
    .optional(),
  block: z
    .enum([
      "hidden",
      "disabled",
      "read_only",
      "covered",
      "unstable",
      "not_a_field",
    ])
    .optional(),
  suggests: z.boolean().optional(),
  nativeDate: z.boolean().optional(),
  dateFormat: z.string().max(40).optional(),
  dateWords: z.boolean().optional(),
  secret: z.boolean().optional(),
});
const holdsWire = z.object({
  found: z.boolean(),
  value: z.string().optional(),
  checked: z.boolean().optional(),
  secret: z.boolean().optional(),
});
const focusWire = z.object({
  ref: z.string().optional(),
  secret: z.boolean().optional(),
});
const suggestionWire = z.object({
  found: z.array(
    z.object({ ref: z.string(), label: z.string(), leaves: z.boolean() })
  ),
});
const calendarWire = z.object({
  day: z.string().optional(),
  dayOff: z.boolean().optional(),
  move: z.string().optional(),
  direction: z.enum(["next", "back"]).optional(),
});
const optionWire = z.object({
  match: z.string().optional(),
  optionRef: z.string().optional(),
  choices: z.array(z.string()),
});
const hiddenOptionWire = z.object({
  chose: z.boolean(),
  holds: z.string().optional(),
});
const standInWire = z.object({ ref: z.string().optional() });
const guardWire: z.ZodType<KeyGuardRead> = z.object({
  onField: z.boolean(),
  turned: z.number(),
  undone: z.number().optional(),
  left: z.number().optional(),
});

async function run<T>(
  deps: FieldDeps,
  source: string,
  schema: z.ZodType<T>
): Promise<T> {
  return schema.parse(await deps.frame.evaluate(source));
}

const stateOf = (deps: FieldDeps, ref: string) =>
  run(deps, inPage(fieldState, { ref }), stateWire);

const holdsOf = (deps: FieldDeps, ref: string) =>
  run(deps, inPage(fieldHolds, { ref }), holdsWire).catch(() => ({
    found: false,
  }));

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Words as a field shows them: one form of each letter, one space, no case. */
function plainWords(text: string) {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}

/** The same, with the marks a field adds as it formats a value taken out. */
function bareWords(text: string) {
  return plainWords(text).replace(/[\s\-().,/]+/gu, "");
}

/** The same words, by case, spacing and the marks a field adds as it formats them. */
export function sameValue(shown: string, asked: string) {
  return (
    plainWords(shown) === plainWords(asked) ||
    bareWords(shown) === bareWords(asked)
  );
}

/**
 * Whether a suggestion's words are the asked text by code (BW28): the same words, or the same
 * words up to the place or the detail after them ("Delhi" for "Delhi, India"), or an airport's or
 * a station's three-letter code, asked in capitals, standing alone in it ("DEL" in "Delhi (DEL)").
 */
export function suggestionMatches(label: string, asked: string) {
  const want = plainWords(asked);
  if (want === "") return false;
  const shown = plainWords(label);
  if (shown === want) return true;
  const head = shown.split(/\s*(?:,|\(|\s-\s|–|—|\|)\s*/u)[0] ?? "";
  if (head === want) return true;
  // A code is asked as codes are written, in capitals: "Syd" is the start of a name, not SYD.
  if (/^[A-Z]{3}$/u.test(asked.trim())) {
    const code = asked.trim();
    return new RegExp(`(?<![A-Za-z])${code}(?![A-Za-z])`, "u").test(
      label.normalize("NFKC")
    );
  }
  return false;
}

/**
 * Whether a suggestion names the asked text at all: a code asked in capitals standing alone in it,
 * or the asked words anywhere in it. A suggestion is chosen by code only where it is the one that
 * matches and the one that names the text at all, so a row such as "Delhi – hotels (Ad)" beside
 * "New Delhi, India (DEL)" is left to the worker (cold check of BW28).
 */
export function suggestionNames(label: string, asked: string) {
  const want = plainWords(asked);
  if (want === "") return false;
  if (/^[A-Z]{3}$/u.test(asked.trim())) {
    return new RegExp(`(?<![A-Za-z])${asked.trim()}(?![A-Za-z])`, "u").test(
      label.normalize("NFKC")
    );
  }
  return plainWords(label).includes(want);
}

/** A field not shown or still moving, given a short while to settle, read again. */
async function settledState(deps: FieldDeps, ref: string) {
  let state = await stateOf(deps, ref);
  const until = Date.now() + settleFieldMs;
  while (
    state.found &&
    (state.block === "hidden" || state.block === "unstable") &&
    Date.now() < until
  ) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Polling one field, a moment apart.
    await pause(pollMs);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    state = await stateOf(deps, ref);
  }
  return state;
}

/** Why a field took nothing, by what the page shows now, where a direct way's wait ran out. */
async function blockAfterTimeout(
  deps: FieldDeps,
  ref: string
): Promise<FieldBlock> {
  const state = await stateOf(deps, ref).catch((): FieldState => ({
    found: false,
  }));
  if (!state.found) return "detached";
  return state.block ?? "unstable";
}

/** A driver's wait that ran out, as the field's own coded block; anything else as it was. */
export async function coded(
  deps: FieldDeps,
  ref: string,
  cause: unknown
): Promise<never> {
  if (cause instanceof errors.TimeoutError) {
    throw new BrowserFieldError(await blockAfterTimeout(deps, ref));
  }
  throw cause;
}

async function took(deps: FieldDeps, ref: string, text: string) {
  const holds = await holdsOf(deps, ref);
  if (!holds.found) return false;
  if ("secret" in holds && holds.secret === true) return true;
  return "value" in holds && holds.value !== undefined
    ? sameValue(holds.value, text)
    : false;
}

/**
 * The text as keys into one field, each key watched in its own wake (BW38). Before the first key
 * every frame of the page is armed (`keyGuard`): text input that would land anywhere but the named
 * field is turned away, which the browser lets a page's listener do, so a key whose own keydown
 * moves focus (to another field, or into another site's frame) puts nothing there. After each key,
 * where focus is is read: moved, or input turned away, and the one character is taken out of
 * exactly the field that took it if a page's listener ran first and it landed all the same, the
 * named field is put back to what it held before the first key (BW44: the fill is refused, so none
 * of the keys already typed stays), this page's site is noted as one that moves focus, and the fill
 * is refused with `focus_moved`. No key goes after it. Each frame's guard is held by its handle,
 * its state in its own closure, never on the page (BW44).
 */
async function typeKeys(
  deps: FieldDeps,
  into: string,
  text: string,
  first?: string
) {
  const frames = deps.page.frames();
  const unread: KeyGuardRead = { onField: false, turned: 0 };
  // Each frame's guard, held by its handle alone: the page holds no way to it (BW44).
  const guards = new Map<Frame, JSHandle<KeyGuard> | undefined>(
    await Promise.all(
      frames.map(
        async (frame) =>
          [
            frame,
            await frame
              .evaluateHandle<KeyGuard>(
                inPage(keyGuard, {
                  ref: frame === deps.frame ? into : undefined,
                })
              )
              .catch(() => undefined),
          ] as const
      )
    )
  );
  const ask = async (
    frame: Frame,
    asked: (guard: KeyGuard, char: string) => KeyGuardRead,
    char = ""
  ): Promise<KeyGuardRead> => {
    const guard = guards.get(frame);
    if (guard === undefined) return unread;
    return guard
      .evaluate(asked, char)
      .then((read) => guardWire.parse(read))
      .catch(() => unread);
  };
  const read = (frame: Frame) => ask(frame, (guard) => guard.read());
  // Undo in every frame armed: one key's character out of the field that took it, and the named
  // field back to what it held before the first key (BW44).
  const moved = async (char: string | undefined) => {
    await Promise.all(
      [...guards.keys()].map((frame) =>
        ask(frame, (guard, key) => guard.undo(key), char ?? "")
      )
    );
    deps.movedFocus();
    return new BrowserFocusMovedError();
  };
  try {
    if (!(await read(deps.frame)).onField) {
      throw await moved(undefined);
    }
    if (first !== undefined) {
      await deps.page.keyboard.press(first);
      const now = await read(deps.frame);
      if (!now.onField || now.turned > 0) throw await moved(undefined);
    }
    for (const key of text) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One key at a time, read in its wake.
      await deps.page.keyboard.type(key, { delay: 20 });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const now = await read(deps.frame);
      if (!now.onField || now.turned > 0) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Once, and the keys end here.
        throw await moved(key);
      }
    }
  } finally {
    await Promise.all(
      [...guards.keys()].map((frame) => ask(frame, (guard) => guard.end()))
    );
    await Promise.all(
      [...guards.values()].map((guard) =>
        guard === undefined
          ? Promise.resolve()
          : guard.dispose().catch(() => undefined)
      )
    );
  }
}

/** One press on the field, then the text as keys into whatever field that press focused. */
async function pressAndType(
  deps: FieldDeps,
  ref: string,
  text: string
): Promise<string> {
  if (!(await deps.press(ref))) {
    const after = await stateOf(deps, ref);
    throw new BrowserFieldError(
      after.found ? (after.block ?? "covered") : "detached"
    );
  }
  await deps.settle();
  const into = await run(
    deps,
    inPage(focusedField, { prefix: deps.prefix }),
    focusWire
  );
  // Never a key into a secret field, whatever the press focused.
  if (into.secret === true) throw new BrowserFocusMovedError();
  if (into.ref === undefined) {
    const after = await stateOf(deps, ref);
    throw new BrowserFieldError(
      after.block === "read_only" ? "read_only" : "not_a_field"
    );
  }
  // Enter in a one-line field can submit its form: a line break is never a key there, whatever
  // field was named (the worker's own check reads the named field, not this one).
  if (/[\r\n]/u.test(text)) {
    const oneLine = await deps.frame
      .locator(selectorOf(into.ref))
      .evaluate((node) => node instanceof HTMLInputElement)
      .catch(() => true);
    if (oneLine) throw new BrowserFieldError("not_set");
  }
  // Each key only while focus is still on that field, read in each key's own wake (BW38).
  await typeKeys(deps, into.ref, text, "ControlOrMeta+A");
  return into.ref;
}

/** Watch for suggestions: what was already shown is marked before typing. */
async function markShown(deps: FieldDeps, ref: string) {
  await run(
    deps,
    inPage(suggestionsOf, {
      ref,
      phase: "mark",
      prefix: deps.prefix,
      most: maxSuggestions,
    }),
    suggestionWire
  ).catch(() => undefined);
}

/**
 * The suggestions a field drew after typing, waited for while the field suggests or turned the
 * browser's own suggestions off, up to `suggestWaitMs` and no longer once the same list shows twice.
 */
async function suggestionsAfter(deps: FieldDeps, ref: string, waits: boolean) {
  const find = () =>
    run(
      deps,
      inPage(suggestionsOf, {
        ref,
        phase: "find",
        prefix: deps.prefix,
        most: maxSuggestions,
      }),
      suggestionWire
    ).catch(() => ({ found: [] }));
  let found = (await find()).found;
  if (!waits) return found;
  const until = Date.now() + deps.suggestWaitMs;
  let last = "";
  while (Date.now() < until) {
    const now = found.map(({ ref: one }) => one).join(",");
    if (found.length > 0 && now === last) break;
    last = now;
    // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting a moment for a list that loads late.
    await pause(pollMs);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    found = (await find()).found;
  }
  return found;
}

/**
 * A field's own markup says it turns the browser's suggestions off, as a site that draws its own
 * does.
 */
async function drawsItsOwn(field: Locator) {
  return field
    .evaluate(
      (node) =>
        node instanceof HTMLInputElement &&
        (node.getAttribute("autocomplete") ?? "").toLowerCase() === "off"
    )
    .catch(() => false);
}

/** A date asked for, set as the field takes dates: natively, in its format, or on its calendar. */
async function fillDay(
  deps: FieldDeps,
  ref: string,
  iso: string,
  state: FieldState
): Promise<Filled | undefined> {
  const field = deps.frame.locator(selectorOf(ref));
  if (state.nativeDate === true && state.block === undefined) {
    await field
      .fill(iso, { timeout: deps.waitMs })
      .catch((cause: unknown) => coded(deps, ref, cause));
    if (await took(deps, ref, iso)) return { rung: "dated", into: ref };
    throw new BrowserFieldError("not_set");
  }
  if (
    state.dateFormat !== undefined &&
    state.kind === "input" &&
    state.block === undefined
  ) {
    const written = formatDay(iso, state.dateFormat);
    if (written !== undefined) {
      await field
        .fill(written, { timeout: deps.waitMs })
        .catch((cause: unknown) => coded(deps, ref, cause));
      const holds = await holdsOf(deps, ref);
      if (
        "value" in holds &&
        holdsDay(holds.value ?? "", iso, state.dateFormat)
      )
        return { rung: "dated", into: ref };
    }
  }
  // A calendar: one already open, or the one a press on the field opens. Only for a field that is a
  // date's by what it is or says: a plain field's text that looks like a date is typed, and no
  // calendar elsewhere on the page is walked or pressed for it (cold check of BW29).
  const calendarField =
    state.block === "read_only" ||
    state.kind === "opener" ||
    state.dateWords === true;
  if (!calendarField) return undefined;
  const step = () =>
    run(deps, inPage(calendarStep, { iso, prefix: deps.prefix }), calendarWire);
  let at = await step();
  if (at.day === undefined && at.direction === undefined) {
    if (
      state.block === "covered" ||
      state.block === "disabled" ||
      state.block === "hidden"
    ) {
      throw new BrowserFieldError(state.block);
    }
    if (!(await deps.press(ref))) throw new BrowserFieldError("covered");
    await deps.settle();
    at = await step();
    if (at.day === undefined && at.direction === undefined) return undefined;
  }
  for (
    let walked = 0;
    at.day === undefined && walked < mostMonths;
    walked += 1
  ) {
    if (at.move === undefined) throw new BrowserFieldError("not_set");
    // oxlint-disable-next-line eslint/no-await-in-loop -- One month at a time, read after each.
    if (!(await deps.press(at.move))) throw new BrowserFieldError("covered");
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await deps.settle();
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    at = await step();
  }
  if (at.day === undefined) throw new BrowserFieldError("not_set");
  if (at.dayOff === true) throw new BrowserFieldError("disabled");
  if (!(await deps.press(at.day))) throw new BrowserFieldError("covered");
  await deps.settle();
  const holds = await holdsOf(deps, ref);
  if ("value" in holds && holdsDay(holds.value ?? "", iso, state.dateFormat)) {
    return { rung: "dated", into: ref };
  }
  throw new BrowserFieldError("not_set");
}

/**
 * Text into a field, up the ladder (BW27), with the suggestions it drew (BW28) and a date set as
 * the field takes dates (BW29). Throws a coded `BrowserFieldError` where no way could act.
 */
export async function fillField(
  deps: FieldDeps,
  ref: string,
  text: string
): Promise<Filled> {
  const field = deps.frame.locator(selectorOf(ref));
  let state = await settledState(deps, ref);
  if (!state.found) throw new BrowserFieldError("detached");
  if (dayOfIso(text) !== undefined && state.secret !== true) {
    const dated = await fillDay(deps, ref, text.trim(), state);
    if (dated) return dated;
  }
  if (
    state.block === "disabled" ||
    state.block === "covered" ||
    state.block === "hidden" ||
    state.block === "unstable" ||
    state.block === "not_a_field"
  ) {
    throw new BrowserFieldError(state.block);
  }
  const ownList = state.suggests === true || (await drawsItsOwn(field));
  // A secret, or a detail of theirs the browser keeps sealed, is never typed by keys into a page
  // whose site has moved focus away from a field while it was typed into (BW38): refused, with no
  // key sent.
  const keysRefused =
    (state.secret === true || deps.keptDetail(text)) && deps.movesFocus();
  await markShown(deps, ref);
  let into = ref;
  let rung: FieldRung | undefined;
  if (
    (state.kind === "input" || state.kind === "editable") &&
    state.block === undefined
  ) {
    try {
      // A field that suggests as it is typed into ignores a value set all at once, so it is typed
      // key by key.
      if (state.suggests === true) {
        if (keysRefused) throw new BrowserFocusMovedError();
        await field.fill("", { timeout: deps.waitMs });
        // Each key read in its own wake, as the pressed way's are (BW38).
        await typeKeys(deps, ref, text);
      } else {
        await field.fill(text, { timeout: deps.waitMs });
      }
      if (await took(deps, ref, text)) rung = "direct";
    } catch (cause) {
      if (!(cause instanceof errors.TimeoutError)) throw cause;
      state = await stateOf(deps, ref);
      if (!state.found) throw new BrowserFieldError("detached");
      if (state.block !== undefined && state.block !== "read_only") {
        throw new BrowserFieldError(state.block);
      }
    }
  }
  // Never keys into a secret field: it takes its value from the vault, or from the person.
  if (rung === undefined && state.secret !== true) {
    if (keysRefused) throw new BrowserFocusMovedError();
    into = await pressAndType(deps, ref, text);
    if (await took(deps, into, text)) rung = "pressed";
  }
  const shown = await suggestionsAfter(deps, into, ownList);
  const suggestions = shown.map(({ ref: one }) => one);
  const matching = shown.filter(
    ({ label, leaves }) => !leaves && suggestionMatches(label, text)
  );
  const naming = shown.filter(({ label }) => suggestionNames(label, text));
  let chose: string | undefined;
  const [only] = matching;
  if (matching.length === 1 && naming.length === 1 && only !== undefined) {
    if (await deps.press(only.ref)) {
      chose = only.ref;
      await deps.settle();
    }
  }
  if (rung === undefined && chose === undefined && suggestions.length === 0) {
    const holds = await holdsOf(deps, into);
    if (!("value" in holds) || (holds.value ?? "").trim() === "") {
      throw new BrowserFieldError("not_set");
    }
  }
  return {
    rung,
    into,
    suggestions: suggestions.length === 0 ? undefined : suggestions,
    chose,
  };
}

/**
 * A choice in a select or a list, up the ladder (BW27): the select's own choice; a hidden native
 * select's option chosen as a person's choice is; a list of the site's own opened by one press on
 * its face and the option pressed. Read back by code each time.
 */
export async function selectField(
  deps: FieldDeps,
  ref: string,
  option: string
): Promise<{ readonly rung: FieldRung; readonly holds?: string | undefined }> {
  const field = deps.frame.locator(selectorOf(ref));
  const state = await settledState(deps, ref);
  if (!state.found) throw new BrowserFieldError("detached");
  if (state.block === "disabled") throw new BrowserFieldError("disabled");
  const matchNow = () =>
    run(deps, inPage(matchOption, { ref, option }), optionWire);
  let choice = await matchNow();
  if (state.kind === "select") {
    if (choice.match === undefined) {
      // Its options show in the reading beside it: a count, never their words (BW34).
      throw new BrowserOptionMissingError(choice.choices.length);
    }
    const { match } = choice;
    if (state.block === undefined) {
      const done = await field
        .selectOption({ label: match }, { timeout: deps.waitMs })
        .then(() => true)
        .catch((cause: unknown) => {
          if (cause instanceof errors.TimeoutError) return false;
          throw cause;
        });
      const holds = await holdsOf(deps, ref);
      if (done && "value" in holds && sameValue(holds.value ?? "", match)) {
        return { rung: "direct", holds: holds.value };
      }
    }
    // A native select a site draws its own face over: its option chosen as a person's choice is.
    const chosen = await run(
      deps,
      inPage(chooseHiddenOption, { ref, option: match }),
      hiddenOptionWire
    );
    if (chosen.chose && sameValue(chosen.holds ?? "", match)) {
      return { rung: "listed", holds: chosen.holds };
    }
    throw new BrowserFieldError(state.block ?? "not_set");
  }
  // A list of the site's own: open it with one press on its face where its options are not shown.
  let opened = false;
  const optionShown = async (optionRef: string | undefined) => {
    if (optionRef === undefined) return false;
    const seen = await stateOf(deps, optionRef).catch(() => undefined);
    return seen?.found === true && seen.block !== "hidden";
  };
  if (!(await optionShown(choice.optionRef))) {
    if (state.block !== undefined && state.block !== "read_only") {
      throw new BrowserFieldError(state.block);
    }
    await markShown(deps, ref);
    if (!(await deps.press(ref))) throw new BrowserFieldError("covered");
    opened = true;
    await deps.settle();
    choice = await matchNow();
    if (!(await optionShown(choice.optionRef))) {
      // A list drawn elsewhere, as a portal at the end of the page: its options by their words.
      const shown = await suggestionsAfter(deps, ref, true);
      const exact = shown.find(({ label }) => sameValue(label, option));
      const partly = shown.filter(({ label }) =>
        label.toLowerCase().includes(option.trim().toLowerCase())
      );
      const pick = exact ?? (partly.length === 1 ? partly[0] : undefined);
      if (pick === undefined || pick.leaves) {
        // Each row is marked as an option in the reading: their refs, never their words (BW34).
        throw new BrowserOptionMissingError(
          shown.length,
          shown.map(({ ref: row }) => row)
        );
      }
      choice = { match: pick.label, optionRef: pick.ref, choices: [] };
    }
  }
  const { match, optionRef } = choice;
  if (match === undefined || optionRef === undefined) {
    throw new BrowserOptionMissingError(choice.choices.length);
  }
  if (!(await deps.press(optionRef))) throw new BrowserFieldError("covered");
  await deps.settle();
  const holds = await holdsOf(deps, ref);
  const shownNow = "value" in holds ? (holds.value ?? "") : "";
  const selected = await deps.frame
    .locator(selectorOf(optionRef))
    .getAttribute("aria-selected", { timeout: 300 })
    .catch(() => null);
  if (
    sameValue(shownNow, match) ||
    shownNow.toLowerCase().includes(match.toLowerCase()) ||
    selected === "true"
  ) {
    return { rung: opened ? "listed" : "direct", holds: shownNow };
  }
  throw new BrowserFieldError("not_set");
}

/**
 * A tick, up the ladder (BW27): the box's own check; else one press on the box a person presses
 * for it, where a site draws its own over a hidden one. Read back by code.
 */
export async function checkField(
  deps: FieldDeps,
  ref: string,
  checked: boolean
): Promise<FieldRung> {
  const field = deps.frame.locator(selectorOf(ref));
  const state = await settledState(deps, ref);
  if (!state.found) throw new BrowserFieldError("detached");
  if (state.block === "disabled") throw new BrowserFieldError("disabled");
  const isNow = async () => {
    const holds = await holdsOf(deps, ref);
    return "checked" in holds && holds.checked === checked;
  };
  if (state.block === undefined) {
    const done = await field
      .setChecked(checked, { timeout: deps.waitMs })
      .then(() => true)
      .catch((cause: unknown) => {
        if (cause instanceof errors.TimeoutError) return false;
        throw cause;
      });
    if (done && (await isNow())) return "direct";
  }
  if (await isNow()) return "direct";
  if (state.block === "covered" || state.block === "unstable") {
    throw new BrowserFieldError(state.block);
  }
  const standIn = await run(
    deps,
    inPage(checkStandIn, { ref, prefix: deps.prefix }),
    standInWire
  );
  if (standIn.ref === undefined) {
    throw new BrowserFieldError(state.block ?? "not_set");
  }
  if (!(await deps.press(standIn.ref))) throw new BrowserFieldError("covered");
  await deps.settle();
  if (await isNow()) return "pressed";
  throw new BrowserFieldError("not_set");
}
