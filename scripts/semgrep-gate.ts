/**
 * Semgrep's gate in the security scans (decision EV12). The open-source engine runs pinned, with no
 * network, over this repository; this reads what it found. It needs only Node and zod, so it runs
 * straight after the install, which runs no package's scripts.
 *
 *   pnpm scan:semgrep configs <rules checkout>   the rule files to run, one a line, after checking
 *                                                the checkout's licence and that each file is there
 *   pnpm scan:semgrep plant <folder>             writes unsafe code the scan must catch
 *   pnpm scan:semgrep planted <results.json>     exit 1 unless every planted pattern was caught
 *   pnpm scan:semgrep check <results.json>       exit 1 on a finding `.github/semgrep/triage.json`
 *                                                does not account for, an entry nothing matches any
 *                                                more, or an error that stopped a rule or a file:
 *                                                an error, or a warning that left a whole file
 *                                                unscanned (a syntax or lexical error, a timeout)
 *                                                unless triage's `unscanned` list names that file
 *
 * A finding is named by its rule (the last part of Semgrep's id) and its file, and triage holds the
 * exact number of each, so one more of a recorded kind in the same file still fails.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The one licence the rules may come under: internal use, never distributed (EV12). */
export const rulesLicence =
  "Semgrep Rules License v1.0. For more details, visit https://semgrep.dev/legal/rules-license";

/** Semgrep's id for a rule carries the folder its config came from; the rule is its last part. */
export function ruleOf(checkId: string) {
  return checkId.slice(checkId.lastIndexOf(".") + 1);
}

/** Semgrep's JSON output, as far as this reads it. */
const resultsSchema = z.looseObject({
  results: z.array(z.looseObject({ check_id: z.string(), path: z.string() })),
  errors: z
    .array(
      z.looseObject({
        level: z.string().catch("error"),
        // A string ("Syntax error", "Lexical error", "Timeout") for a file Semgrep could not read
        // at all, or ["PartialParsing", spans] for one it read in part.
        type: z
          .union([
            z.string(),
            z
              .array(z.unknown())
              .transform(([first]) => z.string().catch("").parse(first)),
          ])
          .optional()
          .catch(undefined),
        message: z.string().catch("unreadable"),
        path: z.string().optional(),
      })
    )
    .default([]),
});

/** What a results file says: each finding by rule and file, and every error. */
export function readResults(text: string) {
  const parsed = resultsSchema.parse(JSON.parse(text));
  return {
    findings: parsed.results.map((result) => ({
      rule: ruleOf(result.check_id),
      path: result.path,
    })),
    errors: parsed.errors.map((error) => ({
      level: error.level,
      kind: error.type ?? "",
      message: error.message.split("\n")[0] ?? "",
      path: error.path,
    })),
  };
}

const triageSchema = z.object({
  about: z.string().optional(),
  // Files Semgrep cannot read at all, each with why it is left unscanned (cold audit 159).
  unscanned: z
    .array(
      z.strictObject({
        path: z.string().min(1),
        reason: z.string().trim().min(20),
      })
    )
    .default([]),
  findings: z.array(
    z.strictObject({
      rule: z.string().min(1),
      path: z.string().min(1),
      count: z.number().int().min(1),
      reason: z.string().trim().min(20),
    })
  ),
});

/** The recorded findings, each with its reason and exact count, read strictly. */
export function readTriage(text: string) {
  const parsed = triageSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new Error(
      `Each triage entry needs a rule, a file, a whole count of at least 1 and a reason of 20 characters or more: ${parsed.error.message}`
    );
  }
  return parsed.data.findings;
}

/** The files recorded as ones Semgrep cannot read at all, each with its reason. */
export function readTriageUnscanned(text: string) {
  const parsed = triageSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new Error(
      `Each unscanned entry needs a file and a reason of 20 characters or more: ${parsed.error.message}`
    );
  }
  return parsed.data.unscanned;
}

