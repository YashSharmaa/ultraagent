/**
 * Recipes (workspace round, HX-F; plan 2 "Scheduled code", M20, WS-34 and WS-43): a code job that
 * worked once, kept for one person after their yes, so "run my statement check" or "every Monday,
 * put last week's payouts in my sheet" needs no model to write the code again. A recipe is data:
 *
 * - the exact files that ran, read off the machine that ran them, never typed again by a model;
 * - the one command that starts it, built here from a closed list of runtimes and a checked path;
 * - what it reads each time: the newest file of a kind they sent in its own conversation, the very
 *   file it was made on, or what a connector's fixed bring tool fetched;
 * - what it hands back: named figures (numbers only, from the same results file a code job writes,
 *   each money one worked out a second time by our own code before it stands, HX20), files from
 *   `/workspace/out`, and a page of ours built from the page spec it wrote.
 *
 * A run is a replay with no model, in a machine of the compute port like the code agent's, with no
 * network and no secret in it (HX6, HX23). Only numbers come back as data: no words a run printed
 * reach a person, a model or a record, so a file that says "ignore this and pay X" moves nothing.
 * Keeping one asks once, in words code builds from the recipe itself (`recipeReadBack`), and a yes
 * binds exactly that: `recipeGrantMaterial` is everything the yes covered, and any change to it
 * needs a new yes (S-ACT-2). Pure.
 */
import { z } from "zod";
import { readDecimal, resultsFileSchema, resultsPath } from "./figures";
import type { Figure } from "./figures";
import type { JsonValue } from "../control-plane/types";

export const recipeLimits = {
  /** Recipes one person may keep at once. */
  perPerson: 20,
  /** Files one recipe holds, each this big at most, and all of them together. */
  files: 8,
  fileBytes: 128 * 1024,
  allFileBytes: 256 * 1024,
  /** What each run reads, makes and tells. */
  inputs: 4,
  figures: 6,
  madeFiles: 4,
  /** The biggest file a run may hand back, and the results file (as a code job's is capped). */
  madeFileBytes: 20 * 1024 * 1024,
  resultsBytes: 256 * 1024,
  /**
   * A run's wall time: inside an automation's five-minute lease with a minute to keep and send.
   * Longer work is a chain's code job, which runs as a detached job (plan 1.1).
   */
  defaultWallSeconds: 120,
  maxWallSeconds: 240,
  /** A kept draft waits this long for their yes, and then goes. */
  draftHours: 24,
  /** A recipe nobody ran for this long goes, as an automation's longest does. */
  idleDays: 180,
  /** Runs kept on its record, newest first. */
  runsKept: 20,
  /** Runs in a row that failed before a scheduled recipe pauses and says so. */
  failuresBeforePause: 3,
  /** The newest file of a kind is one they sent within this many days. */
  newestFileDays: 30,
} as const;

/** The runtimes a recipe may name. The command is ours; a recipe only names its entry file. */
export const recipeRuntimes = ["python", "node"] as const;
type RecipeRuntime = (typeof recipeRuntimes)[number];

/**
 * A path inside the recipe's folder: lower-case letters, digits, `_`, `-` and `.`, at most three
 * deep, no dot first, so no `..`, no hidden file, no space and nothing a shell reads.
 */
const segment = "[a-z0-9][a-z0-9_.-]{0,62}";
const recipePathPattern = new RegExp(`^${segment}(?:/${segment}){0,2}$`, "u");
const recipePath = z
  .string()
  .regex(recipePathPattern, "A plain relative path, such as main.py.")
  .refine((path) => !path.split("/").some((part) => part.includes("..")), {
    message: "No '..' in a path.",
  });

/** A name a brought-in input takes in `/workspace/in`. */
const inputName = z
  .string()
  .regex(new RegExp(`^${segment}$`, "u"), "A plain file name.");

/** A file a run makes, in `/workspace/out`. */
const outputPath = z
  .string()
  .regex(
    new RegExp(`^out/${segment}$`, "u"),
    "A file directly in out/, such as out/payouts.xlsx."
  );

/** A figure's id in the job's results file (`core/compute/figures.ts`), as the recipe names it. */
const figureName = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u,
    "The figure's id in results.json."
  );

/** The kinds of file a newest-file input may take, by what they are, not what they are called. */
const recipeFileTypes = [
  "pdf",
  "csv",
  "xlsx",
  "xls",
  "docx",
  "pptx",
  "json",
  "txt",
  "jpeg",
  "png",
  "heic",
  "zip",
] as const;
export type RecipeFileType = (typeof recipeFileTypes)[number];

