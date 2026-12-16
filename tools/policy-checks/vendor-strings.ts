/**
 * Core, agent and database code must not name a vendor's models or hosts. Only
 * adapters/<port>/<vendor>/ may, and config/ names models because it is where a
 * human picks them. Lint cannot see inside strings and markdown, so this does.
 */
import { readSource, textFilesUnder } from "./source-files.ts";

const vendorStringPatterns = [
  // Model ids
  /\bgpt-(?:\d[\w.-]*|transcribe|live|realtime|image|oss)[\w.-]*/giu,
  // A name split in two is still that name.
  /\bgpt-["'`]\s*\+/giu,
  /\bchatgpt-[\w.-]+/giu,
  /\bo[134](?:-[\w.-]+)?\b(?=["'`])/giu,
  /\bo[134]-(?:mini|preview|pro)\b/giu,
  /\bcodex-[\w.-]+/giu,
  /\bwhisper-\d\b/giu,
  /\btext-embedding-[\w.-]+/giu,
  /\bdall-e-[\w.-]+/giu,
  /\bsora-\d[\w.-]*/giu,
  /\btts-\d[\w.-]*/giu,
  /\bomni-moderation-[\w.-]+/giu,
  /\b(?:anthropic\.)?claude-[a-z0-9][\w.-]*/giu,
  /\bgemini-\d[\w.-]*/giu,
  /\bgrok-\d[\w.-]*/giu,
  /\bmistral-(?:large|medium|small|tiny)[\w.-]*/giu,
  /\bdeepseek-[\w.-]+/giu,
  /\bllama-?\d[\w.-]*/giu,
  /\bjev-(?:\d[\w.-]*|latest|preview)/giu,
  // Hosts
  /\b(?:[\w-]+\.)*openai\.(?:com|azure\.com)\b/giu,
  /\b(?:[\w-]+\.)*anthropic\.com\b/giu,
  /\b(?:[\w-]+\.)*typesafe\.ai\b/giu,
  /\bbedrock(?:-runtime)?\.[\w.-]+\.amazonaws\.com\b/giu,
  /\b[\w.-]*generativelanguage\.googleapis\.com\b/giu,
  /\b[\w-]+\.googleapis\.com\b/giu,
  /\bapi\.telegram\.org\b/giu,
  /\bgraph\.facebook\.com\b/giu,
  /\b(?:[\w-]+\.)*linqapp\.com\b/giu,
  /\b(?:[\w-]+\.)*onkernel\.com\b/giu,
  /\b(?:[\w-]+\.)*kernel\.sh\b/giu,
  /\b(?:[\w-]+\.)*search\.brave\.com\b/giu,
  /\b(?:[\w-]+\.)*jina\.ai\b/giu,
  /\b(?:[\w-]+\.)*exa\.ai\b/giu,
  /\b(?:[\w-]+\.)*deepgram\.com\b/giu,
  /\bapi\.stripe\.com\b/giu,
  /\bapi\.groq\.com\b/giu,
  /\bapi\.mistral\.ai\b/giu,
  /\bapi\.x\.ai\b/giu,
  /\bapi\.twilio\.com\b/giu,
  /\bapi\.duffel\.com\b/giu,
  /\bai-gateway\.vercel\.sh\b/giu,
  /\b(?:[\w-]+\.)*vercel-storage\.com\b/giu,
  /\b(?:[\w-]+\.)*vercel\.(?:app|com)\b/giu,
  // A vendor's own name as a value, such as a provider setting.
  /["'`](?:anthropic|brave|cohere|deepgram|exa|groq|jina|mistral|openai|perplexity|tavily|typesafe)["'`]/giu,
] as const;

/** Any absolute web address, on any scheme, or with none. Neither layer knows about hosts. */
const anyUrlPatterns = [
  /\b[a-z][a-z0-9+.-]*:\/\/[\w.-]+/giu,
  /(?<![:\w/])\/\/[\w-]+(?:\.[\w-]+)+\/[\w./-]*/gu,
] as const;

export interface VendorStringAllowance {
  readonly file: string;
  readonly match: string;
  /** Which workstream removes it. */
  readonly reason: string;
}

export interface VendorStringFinding {
  readonly file: string;
  readonly line: number;
  readonly match: string;
}

export interface VendorStringReport {
  readonly filesScanned: number;
  readonly filesByRoot: Readonly<Record<string, number>>;
  readonly findings: readonly VendorStringFinding[];
  /** Allowlist entries that matched nothing. The list may only shrink. */
  readonly staleAllowances: readonly VendorStringAllowance[];
}

function matchesIn(text: string, file: string) {
  // Only the patterns that match somewhere in the file are tried line by line: a match on a line
  // is a match in the whole text too (a line's ends read as the newline beside them), so this
  // finds exactly what trying every pattern on every line would, at a fraction of the cost.
  const patterns = [...vendorStringPatterns, ...anyUrlPatterns].filter(
    (pattern) => {
      pattern.lastIndex = 0;
      const hit = pattern.test(text);
      pattern.lastIndex = 0;
      return hit;
    }
  );
  if (patterns.length === 0) return [];
  const found = new Map<string, VendorStringFinding>();
  text.split("\n").forEach((content, index) => {
    for (const pattern of patterns) {
      for (const [match] of content.matchAll(pattern)) {
        found.set(`${String(index)}:${match}`, {
          file,
          line: index + 1,
          match,
        });
      }
    }
  });
  return [...found.values()];
}

/**
 * Test files may name vendors. The code they exercise may not, and a file in a `tests`
 * folder that is not itself a test is code like any other.
 */
function isScanned(file: string) {
  return !/\.test\.[cm]?tsx?$/u.test(file);
}

export function scanVendorStrings(options: {
  readonly root: string;
  readonly roots: readonly string[];
  readonly allowlist: readonly VendorStringAllowance[];
}): VendorStringReport {
  const { root, roots, allowlist } = options;
  const filesByRoot = Object.fromEntries(
    roots.map((scanRoot) => [
      scanRoot,
      textFilesUnder(root, scanRoot).filter(isScanned),
    ])
  );
  const used = new Set<VendorStringAllowance>();
  const findings: VendorStringFinding[] = [];

  for (const file of Object.values(filesByRoot).flat()) {
    for (const finding of matchesIn(readSource(root, file), file)) {
      const allowance = allowlist.find(
        (entry) => entry.file === file && entry.match === finding.match
      );
      if (allowance) used.add(allowance);
      else findings.push(finding);
    }
  }

  return {
    filesScanned: Object.values(filesByRoot).flat().length,
    filesByRoot: Object.fromEntries(
      Object.entries(filesByRoot).map(([scanRoot, files]) => [
        scanRoot,
        files.length,
      ])
    ),
    findings,
    staleAllowances: allowlist.filter((entry) => !used.has(entry)),
  };
}

/** Why the check failed, one line each. Empty means it passed. */
export function vendorStringFailures(report: VendorStringReport) {
  const failures: string[] = [];
  for (const [scanRoot, count] of Object.entries(report.filesByRoot)) {
    if (count === 0) {
      failures.push(
        `Scanned zero files under ${scanRoot}/. The check is blind.`
      );
    }
  }
  for (const finding of report.findings) {
    failures.push(
      `${finding.file}:${String(finding.line)} names "${finding.match}". Move it behind an adapter.`
    );
  }
  for (const entry of report.staleAllowances) {
    failures.push(
      `Allowlist entry for "${entry.match}" in ${entry.file} matched nothing. Delete it.`
    );
  }
  return failures;
}
