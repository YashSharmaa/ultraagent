/**
 * The safe-formula rule for files code makes (decision HX16). A made file may carry live formulas
 * only where each one is proved safe, not where it fails to match a list of bad ones: every token
 * of it parses, every function it calls is on the allow list below, every reference it makes is to
 * a sheet or a name in the same workbook, and nothing in it reaches another file, a program or the
 * network. Anything this cannot prove is refused, with the reason, and the code can write the
 * value instead. A formula that was in their own file, word for word, is theirs and stays.
 *
 * Text from outside keeps today's guard: a cell whose text starts with `=` is text, and so is a
 * CSV cell, which is why `csvCellIsSafe` refuses one that a spreadsheet would run. Pure.
 */

/**
 * Functions that only compute over the cells and values given them. Nothing here fetches, calls a
 * program, reads another file, looks at the machine it runs on, or turns text into a reference.
 * Left off on purpose: WEBSERVICE, FILTERXML, HYPERLINK, IMAGE, RTD, CALL, REGISTER.ID, the DDE
 * forms, INFO, CELL (it names the file's path), INDIRECT (it turns text into a reference, which
 * can name another workbook), STOCKHISTORY, the CUBE functions (external data), PY, LAMBDA and LET.
 */
const allowedFunctions: ReadonlySet<string> = new Set([
  "ABS",
  "ACCRINT",
  "AGGREGATE",
  "AND",
  "AVERAGE",
  "AVERAGEA",
  "AVERAGEIF",
  "AVERAGEIFS",
  "CEILING",
  "CEILING.MATH",
  "CHAR",
  "CHOOSE",
  "CLEAN",
  "CODE",
  "COLUMN",
  "COLUMNS",
  "CONCAT",
  "CONCATENATE",
  "CORREL",
  "COUNT",
  "COUNTA",
  "COUNTBLANK",
  "COUNTIF",
  "COUNTIFS",
  "CUMIPMT",
  "CUMPRINC",
  "DATE",
  "DATEDIF",
  "DATEVALUE",
  "DAY",
  "DAYS",
  "DB",
  "DDB",
  "DOLLAR",
  "EDATE",
  "EFFECT",
  "EOMONTH",
  "EXACT",
  "EXP",
  "FILTER",
  "FIND",
  "FIXED",
  "FLOOR",
  "FLOOR.MATH",
  "FORECAST",
  "FORECAST.LINEAR",
  "FV",
  "GEOMEAN",
  "GROWTH",
  "HLOOKUP",
  "HOUR",
  "IF",
  "IFERROR",
  "IFNA",
  "IFS",
  "INDEX",
  "INT",
  "INTERCEPT",
  "IPMT",
  "IRR",
  "ISBLANK",
  "ISERR",
  "ISERROR",
  "ISEVEN",
  "ISLOGICAL",
  "ISNA",
  "ISNONTEXT",
  "ISNUMBER",
  "ISODD",
  "ISOWEEKNUM",
  "ISTEXT",
  "LARGE",
  "LEFT",
  "LEN",
  "LINEST",
  "LN",
  "LOG",
  "LOG10",
  "LOOKUP",
  "LOWER",
  "MATCH",
  "MAX",
  "MAXA",
  "MAXIFS",
  "MEDIAN",
  "MID",
  "MIN",
  "MINA",
  "MINIFS",
  "MINUTE",
  "MIRR",
  "MOD",
  "MODE",
  "MODE.SNGL",
  "MONTH",
  "MROUND",
  "N",
  "NA",
  "NETWORKDAYS",
  "NETWORKDAYS.INTL",
  "NOMINAL",
  "NOT",
  "NOW",
  "NPER",
  "NPV",
  "OFFSET",
  "OR",
  "PERCENTILE",
  "PERCENTILE.EXC",
  "PERCENTILE.INC",
  "PERCENTRANK",
  "PI",
  "PMT",
  "POWER",
  "PPMT",
  "PRODUCT",
  "PROPER",
  "PV",
  "QUARTILE",
  "QUARTILE.EXC",
  "QUARTILE.INC",
  "QUOTIENT",
  "RANK",
  "RANK.AVG",
  "RANK.EQ",
  "RATE",
  "REPLACE",
  "REPT",
  "RIGHT",
  "ROUND",
  "ROUNDDOWN",
  "ROUNDUP",
  "ROW",
  "ROWS",
  "RRI",
  "SEARCH",
  "SECOND",
  "SEQUENCE",
  "SIGN",
  "SLN",
  "SLOPE",
  "SMALL",
  "SORT",
  "SORTBY",
  "SQRT",
  "STDEV",
  "STDEV.P",
  "STDEV.S",
  "STDEVA",
  "STDEVP",
  "SUBSTITUTE",
  "SUBTOTAL",
  "SUM",
  "SUMIF",
  "SUMIFS",
  "SUMPRODUCT",
  "SUMSQ",
  "SWITCH",
  "SYD",
  "T",
  "TEXT",
  "TEXTJOIN",
  "TIME",
  "TODAY",
  "TRANSPOSE",
  "TREND",
  "TRIM",
  "TRUNC",
  "UNIQUE",
  "UPPER",
  "VALUE",
  "VAR",
  "VAR.P",
  "VAR.S",
  "VARP",
  "VLOOKUP",
  "WEEKDAY",
  "WEEKNUM",
  "WORKDAY",
  "WORKDAY.INTL",
  "XIRR",
  "XLOOKUP",
  "XMATCH",
  "XNPV",
  "YEAR",
  "YEARFRAC",
]);