type Scan = ReturnType<typeof readResults>;
type TriageEntry = ReturnType<typeof readTriage>[number];
type UnscannedEntry = ReturnType<typeof readTriageUnscanned>[number];

/**
 * A warning that left a whole file unscanned: any warning but a partial parse, which Semgrep read
 * and scanned around what it could not parse. A warning with no type is read by its words.
 */
function wholeFileUnscanned(error: Scan["errors"][number]) {
  if (error.level !== "warn") return false;
  if (error.kind === "PartialParsing") return false;
  if (error.kind !== "") return true;
  return /^(?:Syntax error|Lexical ?error|Timeout)/iu.test(error.message);
}

const keyOf = ({
  rule,
  path,
}: {
  readonly rule: string;
  readonly path: string;
}) => `${rule}\t${path}`;

/**
 * Every problem with a scan, in words: a finding no entry accounts for, an entry with a different
 * count from what was found or nothing found at all, a key recorded twice, any error, and a
 * warning that left a whole file unscanned unless `unscanned` names it (cold audit 159). A file
 * Semgrep's parser read in part is printed, not failed.
 */
export function triageProblems(
  scan: Scan,
  triage: readonly TriageEntry[],
  unscanned: readonly UnscannedEntry[] = []
) {
  const found = new Map<string, number>();
  for (const finding of scan.findings) {
    found.set(keyOf(finding), (found.get(keyOf(finding)) ?? 0) + 1);
  }
  const problems: string[] = [];
  const recorded = new Map<string, TriageEntry>();
  for (const entry of triage) {
    const key = keyOf(entry);
    if (recorded.has(key)) {
      problems.push(`recorded twice: ${entry.rule} in ${entry.path}`);
    }
    recorded.set(key, entry);
  }
  for (const [key, count] of found) {
    const [rule = "", path = ""] = key.split("\t");
    const entry = recorded.get(key);
    if (!entry) {
      problems.push(`new: ${String(count)} × ${rule} in ${path}`);
    } else if (entry.count !== count) {
      problems.push(
        `${rule} in ${path}: ${String(count)} found, ${String(entry.count)} recorded`
      );
    }
  }
  for (const [key, entry] of recorded) {
    if (!found.has(key)) {
      problems.push(
        `gone, so take it out of triage.json: ${entry.rule} in ${entry.path}`
      );
    }
  }
  const excused = new Set(unscanned.map(({ path }) => path));
  const unread = new Set<string>();
  for (const error of scan.errors) {
    if (error.level !== "warn") {
      problems.push(
        `Semgrep error${error.path ? ` in ${error.path}` : ""}: ${error.message}`
      );
    } else if (wholeFileUnscanned(error)) {
      unread.add(error.path ?? "");
      if (!excused.has(error.path ?? "")) {
        problems.push(
          `Semgrep could not scan ${error.path ?? "a file"} at all (${error.message}): fix it, or name the file in triage.json's unscanned list with a reason`
        );
      }
    }
  }
  for (const { path } of unscanned) {
    if (!unread.has(path)) {
      problems.push(
        `scanned now, so take it out of triage.json's unscanned list: ${path}`
      );
    }
  }
  return problems;
}

/** The rule files to run: the list's lines, once the checkout is the licence and holds each. */
export function ruleFiles(listText: string, checkout: string) {
  const licence = readFileSync(join(checkout, "LICENSE"), "utf8").trim();
  if (licence !== rulesLicence) {
    throw new Error(
      "The rules checkout is not under the Semgrep Rules License v1.0, the one licence read for this (EV12)."
    );
  }
  const files = listText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  for (const file of files) {
    if (
      file.includes("..") ||
      file.startsWith("/") ||
      !file.endsWith(".yaml")
    ) {
      throw new Error(`Not a rule file inside the checkout: ${file}`);
    }
    if (!existsSync(join(checkout, file))) {
      throw new Error(`The rules checkout has no ${file}.`);
    }
  }
  if (files.length === 0) throw new Error("No rule files listed.");
  return files;
}

