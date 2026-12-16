/**
 * A dashboard made by code (workspace round, HX-F; plan 2 "Hosted mini apps / dashboards", WS-31):
 * a code job's figures become one of our own hosted pages, never a page the code wrote. The code
 * writes a page spec in our page model to `/workspace/out/page.json`; we read it back through this
 * schema and draw it with our own renderer, which escapes every word and draws every chart from
 * numbers, under the page's one hashed script. So nothing a model or a machine wrote ever runs in
 * anyone's browser (HX16: no active content), and the page is the same kind as `make_page`'s: theirs
 * alone until they share it, its share link revocable, expiring and unguessable (HP6, S-LEAK-4).
 *
 * A code page names no page it read: it draws their own data, so the blocks that take a picture or
 * facts from a page (`cards`, `image`, a `comparison` or `pick` with a `page_url`) are refused, and
 * it lists no web sources. Pure.
 */
import { pageInputSchema, pageProblems } from "../pages/model";
import type { PageInput } from "../pages/model";

/** The blocks a code page may hold: words, tables, charts and figures, nothing read off a page. */
const codePageBlockTypes = [
  "text",
  "list",
  "table",
  "chart",
  "callout",
  "stats",
  "steps",
  "comparison",
  "pick",
  // How to reach a place, its links built by our renderer from its data (HX186).
  "contact",
] as const;

const allowed: ReadonlySet<string> = new Set(codePageBlockTypes);

type CodePageRefusal =
  | "not_json"
  | "shape"
  | "block_type"
  | "names_a_page"
  | "sources"
  | "illustration"
  | "lines_up";

export type CodePageCheck =
  | { readonly ok: true; readonly page: PageInput }
  | {
      readonly ok: false;
      readonly why: CodePageRefusal;
      readonly lines: readonly string[];
    };

/**
 * Whether a page spec a code job wrote can be put up, read in code. `title` is the one the recipe
 * or the job named, so a page cannot retitle itself into something else; `madeFor` is ours.
 */
export function checkCodePage(input: {
  readonly text: string;
  readonly title: string;
  readonly madeFor?: string | undefined;
}): CodePageCheck {
  let raw: unknown;
  try {
    raw = JSON.parse(input.text);
  } catch {
    return {
      ok: false,
      why: "not_json",
      lines: ["The page spec is not JSON."],
    };
  }
  const parsed = pageInputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      why: "shape",
      lines: parsed.error.issues
        .slice(0, 6)
        .map((issue) => `${issue.path.join(".") || "page"}: ${issue.message}`),
    };
  }
  const page = parsed.data;
  const lines: string[] = [];
  let why: CodePageRefusal | undefined;
  for (const [sectionAt, section] of page.sections.entries()) {
    for (const [blockAt, block] of (section.blocks ?? []).entries()) {
      const where = `sections[${String(sectionAt)}].blocks[${String(blockAt)}]`;
      if (!allowed.has(block.type)) {
        why ??= "block_type";
        lines.push(
          `${where} is a ${block.type} block, which a code page cannot hold.`
        );
        continue;
      }
      const namesPage =
        (block.type === "pick" && block.page_url !== undefined) ||
        (block.type === "comparison" &&
          block.options.some((option) => option.page_url !== undefined));
      if (namesPage) {
        why ??= "names_a_page";
        lines.push(
          `${where} names a page_url; a code page draws only its own data.`
        );
      }
    }
  }
  if (page.sources.length > 0) {
    why ??= "sources";
    lines.push(
      "A code page lists no web sources: its numbers are their own files'."
    );
  }
  if (page.illustration !== undefined) {
    why ??= "illustration";
    lines.push("A code page has no generated picture.");
  }
  const problems = pageProblems(page);
  if (problems.length > 0) {
    why ??= "lines_up";
    lines.push(...problems);
  }
  if (why !== undefined) return { ok: false, why, lines: lines.slice(0, 8) };
  return {
    ok: true,
    page: {
      ...page,
      kind: "report",
      title: input.title,
      made_for: input.madeFor,
      sources: [],
      illustration: undefined,
      keep_contact_details: false,
    },
  };
}

/** The page spec's size limit, before it is parsed. */
export const codePageSpecBytes = 512 * 1024;

/** Phone numbers as a person writes them: seven digits or more, with spaces, dots, dashes or brackets. */
const writtenNumber = () =>
  /(?<![\p{L}\p{N}])\+?\(?\d(?:[\s().-]{0,2}\d){6,14}(?!\p{N})/gu;

/** A number's digits with any trunk zero taken off, the way two writings of it compare. */
const comparable = (number: string) =>
  number.replaceAll(/\D/gu, "").replace(/^0+/u, "");

/**
 * Whether a number on a page is one the person gave us themselves (XH3): their verified number, or
 * one written in what they asked, in their own words. The same digits, or one a national writing
 * of the other ("98765 43210" against "+91 98765 43210"), at least 8 digits long. A number read off
 * their files is not one of these: a photo or a sheet can carry anyone's.
 */
export function ownNumberMatcher(input: {
  readonly verified?: string | undefined;
  readonly words?: string | undefined;
}) {
  const own = [
    ...(input.verified === undefined ? [] : [input.verified]),
    ...[...(input.words ?? "").matchAll(writtenNumber())].map(
      ([found]) => found
    ),
  ]
    .map(comparable)
    .filter((digits) => digits.length >= 8);
  return (number: string) => {
    const digits = comparable(number);
    return own.some(
      (mine) =>
        mine === digits ||
        (mine.length >= 8 &&
          digits.length > mine.length &&
          digits.endsWith(mine)) ||
        (digits.length >= 8 &&
          mine.length > digits.length &&
          mine.endsWith(digits))
    );
  };
}

/**
 * What a page drawn under these rules leaves out of what its spec asked for, in a line each for
 * the code agent, so neither its reply nor the page's words promise it: an order button whose
 * number is not one they gave (XH3).
 */
export function leftOffThePage(
  page: PageInput,
  isOwnNumber: (number: string) => boolean
): readonly string[] {
  if (page.keep_contact_details) return [];
  const buttons = page.sections.flatMap((section) =>
    (section.blocks ?? []).flatMap((block) =>
      block.type === "contact" && block.whatsapp !== undefined
        ? [block.whatsapp.number]
        : []
    )
  );
  return buttons.some((number) => !isOwnNumber(number))
    ? [
        "The WhatsApp order button was left out: its number is not one they gave us (only their own number, or one they wrote to us, goes on a page). Do not say the page has it: ask them for the number to put on it.",
      ]
    : [];
}