/** The prefixes a file writes on newer functions, which name the same function. */
const functionPrefixes = ["_xlfn._xlws.", "_xlfn.", "_xlws."] as const;

export function functionIsAllowed(name: string) {
  let bare = name.toUpperCase();
  for (const prefix of functionPrefixes) {
    if (bare.startsWith(prefix.toUpperCase())) {
      bare = bare.slice(prefix.length);
      break;
    }
  }
  return allowedFunctions.has(bare);
}

/** Why a formula was not proved safe. A closed set, safe for a metric. */
const formulaRefusals = [
  "unparsed",
  "function_not_allowed",
  "external_reference",
  "dde",
  "unknown_sheet",
  "unknown_name",
  "broken_reference",
  "too_long",
] as const;
export type FormulaRefusal = (typeof formulaRefusals)[number];

export type FormulaVerdict =
  | { readonly safe: true }
  | {
      readonly safe: false;
      readonly why: FormulaRefusal;
      /** A function's name or a sheet's, for the code to fix. Never put on a metric. */
      readonly detail?: string | undefined;
    };

/** What a formula may refer to: the workbook's own sheets and defined names. */
export interface WorkbookNames {
  readonly sheets: readonly string[];
  readonly names: readonly string[];
}

const maxFormulaChars = 8192;

const errorLiterals = [
  "#NULL!",
  "#DIV/0!",
  "#VALUE!",
  "#NAME?",
  "#NUM!",
  "#N/A",
  "#GETTING_DATA",
  "#SPILL!",
  "#CALC!",
] as const;

