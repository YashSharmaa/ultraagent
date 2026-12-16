/**
 * The product name lives in config/control-plane.ts and nowhere else. This fails
 * if the old name shows up anywhere that is not explicitly allowed, and it fails
 * if an allowance stops matching, so the list can only shrink.
 */
import { readSource, textFilesUnder } from "./source-files.ts";

/**
 * Every distinctive name this has gone by; "Agent" (to 2026-11-17) is too common a word to list.
 * The template's name is built from pieces, so this file does not carry it.
 */
const retiredName = new RegExp(
  ["open[-_ ]?", "inst", "inct", "|local[-_ ]?vault[-_ ]?assistant"].join(""),
  "iu"
);

/** Legal text that must stay as written. See `mitNoticeProblems`. */
const legalFiles: ReadonlySet<string> = new Set([
  "LICENSE",
  "licenses/template-MIT.txt",
  "THIRD_PARTY_NOTICES.md",
]);

const generatedFiles: ReadonlySet<string> = new Set([
  "next-env.d.ts",
  "pnpm-lock.yaml",
  "tsconfig.tsbuildinfo",
]);

export interface BrandAllowance {
  readonly file: string;
  /** Text that must appear on the allowed line. A line matching none of them fails. */
  readonly lines: readonly string[];
  /** Why it stays, and which workstream removes it. */
  readonly reason: string;
}

export interface BrandFinding {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  /** The old name, or today's name spelled out in code instead of read from config. */
  readonly kind?: "retired" | "spelled" | undefined;
}

/** The one file allowed to spell today's name. */
const nameSource = "config/control-plane.ts";

/** Code, styles and markup: where a visual's words are written. */
const codeFile = /\.(?:[cm]?[jt]sx?|css|html?)$/u;

/** The prompt registry's seeds: words a model reads, where the name is `{{product.name}}`. */
const promptSeed = /^config\/prompts\/.+\.md$/u;

/** The name anywhere in a seed's words, as config spells it. */
function namesIn(text: string, name: string) {
  const quoted = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`\\b${quoted}\\b`, "u").test(text);
}

/** Today's name as config gives it, read from the file, or undefined where there is none. */
export function configuredName(root: string) {
  try {
    return /\bproduct:\s*\{\s*name:\s*"([^"\n]+)"/u.exec(
      readSource(root, nameSource)
    )?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Whether a line of code spells today's name where it should read config (decision VS3, VS4): as
 * a whole string, as a page's text, in the phrases a visual's mark uses, as the first word of a
 * line of copy ("<name> paused · …", "<name> here, …"), or after "ask", "by", "from" or "with"
 * inside a string. A rename would miss it. Copy defaults in `core/control-plane/types.ts` are
 * scanned like any other code, so a default has to say `{{name}}`.
 */
function spellsName(text: string, name: string) {
  const quoted = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    [
      `(["'\`])${quoted}\\1`,
      `>\\s*${quoted}\\s*<`,
      `\\b[Mm](?:ade|ade with AI) by ${quoted}\\b`,
      `\\b${quoted} \\(AI\\)`,
      // A line of copy that opens with the name: "Agent paused · only you see what you type".
      `(["'\`>])${quoted}(?: [a-z]|[,'’])`,
      // The name inside a sentence of a string: "Ask Agent for a new one".
      `["'\`][^"'\`]*\\b(?:[Aa]sk|by|from|with) ${quoted}\\b`,
    ].join("|"),
    // Exactly as config spells it: the word "agent" in code is not the product's name.
    "u"
  ).test(text);
}

export interface BrandReport {
  readonly filesScanned: number;
  readonly findings: readonly BrandFinding[];
  readonly staleAllowances: readonly string[];
  readonly legalProblems: readonly string[];
}

/**
 * Legal text, generated files, and this check's own code and fixtures, which have to name what
 * they catch. Test code is checked too: a test that holds the old name keeps it alive (PQ4).
 */
function isExempt(file: string) {
  return (
    legalFiles.has(file) ||
    generatedFiles.has(file) ||
    file.startsWith("tools/policy-checks/")
  );
}

/**
 * Test code may spell today's name, since a test pins the words a person sees with the name
 * filled in. The old name it may not hold at all (PQ4).
 */
function isTestCode(file: string) {
  return /\.test\.[cm]?tsx?$/u.test(file) || /(?:^|\/)_?tests\//u.test(file);
}

/** The template's MIT notice has to survive any rename, though our own code is under our own licence. */
export function mitNoticeProblems(root: string) {
  let license: string;
  try {
    license = readSource(root, "licenses/template-MIT.txt");
  } catch {
    return ["licenses/template-MIT.txt is missing."];
  }
  const required = [
    "MIT License",
    "Copyright (c) 2026 Merit Systems, Inc.",
    "Permission is hereby granted, free of charge",
    'THE SOFTWARE IS PROVIDED "AS IS"',
  ];
  return required
    .filter((text) => !license.includes(text))
    .map((text) => `licenses/template-MIT.txt no longer contains "${text}".`);
}

export function scanBrand(options: {
  readonly root: string;
  readonly allowlist: readonly BrandAllowance[];
}): BrandReport {
  const { root, allowlist } = options;
  const files = textFilesUnder(root, ".")
    .map((file) => file.replace(/^\.\//u, ""))
    .filter((file) => !isExempt(file));
  const usedLines = new Set<string>();
  const findings: BrandFinding[] = [];
  const name = configuredName(root);

  for (const file of files) {
    // A file's own name reaches users too, for example in a route's URL.
    if (retiredName.test(file)) {
      findings.push({ file, line: 0, text: "the file's own name" });
    }
    const allowance = allowlist.find((entry) => entry.file === file);
    const spelled =
      name !== undefined &&
      file !== nameSource &&
      codeFile.test(file) &&
      !isTestCode(file);
    const seed = name !== undefined && promptSeed.test(file);
    readSource(root, file)
      .split("\n")
      .forEach((text, index) => {
        if (
          (spelled && spellsName(text, name)) ||
          (seed && namesIn(text, name))
        ) {
          findings.push({
            file,
            line: index + 1,
            text: text.trim(),
            kind: "spelled",
          });
        }
        if (!retiredName.test(text)) return;
        const allowed = allowance?.lines.find((line) => text.includes(line));
        if (allowance && allowed !== undefined) {
          usedLines.add(`${file}\n${allowed}`);
        } else {
          findings.push({ file, line: index + 1, text: text.trim() });
        }
      });
  }

  return {
    filesScanned: files.length,
    findings,
    staleAllowances: allowlist.flatMap((entry) =>
      entry.lines
        .filter((line) => !usedLines.has(`${entry.file}\n${line}`))
        .map((line) => `${entry.file}: "${line}"`)
    ),
    legalProblems: mitNoticeProblems(root),
  };
}

/** Why the check failed, one line each. Empty means it passed. */
export function brandFailures(report: BrandReport) {
  const failures: string[] = [];
  if (report.filesScanned === 0) {
    failures.push("Scanned zero files. The check is blind.");
  }
  for (const finding of report.findings) {
    failures.push(
      finding.kind === "spelled"
        ? `${finding.file}:${String(finding.line)} spells the product name instead of reading product.name from config: ${finding.text.slice(0, 100)}`
        : `${finding.file}:${String(finding.line)} hard-codes the old product name: ${finding.text.slice(0, 100)}`
    );
  }
  for (const entry of report.staleAllowances) {
    failures.push(`Allowlist entry matched nothing, delete it: ${entry}`);
  }
  failures.push(...report.legalProblems);
  return failures;
}
