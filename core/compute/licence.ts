/**
 * The licence gate for code a job fetched (decisions HX15 and HX42): before anything from a
 * repository or a package runs on a machine, its licence file and its package metadata must both
 * say MIT, Apache-2.0 or BSD. Anything else is held, and named, so the person hears which licence
 * stopped it; unknown is held too. It only ever reads what the fetched code says about itself, so
 * a licence that lies is the publisher's, and the founders' counsel decides anything past this
 * list (AGENTS.md: only MIT, Apache-2.0 or BSD).
 *
 * Pure: the agent reads the files off the machine and hands their text in.
 */

/** What we may run, by its SPDX id. BSD means the two- and three-clause licences only. */
const allowed: ReadonlySet<string> = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
]);

/** How a fetched project's licence came out. */
export type LicenceVerdict =
  | { readonly verdict: "allowed"; readonly licence: string }
  | {
      readonly verdict: "held";
      /** What stopped it, as a code: never a sentence of the file. */
      readonly reason: LicenceHold;
      /** The licence that stopped it, by its SPDX id, where one was found. */
      readonly named?: string | undefined;
    };

const licenceHolds = [
  /** No licence file, or one we cannot read as any licence. */
  "no_licence_file",
  "unknown_licence_file",
  /** The licence file names a licence outside the list. */
  "licence_file_not_allowed",
  /** No package metadata says a licence. */
  "no_metadata_licence",
  /** The package metadata says a licence outside the list, or one we cannot read. */
  "metadata_not_allowed",
  "unknown_metadata_licence",
] as const;
type LicenceHold = (typeof licenceHolds)[number];

/**
 * A licence file's text, by the words each licence's own text carries, the stricter first: an
 * AGPL file also says "GNU General Public License", and a GPL file "Lesser" nowhere.
 */
const fileSignatures: readonly (readonly [string, RegExp])[] = [
  ["AGPL-3.0", /GNU AFFERO GENERAL PUBLIC LICENSE/iu],
  [
    "LGPL",
    /GNU LESSER GENERAL PUBLIC LICENSE|GNU LIBRARY GENERAL PUBLIC LICENSE/iu,
  ],
  ["GPL", /GNU GENERAL PUBLIC LICENSE/iu],
  ["SSPL-1.0", /SERVER SIDE PUBLIC LICENSE/iu],
  ["BUSL-1.1", /Business Source License/iu],
  ["MPL-2.0", /Mozilla Public License/iu],
  ["EPL", /Eclipse Public License/iu],
  ["Elastic-2.0", /Elastic License/iu],
  ["Commons-Clause", /Commons Clause/iu],
  ["Apache-2.0", /Apache License[\s,]+Version 2\.0/iu],
  [
    "MIT",
    /Permission is hereby granted, free of charge, to any person obtaining a copy/iu,
  ],
  [
    "BSD-3-Clause",
    /Redistribution and use in source and binary forms[\s\S]*Neither the name of/iu,
  ],
  ["BSD-2-Clause", /Redistribution and use in source and binary forms/iu],
];

/** Which licence a licence file's text is, or undefined where none can be told. */
export function licenceOfFile(text: string): string | undefined {
  const found = fileSignatures.find(([, signature]) => signature.test(text));
  return found?.[0];
}

/** The SPDX ids people write loosely, read as the ids they mean. Anything else stays as written. */
const looseIds: ReadonlyMap<string, string> = new Map([
  ["mit", "MIT"],
  ["mit license", "MIT"],
  ["apache", "Apache-2.0"],
  ["apache 2.0", "Apache-2.0"],
  ["apache-2", "Apache-2.0"],
  ["apache2", "Apache-2.0"],
  ["apache license 2.0", "Apache-2.0"],
  ["apache software license", "Apache-2.0"],
  ["apache-2.0", "Apache-2.0"],
  ["bsd-2-clause", "BSD-2-Clause"],
  ["bsd-3-clause", "BSD-3-Clause"],
  ["bsd 3-clause", "BSD-3-Clause"],
  ["new bsd", "BSD-3-Clause"],
  ["simplified bsd", "BSD-2-Clause"],
]);

function canonicalId(raw: string) {
  const trimmed = raw.trim();
  return looseIds.get(trimmed.toLowerCase()) ?? trimmed;
}