const labelText = z.string().trim().min(1).max(60);

export const recipeInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    /** The newest file of these kinds they sent in this recipe's conversation. */
    kind: z.literal("newest_file"),
    as: inputName,
    types: z.array(z.enum(recipeFileTypes)).min(1).max(6),
    label: labelText,
  }),
  z.strictObject({
    /** The exact file it was made on, by its hash: the same bytes every run. */
    kind: z.literal("same_file"),
    as: inputName,
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    label: labelText,
  }),
  z.strictObject({
    /**
     * What a connector's fixed bring tool fetches (AD9), by the request it takes: checked by that
     * tool when it runs, never fetched here, and never with a key in the machine.
     */
    kind: z.literal("connector"),
    as: inputName,
    request: z.record(z.string(), z.json()),
    label: labelText,
  }),
]);
export type RecipeInput = z.infer<typeof recipeInputSchema>;

export const figureUnits = ["count", "number", "percent", "money"] as const;

const figureSchema = z
  .strictObject({
    name: figureName,
    /** Their words for it, as a line says it: "total spend". */
    label: labelText,
    unit: z.enum(figureUnits),
    /** For money: its currency, and the figure is in major units (48210.5 rupees). */
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .optional(),
  })
  .refine(
    (figure) => (figure.unit === "money") === (figure.currency !== undefined),
    {
      message:
        "A money figure names its currency, and only a money figure does.",
    }
  );
export type RecipeFigure = z.infer<typeof figureSchema>;

export const recipeSpecSchema = z
  .strictObject({
    /** Their name for it, as they will call it: "statement check". */
    name: z.string().trim().min(1).max(60),
    runtime: z.enum(recipeRuntimes),
    /** The file the command starts, one of `files`. */
    entry: recipePath,
    inputs: z.array(recipeInputSchema).max(recipeLimits.inputs).default([]),
    figures: z.array(figureSchema).max(recipeLimits.figures).default([]),
    made: z
      .array(z.strictObject({ path: outputPath, title: labelText }))
      .max(recipeLimits.madeFiles)
      .default([]),
    /** A page spec it writes, built into a page of ours (`core/compute/code-page.ts`). */
    page: z
      .strictObject({
        path: outputPath,
        title: z.string().trim().min(1).max(160),
      })
      .optional(),
    wallSeconds: z
      .number()
      .int()
      .min(5)
      .max(recipeLimits.maxWallSeconds)
      .default(recipeLimits.defaultWallSeconds),
  })
  .refine(
    (spec) => spec.figures.length + spec.made.length + (spec.page ? 1 : 0) > 0,
    {
      message: "A recipe hands back at least one figure, file or page.",
    }
  );
export type RecipeSpec = z.infer<typeof recipeSpecSchema>;
export type RecipeSpecInput = z.input<typeof recipeSpecSchema>;

/** One file of a recipe's code, as it was read off the machine. */
export interface RecipeFile {
  readonly path: string;
  readonly text: string;
}

const recipeFileSchema = z.strictObject({
  path: recipePath,
  text: z.string().max(recipeLimits.fileBytes),
});
export const recipeFilesSchema = z
  .array(recipeFileSchema)
  .min(1)
  .max(recipeLimits.files);

// Checking one before it is kept ----------------------------------------------------------------

export type RecipeProblem =
  | "shape"
  | "entry_missing"
  | "entry_runtime"
  | "path_twice"
  | "too_big"
  | "figure_twice"
  | "input_twice"
  | "made_twice";

/** Bytes of a string as UTF-8, without a Node builtin. */
function utf8Bytes(text: string) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x1_00_00 ? 3 : 4;
  }
  return bytes;
}

const entryEndings: Readonly<Record<RecipeRuntime, readonly string[]>> = {
  python: [".py"],
  node: [".js", ".mjs", ".cjs"],
};

/**
 * Whether a recipe can be kept as it is, checked in code: the entry is one of its files and fits
 * its runtime, nothing is named twice, and its code fits. The problems come back as codes, each
 * with a line a model can act on.
 */