/**
 * Unsafe code planted where only the scan reads it, and the rule each must trip. The workflow is
 * written under `.github/workflows`, the only place the Actions rules look. None of it is ever in
 * this repository as code: here it is words in a string, which no rule reads as code.
 */
export const plantedFiles = {
  "planted.ts": {
    text: [
      'import { exec } from "node:child_process";',
      'import { createDecipheriv } from "node:crypto";',
      "export function list(folder: string) {",
      "  exec(`ls ${folder}`);",
      "}",
      "export function run(code: string) {",
      "  return eval(code);",
      "}",
      "export const insecure = { rejectUnauthorized: false };",
      "export function open(key: Buffer, iv: Buffer, tag: Buffer) {",
      '  const decipher = createDecipheriv("aes-256-gcm", key, iv);',
      "  decipher.setAuthTag(tag);",
      "  return decipher;",
      "}",
      "",
    ].join("\n"),
    rules: [
      "shell-from-a-string",
      "code-from-a-string",
      "tls-checks-switched-off",
      "gcm-no-tag-length",
    ],
  },
  ".github/workflows/planted.yml": {
    text: [
      "name: planted",
      "on: issues",
      "jobs:",
      "  planted:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v7",
      `      - run: echo "\${{ github.event.issue.title }}"`,
      "",
    ].join("\n"),
    rules: ["run-shell-injection", "github-actions-mutable-action-tag"],
  },
} satisfies Readonly<
  Record<string, { readonly text: string; readonly rules: readonly string[] }>
>;

/** Each planted pattern the scan missed, in words. */
export function plantedMissed(scan: Scan) {
  return Object.entries(plantedFiles).flatMap(([path, { rules }]) =>
    rules
      .filter(
        (rule) =>
          !scan.findings.some(
            (finding) => finding.rule === rule && finding.path.endsWith(path)
          )
      )
      .map((rule) => `missed: ${rule} in ${path}`)
  );
}

function main(argv: readonly string[]) {
  const [command, argument] = argv;
  if (command === undefined || argument === undefined) {
    throw new Error(
      "Use: configs <checkout> | plant <folder> | planted <json> | check <json>"
    );
  }
  if (command === "configs") {
    const list = readFileSync(join(root, ".github/semgrep/rules.txt"), "utf8");
    process.stdout.write(`${ruleFiles(list, argument).join("\n")}\n`);
    return 0;
  }
  if (command === "plant") {
    for (const [path, { text }] of Object.entries(plantedFiles)) {
      mkdirSync(dirname(join(argument, path)), { recursive: true });
      writeFileSync(join(argument, path), text);
    }
    return 0;
  }
  const scan = readResults(readFileSync(argument, "utf8"));
  if (command === "planted") {
    const missed = plantedMissed(scan);
    for (const line of missed) process.stderr.write(`${line}\n`);
    process.stdout.write(
      `semgrep planted: ${String(scan.findings.length)} findings, ${String(missed.length)} planted patterns missed\n`
    );
    return missed.length === 0 ? 0 : 1;
  }
  if (command === "check") {
    const triageText = readFileSync(
      join(root, ".github/semgrep/triage.json"),
      "utf8"
    );
    const triage = readTriage(triageText);
    const problems = triageProblems(
      scan,
      triage,
      readTriageUnscanned(triageText)
    );
    for (const warning of scan.errors.filter(({ level }) => level === "warn")) {
      process.stdout.write(
        `${wholeFileUnscanned(warning) ? "not scanned" : "read in part"}: ${warning.path ?? ""} (${warning.kind || "no type"}: ${warning.message})\n`
      );
    }
    for (const problem of problems) process.stderr.write(`${problem}\n`);
    process.stdout.write(
      `semgrep: ${String(scan.findings.length)} findings, ${String(triage.length)} recorded with a reason, ${String(problems.length)} problems\n`
    );
    return problems.length === 0 ? 0 : 1;
  }
  throw new Error(`Unknown command: ${command}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
