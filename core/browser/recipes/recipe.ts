/**
 * A per-site recipe (wave 3c M, decisions REC1 to REC6): the steps of one flow on one site that a
 * confirmed run took, kept as data and replayed with no model in the loop. It holds the site's
 * structure and nothing of the person: every value typed or chosen, and every label shaped like a
 * value (a time, a date, a count), is a slot that the next run fills from its own task. Each step
 * says how it is checked. A recipe is a shortcut through the model, never through the gates: a
 * press that commits them stops the replay and is asked about as any other press (BW3).
 *
 * The format is versioned, and one this code does not read is refused rather than guessed at:
 * every read runs `recipeSchema`, and a stored value that fails it is no recipe.
 */
import { z } from "zod";

/** The format this code writes and reads. */
export const recipeVersion = 1;

/** A recipe whose replay fails this many times in a row is stale, and the run explores instead. */
export const staleAfterFailures = 2;

/** The most steps one recipe keeps, and the most slots. */
export const maxRecipeSteps = 40;
const maxSlots = 16;

/** A flow's name: short, plain words joined by underscores, such as `book_table`. */
export const flowPattern = /^[a-z][a-z0-9_]{0,39}$/u;
const slotPattern = /^[a-z][a-z0-9_]{0,39}$/u;

const personalKinds = [
  "name",
  "email",
  "phone",
  "address",
  "birthday",
] as const;

/**
 * Where an element is: its role, its label or the slot that holds its label, and which of the
 * elements with that role and label it is. Never a ref, which means nothing on another page.
 */
const locatorSchema = z
  .strictObject({
    role: z.string().min(1).max(40),
    name: z.string().max(200).optional(),
    slot: z.string().regex(slotPattern).optional(),
    nth: z.number().int().min(0).max(50),
  })
  .refine((at) => (at.name === undefined) !== (at.slot === undefined), {
    message: "A locator has a label or a slot, not both.",
  });
export type Locator = z.infer<typeof locatorSchema>;

/**
 * How a step is checked once it has run. `navigates`: a new document had to load. `path`: the
 * address's path afterwards, with each part that held a digit as `*`. A fill, a select and a
 * check are read back off the element itself.
 */
const expectSchema = z.strictObject({
  navigates: z.boolean(),
  path: z.string().max(300).optional(),
});

const stepSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("click"),
    at: locatorSchema,
    /** It committed them when it was recorded: the replay stops before it, every time. */
    commit: z.boolean(),
    expect: expectSchema,
  }),
  z.strictObject({
    kind: z.literal("fill"),
    at: locatorSchema,
    slot: z.string().regex(slotPattern),
    expect: expectSchema,
  }),
  z.strictObject({
    kind: z.literal("select"),
    at: locatorSchema,
    slot: z.string().regex(slotPattern),
    expect: expectSchema,
  }),
  z.strictObject({
    kind: z.literal("check"),
    at: locatorSchema,
    checked: z.boolean(),
    expect: expectSchema,
  }),
  z.strictObject({
    kind: z.literal("press"),
    at: locatorSchema,
    /** A named key, by its Playwright name, as `browser_act` presses it. */
    key: z.string().min(1).max(40),
    commit: z.boolean(),
    expect: expectSchema,
  }),
  z.strictObject({
    kind: z.literal("navigate"),
    /** The same site's address, its origin and path. A query is never kept. */
    to: z.string().max(500),
    expect: expectSchema,
  }),
  z.strictObject({ kind: z.literal("back"), expect: expectSchema }),
]);
export type RecipeStep = z.infer<typeof stepSchema>;

const slotSchema = z.strictObject({
  name: z.string().regex(slotPattern),
  /** What goes in it, in the site's own words or by its shape: "Party size", "like d:dd pm". */
  hint: z.string().max(120),
  /** One of their details: it goes in only after `share_details` for this site. */
  personal: z.enum(personalKinds).optional(),
});
export type RecipeSlot = z.infer<typeof slotSchema>;

export const recipeSchema = z.strictObject({
  version: z.literal(recipeVersion),
  /** The registrable site, as `siteOf` gives it. */
  site: z.string().min(1).max(253),
  flow: z.string().regex(flowPattern),
  /** Where it starts: an origin and a path, with no query. */
  start: z.string().max(500),
  steps: z.array(stepSchema).min(1).max(maxRecipeSteps),
  slots: z.array(slotSchema).max(maxSlots),
});
export type Recipe = z.infer<typeof recipeSchema>;

/** Each part of a path that holds a digit, as `*`, so an id in it does not make a step fail. */
export function idFreePath(path: string) {
  return path
    .split("/")
    .map((part) => (/\d/u.test(part) ? "*" : part))
    .join("/")
    .slice(0, 300);
}

/** A label shaped like a value, such as a time, a date, a price or a count, is a slot. */
export function valueLike(name: string) {
  return /\d/u.test(name);
}

/** The shape of a label, its digits as `d`, so a hint says what kind of value without the value. */
export function maskedLabel(name: string) {
  return name.replace(/\d/gu, "d").replace(/\s+/gu, " ").trim().slice(0, 60);
}

const plainLabel = (text: string) =>
  text.replace(/\s+/gu, " ").trim().toLowerCase();

/** Labels compared as a person reads them: case and spacing aside. */
export function sameLabel(left: string, right: string) {
  return plainLabel(left) === plainLabel(right);
}