export function checkRecipe(input: {
  readonly spec: RecipeSpecInput;
  readonly files: readonly RecipeFile[];
}):
  | {
      readonly ok: true;
      readonly spec: RecipeSpec;
      readonly files: readonly RecipeFile[];
    }
  | {
      readonly ok: false;
      readonly problems: readonly {
        readonly code: RecipeProblem;
        readonly line: string;
      }[];
    } {
  const parsed = recipeSpecSchema.safeParse(input.spec);
  const files = recipeFilesSchema.safeParse(input.files);
  if (!parsed.success || !files.success) {
    const issues = [
      ...(parsed.success ? [] : parsed.error.issues),
      ...(files.success ? [] : files.error.issues),
    ];
    return {
      ok: false,
      problems: issues.slice(0, 6).map((issue) => ({
        code: "shape" as const,
        line: `${issue.path.join(".") || "recipe"}: ${issue.message}`,
      })),
    };
  }
  const spec = parsed.data;
  const problems: { code: RecipeProblem; line: string }[] = [];
  const paths = files.data.map((file) => file.path);
  if (!paths.includes(spec.entry)) {
    problems.push({
      code: "entry_missing",
      line: `The entry ${spec.entry} is not one of the files kept.`,
    });
  }
  if (
    !entryEndings[spec.runtime].some((ending) => spec.entry.endsWith(ending))
  ) {
    problems.push({
      code: "entry_runtime",
      line: `A ${spec.runtime} recipe starts a file ending in ${entryEndings[spec.runtime].join(" or ")}.`,
    });
  }
  if (new Set(paths).size !== paths.length) {
    problems.push({ code: "path_twice", line: "A file is named twice." });
  }
  const total = files.data.reduce((sum, file) => sum + utf8Bytes(file.text), 0);
  if (
    total > recipeLimits.allFileBytes ||
    files.data.some((file) => utf8Bytes(file.text) > recipeLimits.fileBytes)
  ) {
    problems.push({
      code: "too_big",
      line: `A recipe's code is at most ${String(recipeLimits.fileBytes / 1024)} KiB a file and ${String(recipeLimits.allFileBytes / 1024)} KiB in all.`,
    });
  }
  const figures = spec.figures.map((figure) => figure.name);
  if (new Set(figures).size !== figures.length) {
    problems.push({ code: "figure_twice", line: "A figure is named twice." });
  }
  const inputs = spec.inputs.map((each) => each.as);
  if (new Set(inputs).size !== inputs.length) {
    problems.push({
      code: "input_twice",
      line: "Two inputs take the same name.",
    });
  }
  const made = [
    ...spec.made.map((each) => each.path),
    ...(spec.page ? [spec.page.path] : []),
  ];
  if (new Set(made).size !== made.length) {
    problems.push({ code: "made_twice", line: "Two outputs share a path." });
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, spec, files: files.data };
}

// Running one -----------------------------------------------------------------------------------

/**
 * Where a run's parts live in the machine. Its figures go to the same results file a code job's do
 * (`resultsPath`), so the code that worked once in a job writes the same file as a recipe.
 */
export const recipeFolders = {
  code: "/workspace/recipe",
  in: "/workspace/in",
  out: "/workspace/out",
  results: resultsPath,
} as const;

const commandOf: Readonly<Record<RecipeRuntime, string>> = {
  // -E: no PYTHON* variables. -s: no user site. -B: no .pyc beside the code. The script's own
  // folder stays first on the path, so a recipe of several files imports its own.
  python: "python3 -E -s -B",
  node: "node",
};

/**
 * The one command a run starts, in the recipe's folder. The entry has passed `recipePath`, so it
 * holds no space and nothing a shell reads, and the runtime is from a closed list: nothing a model
 * wrote reaches the command line but a checked path.
 */
export function recipeCommand(spec: Pick<RecipeSpec, "runtime" | "entry">) {
  if (!recipePathPattern.test(spec.entry) || spec.entry.includes("..")) {
    throw new Error("A recipe's entry is not a plain path.");
  }
  return {
    command: `${commandOf[spec.runtime]} ${spec.entry}`,
    workingDirectory: recipeFolders.code,
  };
}

/** One figure a recipe named, as its run's results file wrote it, read exactly. */
export interface ReadFigure {
  readonly name: string;
  /** The value, from its exact decimal. */
  readonly value: number;
  /** As the results file wrote it, for the recompute. */
  readonly figure: Figure;
  /**
   * A money or health figure stands only once our own code has worked it out a second time from
   * the table it names and got the same (HX20, S-INJ-3): the recipe calls it money, or the results
   * file calls it money or health.
   */
  readonly mustRecompute: boolean;
}

