/**
 * The comments that could switch the registry's guard off (design 5.2 item 7, decision PRG92):
 * a disable directive that names a `local-registry/*` rule, or no rule at all and so every rule,
 * and a directive that switches off a type-safety rule or the type checker (`@ts-ignore`,
 * `@ts-expect-error`, `@ts-nocheck`) where the code it covers names a way to make registered text.
 * `no-registered-text-mint` reads these from a file's comments; `tests/registry/minting.test.ts`
 * reads them from every line of every shipping file, which no comment can switch off.
 */

/** How far a directive reaches: its own lines, the line after them too, the rest of the file, or all of it. */
type Reach = "line" | "next-line" | "rest" | "file";

/** One directive that could forge registered text, by what it switches off. */
type Forging =
  | { reading: "registryDisable" }
  | { reading: "typeSafety"; reach: Reach };

const disableToken =
  /(?:oxlint|eslint)-disable(?<kind>-next-line|-line)?(?![\w-])/gu;
const checkerToken = /@ts-(?<pragma>ignore|expect-error|nocheck)(?![\w-])/gu;

/** A directive's own opening, for a comment's words: oxlint and TypeScript read one only there. */
const commentStart = /^[\s*/]*/u;

/**
 * The type-safety rules a disable could switch off to turn a string, an `any` or a reached
 * constructor into registered text: every type-assertion rule (`no-unsafe-type-assertion`,
 * `require-safety-comment-for-type-assertion`, `no-chained-type-assertions`,
 * `consistent-type-assertions` and the rest), every `no-unsafe-*` rule (argument, call,
 * assignment, member access, return), `no-explicit-any`, `no-widen-then-assert` and
 * `ban-ts-comment`.
 */
const typeSafetyRules =
  /type-assertion|no-unsafe-|no-explicit-any|widen-then-assert|ban-ts-comment/u;

/** The rules a directive names: its words up to a `--` description or a block comment's end. */
function ruleList(rest: string) {
  const end = rest.search(/(?:^|\s)--|\*\//u);
  return (end === -1 ? rest : rest.slice(0, end)).trim();
}

function reachOf(kind: string | undefined): Reach {
  if (kind === "-line") return "line";
  if (kind === "-next-line") return "next-line";
  return "rest";
}

/**
 * Every forging directive in `text`. With `anchored`, `text` is one comment's words and a
 * directive counts only at its start, as oxlint and TypeScript read one; without it, `text` is a
 * line of source and every directive on it counts, in a string as in a comment, so a line read
 * this way never hides one.
 */
export function forgingDirectives(text: string, anchored: boolean) {
  const found: Forging[] = [];
  const offset = anchored ? (commentStart.exec(text)?.[0].length ?? 0) : 0;
  for (const match of text.matchAll(disableToken)) {
    if (anchored && match.index !== offset) continue;
    const rules = ruleList(text.slice(match.index + match[0].length));
    if (rules === "" || rules.includes("local-registry")) {
      found.push({ reading: "registryDisable" });
    } else if (typeSafetyRules.test(rules)) {
      found.push({ reading: "typeSafety", reach: reachOf(match.groups?.kind) });
    }
  }
  for (const match of text.matchAll(checkerToken)) {
    if (anchored && match.index !== offset) continue;
    found.push({
      reading: "typeSafety",
      reach: match.groups?.pragma === "nocheck" ? "file" : "next-line",
    });
  }
  return found;
}

/**
 * The lines a directive covers, 0-based: `first` and `last` are the lines its comment spans.
 * A `-next-line` directive or a TypeScript `@ts-ignore` also covers the line after; a range
 * `disable` covers the rest of the file, whatever `enable` follows; `@ts-nocheck` all of it.
 */
export function coveredLines(
  lines: readonly string[],
  first: number,
  last: number,
  reach: Reach
) {
  if (reach === "file") return lines;
  if (reach === "rest") return lines.slice(first);
  return lines.slice(first, reach === "line" ? last + 1 : last + 2);
}