const wholeCell = /^\$?[A-Za-z]{1,3}\$?\d{1,7}$/u;
const columnRange = /^\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}(?![A-Za-z0-9_.(!$])/u;
const rowRange = /^\$?\d{1,7}:\$?\d{1,7}(?![0-9A-Za-z_.(!])/u;
const numberLiteral = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/u;
/** A word: a function's or a name's, a sheet's before `!`, or a cell's with its `$`s. */
const word = /^[$A-Za-z_\\][$A-Za-z0-9_.\\]*/u;
const operators = [
  "<>",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "^",
  "&",
  "=",
  "<",
  ">",
  "%",
  ":",
  ",",
  ";",
] as const;

function refused(why: FormulaRefusal, detail?: string): FormulaVerdict {
  return { safe: false, why, detail };
}

/** A structured reference's brackets, as `Table1[[#This Row],[Amount]]` writes them. */
function bracketsEnd(text: string, at: number) {
  let depth = 0;
  for (let index = at; index < text.length; index += 1) {
    const char = text[index];
    if (char === "'" && text[index + 1] !== undefined) {
      // An apostrophe escapes the next character inside a structured reference.
      index += 1;
      continue;
    }
    if (char === "[") depth += 1;
    if (char === "]") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

function sheetKnown(names: WorkbookNames, sheet: string) {
  const wanted = sheet.toLowerCase();
  return names.sheets.some((known) => known.toLowerCase() === wanted);
}

function nameKnown(names: WorkbookNames, name: string) {
  const wanted = name.toLowerCase();
  return names.names.some((known) => known.toLowerCase() === wanted);
}

/** The end of a string literal that starts at 0, with "" for a quote inside it, or -1. */
function stringEnd(rest: string) {
  let end = 1;
  for (;;) {
    const next = rest.indexOf('"', end);
    if (next === -1) return -1;
    if (rest[next + 1] === '"') {
      end = next + 2;
      continue;
    }
    return next + 1;
  }
}

type Step =
  | { readonly next: number }
  | { readonly verdict: Extract<FormulaVerdict, { safe: false }> };

/** One word, at the start of `rest`: what it is, and how far it reaches. */
function wordStep(rest: string, names: WorkbookNames): Step {
  const found = word.exec(rest);
  if (!found) return { verdict: { safe: false, why: "unparsed" } };
  const token = found[0];
  const after = rest.slice(token.length);
  const bare = token.replaceAll("$", "");
  if (after.startsWith("!")) {
    if (token.includes("$") || !sheetKnown(names, bare)) {
      return { verdict: { safe: false, why: "unknown_sheet", detail: bare } };
    }
    return { next: token.length + 1 };
  }
  if (after.trimStart().startsWith("(")) {
    if (token.includes("$") || !functionIsAllowed(token)) {
      return {
        verdict: {
          safe: false,
          why: "function_not_allowed",
          detail: bare.toUpperCase(),
        },
      };
    }
    return { next: token.length };
  }
  if (after.startsWith("[")) {
    // A table's own columns, inside this workbook.
    if (!nameKnown(names, bare)) {
      return { verdict: { safe: false, why: "unknown_name", detail: bare } };
    }
    const end = bracketsEnd(rest, token.length);
    return end === -1
      ? { verdict: { safe: false, why: "unparsed" } }
      : { next: end };
  }
  if (wholeCell.test(token)) return { next: token.length };
  const upper = bare.toUpperCase();
  if (!token.includes("$") && (upper === "TRUE" || upper === "FALSE")) {
    return { next: token.length };
  }
  if (!token.includes("$") && nameKnown(names, bare)) {
    return { next: token.length };
  }
  return { verdict: { safe: false, why: "unknown_name", detail: bare } };
}

/** One token at the start of `rest`, whatever it is. */
function tokenStep(rest: string, names: WorkbookNames): Step {
  const char = rest[0] ?? "";
  if (/\s/u.test(char) || "(){}".includes(char)) return { next: 1 };
  if (char === "|") return { verdict: { safe: false, why: "dde" } };
  if (char === '"') {
    // A string. Its words are only ever a value.
    const end = stringEnd(rest);
    return end === -1
      ? { verdict: { safe: false, why: "unparsed" } }
      : { next: end };
  }
  if (char === "#") {
    const upper = rest.toUpperCase();
    if (upper.startsWith("#REF!")) {
      return { verdict: { safe: false, why: "broken_reference" } };
    }
    const literal = errorLiterals.find((error) => upper.startsWith(error));
    return literal === undefined
      ? { verdict: { safe: false, why: "unparsed" } }
      : { next: literal.length };
  }
  // A bracket that does not follow a table's name opens another workbook.
  if (char === "[")
    return { verdict: { safe: false, why: "external_reference" } };
  if (char === "'") {
    // A quoted sheet name, then `!`.
    const close = rest.indexOf("'!", 1);
    if (close === -1) return { verdict: { safe: false, why: "unparsed" } };
    const sheet = rest.slice(1, close).replaceAll("''", "'");
    if (/[[\]\\/:*?]/u.test(sheet)) {
      return { verdict: { safe: false, why: "external_reference" } };
    }
    if (!sheetKnown(names, sheet)) {
      return { verdict: { safe: false, why: "unknown_sheet", detail: sheet } };
    }
    return { next: close + 2 };
  }
  const range = columnRange.exec(rest) ?? rowRange.exec(rest);
  if (range) return { next: range[0].length };
  const number = numberLiteral.exec(rest);
  if (number) return { next: number[0].length };
  const operator = operators.find((candidate) => rest.startsWith(candidate));
  if (operator !== undefined) return { next: operator.length };
  return wordStep(rest, names);
}

/**
 * Whether a formula is proved safe: read token by token, with anything not understood refused.
 * `text` is as a file stores it, with or without its leading `=`.
 */
export function formulaVerdict(
  text: string,
  names: WorkbookNames
): FormulaVerdict {
  if (text.length > maxFormulaChars) return refused("too_long");
  const outside = outsideStrings(text);
  if (outside === undefined) return refused("unparsed");
  // A pipe outside a string is how a formula names another program (DDE).
  if (outside.includes("|")) return refused("dde");
  if (!balanced(outside)) return refused("unparsed");
  let at = text.startsWith("=") ? 1 : 0;
  while (at < text.length) {
    const step = tokenStep(text.slice(at), names);
    if ("verdict" in step) return step.verdict;
    at += step.next;
  }
  return { safe: true };
}

/** The formula with every string literal emptied, or undefined when one never ends. */
function outsideStrings(text: string) {
  let out = "";
  let at = 0;
  while (at < text.length) {
    const char = text[at] ?? "";
    if (char !== '"') {
      out += char;
      at += 1;
      continue;
    }
    const end = stringEnd(text.slice(at));
    if (end === -1) return undefined;
    out += '""';
    at += end;
  }
  return out;
}

/** Each closing bracket, with the one it closes. */
const closes: ReadonlyMap<string, string> = new Map([
  [")", "("],
  ["}", "{"],
  ["]", "["],
]);

/** Every bracket closes, in order, and none closes before it opened. */
function balanced(text: string) {
  const open: string[] = [];
  for (const char of text) {
    if (char === "(" || char === "{" || char === "[") open.push(char);
    const wanted = closes.get(char);
    if (wanted !== undefined && open.pop() !== wanted) return false;
  }
  return open.length === 0;
}

// CSV --------------------------------------------------------------------------------------------

/** A plain number, as a spreadsheet would read it, sign and all. */
const plainNumber = /^[+-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?%?$/u;
/** A phone number in its usual written forms, which starts with `+` and runs nothing. */
const phoneNumber = /^\+[\d\s().-]{4,40}$/u;

/*
 * The sources each rule below rests on (read 2026-11-19; the shapes themselves, and which
 * spreadsheet runs each, are in `tests/csv-measure.test.ts`):
 * [OWASP] owasp.org/www-community/attacks/CSV_Injection: a cell must not start with `=`,
 *   `+`, `-`, `@`, a tab, a carriage return, a line feed, or the full-width `＝`, `＋`, `－`, `＠`.
 * [MAUER] georgemauer.net/2017/10/07/csv-injection.html and [PATT]
 *   github.com/swisskyrepo/PayloadsAllTheThings/blob/master/CSV%20Injection/README.md:
 *   DDE is `program|'topic'!item` (`=2+5+cmd|' /C calc'!A0`), and filler characters inside it are
 *   "ignored when executed".
 * [VERA] www.veracode.com/blog/secure-development/data-extraction-command-execution-csv-injection
 *   and [NSS] notsosecure.com/data-exfiltration-formula-injection/: what reaches the network
 *   is a function call (HYPERLINK, WEBSERVICE, IMPORTXML, IMPORTDATA, IMPORTFEED, IMPORTHTML,
 *   IMPORTRANGE, IMAGE), and what reads a file is a reference to another document.
 * [MS-REF] support.microsoft.com/en-us/office/create-an-external-reference-link-to-a-cell-range-in-another-workbook-c98d1803-dd75-4668-ac6a-d7cca2a9b95f:
 *   Excel names another workbook in brackets and its sheet before `!`
 *   (`'C:\Reports\[Budget.xlsx]Annual'!C10`).
 * [LO-REF] help.libreoffice.org/latest/en-US/text/scalc/guide/cellreferences.html:
 *   LibreOffice names another document in single quotes, then `#`, then the sheet and the cell
 *   (`'file:///home/user/Documents/Price list.ods'#$'Information SKU'.H51`), and "The path and
 *   document name URI must always be enclosed in single quotes." (read again 2026-11-19, pass 2).
 * [GS-REF] support.google.com/docs/answer/75943: Google Sheets names a sheet of the same
 *   file with `!` (`=Sheet1!A1`), and "To reference a cell or range of cells in another
 *   spreadsheet, you must use the IMPORTRANGE function", a call.
 * [NUM-REF] support.apple.com/en-ae/guide/functions/ffa550d691/web: Numbers names another
 *   table or sheet with `::` (`Sheet 2::Table 2::B5`), and gives no form that names another document.
 * [MS-REF] above gives every Excel reference to another workbook with a `!`
 *   (`=SUM(Budget.xlsx!Sales)`, a defined name, has no bracket), and none with a `#`.
 * [CR-ROWS] the cold check of 2026-11-19: the rfc4180-bis draft accepts a lone carriage return as
 *   a line break, and Excel for Mac 2008 and 2011 wrote CSVs that end rows with one. Which programs
 *   read one as a row's end today is not established, so a file is judged both ways (B2V7).
 */

/**
 * What a cell starts with that makes a spreadsheet read it as a formula, whatever follows [OWASP]:
 * `=`, `@`, a tab, a return, and a line feed (which only a quoted cell can start with).
 */
const formulaStarts: ReadonlySet<string> = new Set([
  "=",
  "@",
  "\t",
  "\r",
  "\n",
]);

/** How a file was read when a cell was judged: by commas, semicolons, bars, or (a TSV) tabs. */
type CsvReading = "comma" | "semicolon" | "bar" | "tab";

/** The reading each separator is. */
function readingOf(separator: string): CsvReading {
  if (separator === ";") return "semicolon";
  if (separator === "|") return "bar";
  return separator === "\t" ? "tab" : "comma";
}

/**
 * What a signed cell holds that lets it reach outside itself, read by semicolon or bar (B2S1):
 * - `pipe`: DDE names a program with `|` [MAUER] [PATT];
 * - `outside_reference`: another file, by Excel's `!` after a sheet or a workbook's name, or its
 *   `[` around a workbook's [MS-REF], or LibreOffice's `#` after a quoted document [LO-REF] [NSS]
 *   (`quotedDocument`): a `#` after no quote reaches no other file in any of the four [LO-REF]
 *   [MS-REF] [GS-REF] [NUM-REF], so "invoice #1043" and "#launch" are text (B2S1, pass 2);
 * - `call`: a function's name, then its bracket [VERA] [NSS].
 */
export type SignedReach = "pipe" | "outside_reference" | "call";

/** Characters that stand between words in a formula: nothing in a function's name is one. */
const delimiter = /[\s+\-*/^&=<>%,;:(){}"]/u;

/**
 * Whether a `(` is the bracket of a call: what stands before it, across any spaces, is a word that
 * is not only digits. A function's name starts with a letter (`HYPERLINK`, `_xlfn.WEBSERVICE`,
 * `LOG10`, a localised name in any script), so a bracket after a number, an operator or nothing,
 * as in "+61 (0) 400", calls nothing. Anything else before it, a filler a spreadsheet may ignore
 * [PATT] included, is taken as a name.
 */
function hasCall(cell: string) {
  for (let at = cell.indexOf("("); at !== -1; at = cell.indexOf("(", at + 1)) {
    let end = at;
    while (end > 0 && /\s/u.test(cell[end - 1] ?? "")) end -= 1;
    let start = end;
    while (start > 0 && !delimiter.test(cell[start - 1] ?? "")) start -= 1;
    const before = cell.slice(start, end);
    if (before !== "" && !/^[\d.]+$/u.test(before)) return true;
  }
  return false;
}

/**
 * LibreOffice's reference to another document: its quoted name, then `#` [LO-REF]. Judged on the
 * NFKC form, so a full-width `＇` and `＃` are these. Wider than the source on purpose: a curly or
 * reversed quote, a prime, a backtick or the acute accent NFKC leaves of `´` before it, and
 * anything but a letter or a digit between (a space, or a filler such as a NUL or a zero-width
 * space, which PayloadsAllTheThings says is ignored when executed [PATT]), count too, since no
 * source says a spreadsheet refuses them (B2V7).
 */
const quotedDocument = /(?:['‘’‛′`]|́)[^\p{L}\p{N}]*#/u;

/** What a signed cell holds that reaches outside it, or undefined when it holds none. */
function signedReach(cell: string): SignedReach | undefined {
  if (cell.includes("|")) return "pipe";
  if (/[![]/u.test(cell) || quotedDocument.test(cell)) {
    return "outside_reference";
  }
  return hasCall(cell) ? "call" : undefined;
}

/** Why a cell is not safe: what it starts with, and for a signed cell what it holds. */
interface CsvCellRisk {
  readonly starts: "formula" | "sign";
  readonly holds: SignedReach | undefined;
}

/**
 * Why a CSV cell is not only text or a number to a spreadsheet that opens it, or undefined when it
 * is. The cell is judged as a spreadsheet would show it, by its compatibility form (NFKC), so the
 * full-width `＝`, `＋`, `－`, `＠` and their brackets and bars [OWASP] are the ones they stand for.
 * One that starts with `=`, `@`, a tab, a return or a line feed is a formula. One that starts with
 * `+` or `-` is a number or a phone number, or else:
 * - read by comma or by tab, it is refused when it goes on to any letter, bracket, bar, `!`, `@`
 *   or `$`, as before;
 * - read by semicolon or bar (A2B8), where a whole comma row can be one cell, it is refused only
 *   when it holds what a signed cell needs to do harm: a pipe, a reference to another file, or a
 *   call (`signedReach`). A sign before words, a sum or a cell of the same file runs nothing that
 *   reaches out, and is what "-12.50,Groceries" read by semicolons is (B2S1).
 */
function csvCellRisk(cell: string, separator = ","): CsvCellRisk | undefined {
  const shown = cell.normalize("NFKC");
  const first = shown[0];
  if (first === undefined) return undefined;
  if (formulaStarts.has(first)) return { starts: "formula", holds: undefined };
  if (first !== "+" && first !== "-") return undefined;
  if (plainNumber.test(shown) || phoneNumber.test(shown)) return undefined;
  if (separator === ";" || separator === "|") {
    const holds = signedReach(shown);
    return holds === undefined ? undefined : { starts: "sign", holds };
  }
  // A sign with nothing after it that could name a function, a cell or a program is only text.
  return /[A-Za-z(|!@$]/u.test(shown)
    ? { starts: "sign", holds: undefined }
    : undefined;
}

/** Whether a CSV cell is only text or a number to a spreadsheet that opens it (`csvCellRisk`). */
export function csvCellIsSafe(cell: string, separator = ",") {
  return csvCellRisk(cell, separator) === undefined;
}

/**
 * Cells of a CSV, quotes and all, in order, with where each sits. Enough to judge each cell. A row
 * ends at a line feed or a CRLF, and, with `loneReturnEndsRow`, at a carriage return alone too, as
 * old Mac files end rows and the rfc4180-bis draft allows [CR-ROWS] (B2V7).
 */
function* csvCells(
  text: string,
  separator = ",",
  loneReturnEndsRow = false
): Generator<{
  readonly cell: string;
  readonly row: number;
  readonly column: number;
}> {
  let cell = "";
  let quoted = false;
  let started = false;
  let row = 1;
  let column = 1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"' && !started) {
      quoted = true;
      started = true;
      continue;
    }
    if (char === separator) {
      yield { cell, row, column };
      cell = "";
      started = false;
      column += 1;
      continue;
    }
    if (
      char === "\n" ||
      (char === "\r" && (loneReturnEndsRow || text[index + 1] === "\n"))
    ) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      yield { cell, row, column };
      cell = "";
      started = false;
      row += 1;
      column = 1;
      continue;
    }
    cell += char;
    started = true;
  }
  if (started || cell !== "") yield { cell, row, column };
}

/** Why a file was refused: where, under which reading, and what the cell is. Nothing from it. */
export interface CsvRefusal extends CsvCellRisk {
  readonly row: number;
  readonly column: number;
  readonly reading: CsvReading;
  /** Read by semicolon or bar, the cell holds a comma: a comma file's whole row became one cell. */
  readonly wholeRow: boolean;
}

/**
 * The first refused cell by this separator. A file is read with a lone carriage return inside a
 * row, and again as a row's end, since which a spreadsheet does is not established [CR-ROWS]: a
 * file with no lone return reads the same both ways (B2V7).
 */
function firstRefusal(text: string, separator: string): CsvRefusal | undefined {
  const readings = /\r(?!\n)/u.test(text) ? [false, true] : [false];
  for (const loneReturnEndsRow of readings) {
    for (const found of csvCells(text, separator, loneReturnEndsRow)) {
      const risk = csvCellRisk(found.cell, separator);
      if (risk !== undefined) {
        return {
          row: found.row,
          column: found.column,
          reading: readingOf(separator),
          ...risk,
          wholeRow:
            (separator === ";" || separator === "|") &&
            found.cell.includes(","),
        };
      }
    }
  }
  return undefined;
}

/** The first cell of a CSV a spreadsheet would run, by its row and column, or undefined. */
export function riskyCsvCell(text: string, separator = ",") {
  const refusal = firstRefusal(text, separator);
  return refusal === undefined
    ? undefined
    : { row: refusal.row, column: refusal.column };
}

/**
 * The first cell of a whole file a spreadsheet would run, read as a spreadsheet would open it: a
 * TSV by tabs, and a CSV by commas, or by semicolons or bars, as a spreadsheet set to a locale that
 * writes "1,5" opens one (A2B8), with the reading that found it.
 */
export function csvRefusal(
  text: string,
  extension: "csv" | "tsv"
): CsvRefusal | undefined {
  const separators = extension === "tsv" ? ["\t"] : [",", ";", "|"];
  for (const separator of separators) {
    const refusal = firstRefusal(text, separator);
    if (refusal) return refusal;
  }
  return undefined;
}

/** The same, by its row and column alone. */
export function riskyCsv(text: string, extension: "csv" | "tsv") {
  const refusal = csvRefusal(text, extension);
  return refusal === undefined
    ? undefined
    : { row: refusal.row, column: refusal.column };
}