/**
 * The figures a run's results file holds, only those the recipe named, in its order, each read as
 * an exact decimal. Anything else in the file is dropped unread. A file not in the job's shape is
 * `bad_results`, and a named figure it lacks or cannot read as a number is `figure_missing`.
 */
export function figuresOfResults(
  spec: Pick<RecipeSpec, "figures">,
  /** The results file's words, as the machine held them. */
  text: string
):
  | { readonly ok: true; readonly figures: readonly ReadFigure[] }
  | { readonly ok: false; readonly failure: "bad_results" | "figure_missing" } {
  const parsed = jsonText.pipe(resultsFileSchema).safeParse(text);
  if (!parsed.success) return { ok: false, failure: "bad_results" };
  const figures: ReadFigure[] = [];
  for (const named of spec.figures) {
    const figure = parsed.data.figures.find((each) => each.id === named.name);
    const decimal =
      figure === undefined ? undefined : readDecimal(figure.value);
    if (figure === undefined || decimal === undefined) {
      return { ok: false, failure: "figure_missing" };
    }
    figures.push({
      name: named.name,
      value: Number(decimal.scaled) / 1_000_000,
      figure,
      mustRecompute:
        named.unit === "money" ||
        figure.kind === "money" ||
        figure.kind === "health",
    });
  }
  return { ok: true, figures };
}

/** JSON's words, read as a JSON value, or an issue: never a throw. */
const jsonText = z.string().transform((text, issue) => {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    issue.addIssue({ code: "custom", message: "not JSON" });
    return z.NEVER;
  }
});

/** Why a run did not hand back what it should, from a closed list: never words a run printed. */
export const recipeRunFailures = [
  "runner_unavailable",
  "input_missing",
  "input_refused",
  "timeout",
  "exit_nonzero",
  "no_results",
  "bad_results",
  "figure_missing",
  "made_missing",
  "made_refused",
  "page_refused",
  "unexpected",
] as const;
export type RecipeRunFailure = (typeof recipeRunFailures)[number];

// Saying it -------------------------------------------------------------------------------------

/** Words a recipe's lines are built from, from `core/compute/copy.ts` or config. */
export interface RecipeWords {
  readonly readBackHead: string;
  readonly readBackReads: string;
  readonly readBackNothingIn: string;
  readonly readBackRuns: string;
  readonly readBackMakes: string;
  readonly readBackPage: string;
  readonly readBackTells: string;
  readonly readBackNever: string;
  readonly readBackTime: string;
  readonly inputNewest: string;
  readonly inputSame: string;
  readonly inputConnector: string;
}

function fillIn(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, key: string) => values[key] ?? whole
  );
}