/**
 * Whether an SPDX expression lets us run the code. `OR` needs one allowed branch, since we may
 * take that one; `AND` needs every part; a `WITH` exception, a `+`, or anything this cannot parse
 * is not allowed, because unknown is held. Parentheses group as SPDX's grammar says.
 */
export function expressionAllowed(expression: string): boolean | undefined {
  const tokens = expression
    .replaceAll("(", " ( ")
    .replaceAll(")", " ) ")
    .split(/\s+/u)
    .filter((token) => token !== "");
  if (tokens.length === 0) return undefined;
  let at = 0;
  const parseOr = (): boolean | undefined => {
    let value = parseAnd();
    while (tokens[at]?.toUpperCase() === "OR") {
      at += 1;
      const right = parseAnd();
      value =
        value === true || right === true
          ? true
          : value === undefined || right === undefined
            ? undefined
            : false;
    }
    return value;
  };
  const parseAnd = (): boolean | undefined => {
    let value = parseAtom();
    while (tokens[at]?.toUpperCase() === "AND") {
      at += 1;
      const right = parseAtom();
      value =
        value === false || right === false
          ? false
          : value === undefined || right === undefined
            ? undefined
            : true;
    }
    return value;
  };
  const parseAtom = (): boolean | undefined => {
    const token = tokens[at];
    if (token === undefined) return undefined;
    at += 1;
    if (token === "(") {
      const inner = parseOr();
      if (tokens[at] !== ")") return undefined;
      at += 1;
      return inner;
    }
    if (tokens[at]?.toUpperCase() === "WITH") return undefined;
    if (token.endsWith("+")) return false;
    return allowed.has(canonicalId(token));
  };
  const value = parseOr();
  return at === tokens.length ? value : undefined;
}

/** A licence a package's metadata states: SPDX, or one of the loose ways people write one. */
function metadataAllowed(stated: string): boolean | undefined {
  const whole = canonicalId(stated);
  if (allowed.has(whole)) return true;
  return expressionAllowed(stated);
}

/**
 * The gate. `licenceFile` is the text of the project's LICENSE (or COPYING) file, if it has one;
 * `metadata` is what each package file it carries says (`package.json`'s `license`,
 * `pyproject.toml`'s or `setup.cfg`'s, `Cargo.toml`'s), as written. Both must say an allowed
 * licence, or it is held.
 */
export function licenceGate(input: {
  readonly licenceFile?: string | undefined;
  readonly metadata: readonly string[];
}): LicenceVerdict {
  if (input.licenceFile === undefined || input.licenceFile.trim() === "") {
    return { verdict: "held", reason: "no_licence_file" };
  }
  const fromFile = licenceOfFile(input.licenceFile);
  if (fromFile === undefined) {
    return { verdict: "held", reason: "unknown_licence_file" };
  }
  if (!allowed.has(fromFile)) {
    return {
      verdict: "held",
      reason: "licence_file_not_allowed",
      named: fromFile,
    };
  }
  const stated = input.metadata
    .map((value) => value.trim())
    .filter((value) => value !== "");
  if (stated.length === 0) {
    return { verdict: "held", reason: "no_metadata_licence", named: fromFile };
  }
  for (const value of stated) {
    const verdict = metadataAllowed(value);
    if (verdict === undefined) {
      return { verdict: "held", reason: "unknown_metadata_licence" };
    }
    if (!verdict) {
      // Named only as an id: the project's own words never reach anyone through this.
      const id = canonicalId(value);
      return {
        verdict: "held",
        reason: "metadata_not_allowed",
        named: /^[A-Za-z0-9.+-]{1,40}$/u.test(id) ? id : undefined,
      };
    }
  }
  return { verdict: "allowed", licence: fromFile };
}

/**
 * The one line a person reads when the gate held something, in fixed words, naming the licence
 * where one was found. Nothing from the fetched project's own files goes into it but that name.
 */
export function heldLicenceLine(verdict: LicenceVerdict) {
  if (verdict.verdict === "allowed") return undefined;
  return verdict.named === undefined
    ? "I didn't run that code: I couldn't confirm its licence lets me, so it's held for now."
    : `I didn't run that code: its licence (${verdict.named}) isn't one I'm allowed to run, so it's held for now.`;
}