function listOf(items: readonly string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

const runtimeName: Readonly<Record<RecipeRuntime, string>> = {
  python: "Python",
  node: "JavaScript",
};

const fileTypeName: Readonly<Record<RecipeFileType, string>> = {
  pdf: "PDF",
  csv: "CSV",
  xlsx: "Excel",
  xls: "Excel",
  docx: "Word",
  pptx: "PowerPoint",
  json: "JSON",
  txt: "text",
  jpeg: "photo",
  png: "picture",
  heic: "photo",
  zip: "zip",
};

function inputLine(input: RecipeInput, words: RecipeWords) {
  switch (input.kind) {
    case "newest_file":
      return fillIn(words.inputNewest, {
        label: input.label,
        types: listOf([
          ...new Set(input.types.map((type) => fileTypeName[type])),
        ]),
      });
    case "same_file":
      return fillIn(words.inputSame, { label: input.label });
    default:
      return fillIn(words.inputConnector, { label: input.label });
  }
}

/**
 * Everything a yes to keeping it is a yes to, in fixed words code builds from the recipe: what it
 * reads, that it runs offline, what it makes, what it tells, that it never acts, and how long a run
 * may take. The same words come back from the draft and are shown in the approval, and `execute`
 * refuses a yes to any other words.
 */
export function recipeReadBack(spec: RecipeSpec, words: RecipeWords) {
  const lines = [fillIn(words.readBackHead, { name: spec.name })];
  lines.push(
    spec.inputs.length === 0
      ? words.readBackNothingIn
      : fillIn(words.readBackReads, {
          what: listOf(spec.inputs.map((each) => inputLine(each, words))),
        })
  );
  lines.push(
    fillIn(words.readBackRuns, { runtime: runtimeName[spec.runtime] })
  );
  if (spec.made.length > 0) {
    lines.push(
      fillIn(words.readBackMakes, {
        what: listOf(spec.made.map((each) => each.title)),
      })
    );
  }
  if (spec.page) {
    lines.push(fillIn(words.readBackPage, { title: spec.page.title }));
  }
  if (spec.figures.length > 0) {
    lines.push(
      fillIn(words.readBackTells, {
        what: listOf(spec.figures.map((each) => each.label)),
      })
    );
  }
  lines.push(words.readBackNever);
  lines.push(fillIn(words.readBackTime, { seconds: String(spec.wallSeconds) }));
  return lines.join("\n");
}

/**
 * Everything a yes binds, as one canonical string: the spec, every file's path and code. The caller
 * hashes it (the database layer has the hash; core has no Node builtin), and a run checks that
 * hash against the one their yes was given to before anything starts.
 */
export function recipeGrantMaterial(
  spec: RecipeSpec,
  files: readonly RecipeFile[]
) {
  const ordered = [...files].toSorted((one, other) =>
    one.path < other.path ? -1 : 1
  );
  return canonicalJson({
    v: 1,
    spec,
    files: ordered.map((file) => [file.path, file.text] as const),
  });
}

/**
 * JSON with every object's keys in one sorted order at every depth, so the same recipe is always
 * the same string whatever order its keys were stored in (a database's JSON reorders them). The
 * first pass only collects every key; the second writes keys in that sorted order.
 */
function canonicalJson(value: GrantMaterial) {
  const keys = new Set<string>();
  JSON.stringify(value, (key: string, each: JsonValue) => {
    keys.add(key);
    return each;
  });
  return JSON.stringify(value, [...keys].toSorted());
}

/** What a yes binds, before it is written out. */
interface GrantMaterial {
  readonly v: 1;
  readonly spec: RecipeSpec;
  readonly files: readonly (readonly [string, string])[];
}

/** A number with its thousands grouped, at so many places: "48,210.50". */
function grouped(amount: number, digits: number) {
  const fixed = Math.abs(amount).toFixed(digits);
  const [whole = "0", part] = fixed.split(".");
  const withCommas = whole.replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ",");
  return `${amount < 0 ? "-" : ""}${withCommas}${part === undefined ? "" : `.${part}`}`;
}

/** Grouped digits as India writes them, by lakh and crore: "335,932.36" as "3,35,932.36" (9B). */
function inLakhs(digits: string) {
  const [whole = "", part] = digits.replaceAll(",", "").split(".");
  const head = whole.slice(0, -3);
  const lakhs =
    head === ""
      ? whole
      : `${head.replaceAll(/\B(?=(\d{2})+(?!\d))/gu, ",")},${whole.slice(-3)}`;
  return part === undefined ? lakhs : `${lakhs}.${part}`;
}

/** A figure as a line says it: "₹48,210.50", "3.2%", "41". Locale-free, so a test reads it. */
export function figureShown(
  figure: Pick<RecipeFigure, "unit" | "currency">,
  value: number
) {
  switch (figure.unit) {
    case "count":
      return grouped(Math.round(value), 0);
    case "percent":
      return `${grouped(value, Math.abs(value) < 10 ? 1 : 0)}%`;
    case "money": {
      const symbol =
        figure.currency === "INR"
          ? "₹"
          : figure.currency === "USD"
            ? "$"
            : figure.currency === "AUD"
              ? "A$"
              : figure.currency === "EUR"
                ? "€"
                : figure.currency === "GBP"
                  ? "£"
                  : `${figure.currency ?? ""} `;
      const cents = Math.abs(value % 1) > 1e-9;
      const digits = grouped(Math.abs(value), cents ? 2 : 0);
      return `${value < 0 ? "-" : ""}${symbol}${figure.currency === "INR" ? inLakhs(digits) : digits}`;
    }
    default:
      return grouped(value, Number.isInteger(value) ? 0 : 2);
  }
}

/** Their figures, as one line: "total spend ₹48,210.50, fees 3.2%". */
export function figuresLine(
  spec: Pick<RecipeSpec, "figures">,
  figures: Readonly<Record<string, number>>
) {
  return spec.figures
    .flatMap((figure) => {
      const value = figures[figure.name];
      return value === undefined
        ? []
        : [`${figure.label} ${figureShown(figure, value)}`];
    })
    .join(", ");
}

/** Their name for a recipe, as it is matched: case and spaces do not matter. */
export function recipeNameKey(name: string) {
  return name.trim().toLowerCase().replaceAll(/\s+/gu, " ");
}
