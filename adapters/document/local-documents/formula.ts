/**
 * The value of a made sheet's own formula, worked out here so the file carries it (decision MOF1).
 * A quick preview, a phone's viewer and our own read-back show a formula cell's stored value and
 * never compute one, so a formula written without its value reads as an empty cell. This computes
 * the short list the port allows (SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, ROUND, IF, SUMIF, COUNTIF,
 * AVERAGEIF) over the sheet's own cells, as Excel does, and IronCalc checks the same file to the
 * cent in the machine (the runner lane). Anything it cannot compute leaves the value out, and the
 * workbook asks every spreadsheet to compute it again when it opens.
 */

/** A cell's value: a number, words, a truth, nothing, or an error. */
export type FormulaValue =
  | { readonly kind: "number"; readonly number: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "truth"; readonly truth: boolean }
  | { readonly kind: "empty" }
  | { readonly kind: "error"; readonly error: string };

type FormulaError = Extract<FormulaValue, { kind: "error" }>;

/** A block of cells, as SUM or SUMIF takes one, in reading order. */
interface CellBlock {
  readonly kind: "block";
  readonly values: readonly FormulaValue[];
}

type Operand = FormulaValue | CellBlock;

/** The sheet as the formula sees it: a cell by its column (from 0) and row (from 1). */
export type CellReader = (column: number, row: number) => FormulaValue;

export const formulaNumber = (number: number): FormulaValue => ({
  kind: "number",
  number,
});
export const formulaText = (text: string): FormulaValue => ({
  kind: "text",
  text,
});
const truthOf = (truth: boolean): FormulaValue => ({ kind: "truth", truth });
const empty: FormulaValue = Object.freeze({ kind: "empty" });
const fail = (error: string): FormulaError => ({ kind: "error", error });

class Unsupported extends Error {}

function columnIndex(letters: string) {
  let index = 0;
  for (const letter of letters.toUpperCase()) {
    index = index * 26 + letter.charCodeAt(0) - 64;
  }
  return index - 1;
}

type Token =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "cell"; readonly column: number; readonly row: number }
  | {
      readonly kind: "range";
      readonly from: readonly [number, number];
      readonly to: readonly [number, number];
    }
  | { readonly kind: "name"; readonly value: string }
  | { readonly kind: "op"; readonly value: string };

const cellRef = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})/u;
const columnRef = /^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})(?![A-Za-z0-9])/u;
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
  "(",
  ")",
  ",",
] as const;

/** A string literal at the start of `rest`, with "" for a quote inside it, and how far it ran. */
function stringAt(rest: string) {
  let value = "";
  let index = 1;
  for (;;) {
    const next = rest.indexOf('"', index);
    if (next === -1) throw new Unsupported("an unclosed string");
    value += rest.slice(index, next);
    if (rest[next + 1] !== '"') return { value, length: next + 1 };
    value += '"';
    index = next + 2;
  }
}

/** A reference at the start of `rest`: a whole column, a block, or one cell. */
function referenceAt(rest: string, lastRow: number) {
  const whole = columnRef.exec(rest);
  if (whole) {
    return {
      token: {
        kind: "range",
        from: [columnIndex(whole[1] ?? "A"), 1],
        to: [columnIndex(whole[2] ?? "A"), lastRow],
      },
      length: whole[0].length,
    } as const;
  }
  const cell = cellRef.exec(rest);
  // LOG10( is a function's name, never a cell.
  if (!cell || /^[A-Za-z0-9_.]*\(/u.test(rest.slice(cell[0].length))) {
    return undefined;
  }
  const from = [columnIndex(cell[1] ?? "A"), Number(cell[2])] as const;
  const after = rest.slice(cell[0].length);
  const second = after.startsWith(":") ? cellRef.exec(after.slice(1)) : null;
  if (second) {
    return {
      token: {
        kind: "range",
        from,
        to: [columnIndex(second[1] ?? "A"), Number(second[2])],
      },
      length: cell[0].length + 1 + second[0].length,
    } as const;
  }
  return {
    token: { kind: "cell", column: from[0], row: from[1] },
    length: cell[0].length,
  } as const;
}

function tokens(text: string, lastRow: number): Token[] {
  const out: Token[] = [];
  let at = 0;
  while (at < text.length) {
    const rest = text.slice(at);
    const char = rest[0] ?? "";
    if (/\s/u.test(char)) {
      at += 1;
      continue;
    }
    if (char === '"') {
      const literal = stringAt(rest);
      out.push({ kind: "string", value: literal.value });
      at += literal.length;
      continue;
    }
    const reference = referenceAt(rest, lastRow);
    if (reference) {
      out.push(reference.token);
      at += reference.length;
      continue;
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/u.exec(rest);
    if (number) {
      out.push({ kind: "number", value: Number(number[0]) });
      at += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_.]*/u.exec(rest);
    if (name) {
      out.push({ kind: "name", value: name[0].toUpperCase() });
      at += name[0].length;
      continue;
    }
    const op = operators.find((candidate) => rest.startsWith(candidate));
    if (op === undefined) throw new Unsupported(`"${char}"`);
    out.push({ kind: "op", value: op });
    at += op.length;
  }
  return out;
}

/** A number as arithmetic reads one: words that are a number count, other words do not. */
function asNumber(value: FormulaValue): number | FormulaError {
  switch (value.kind) {
    case "error":
      return value;
    case "empty":
      return 0;
    case "truth":
      return value.truth ? 1 : 0;
    case "number":
      return value.number;
    default: {
      const trimmed = value.text.trim();
      return trimmed !== "" && Number.isFinite(Number(trimmed))
        ? Number(trimmed)
        : fail("#VALUE!");
    }
  }
}

function asText(value: FormulaValue) {
  switch (value.kind) {
    case "empty":
      return "";
    case "truth":
      return value.truth ? "TRUE" : "FALSE";
    case "number":
      return String(value.number);
    case "text":
      return value.text;
    default:
      return value.error;
  }
}

/** Excel's order between kinds: numbers, then words, then truths. */
function rank(value: FormulaValue) {
  if (value.kind === "number" || value.kind === "empty") return 0;
  return value.kind === "text" ? 1 : 2;
}

function difference(left: FormulaValue, right: FormulaValue) {
  if (rank(left) !== rank(right)) return rank(left) - rank(right);
  if (left.kind === "text" && right.kind === "text") {
    return left.text.toLowerCase().localeCompare(right.text.toLowerCase());
  }
  const a = asNumber(left);
  const b = asNumber(right);
  return (a instanceof Object ? 0 : a) - (b instanceof Object ? 0 : b);
}

function compare(left: FormulaValue, right: FormulaValue, op: string) {
  const by = difference(left, right);
  switch (op) {
    case "=":
      return by === 0;
    case "<>":
      return by !== 0;
    case "<":
      return by < 0;
    case ">":
      return by > 0;
    case "<=":
      return by <= 0;
    default:
      return by >= 0;
  }
}

/** Excel's ROUND: half away from zero, on the decimal the number is written as. */
function roundHalfAway(value: number, digits: number) {
  const factor = 10 ** digits;
  const shifted = Math.abs(value) * factor;
  const rounded = Math.round(Number(shifted.toPrecision(15)));
  return (Math.sign(value) * rounded) / factor;
}

const isBlank = (value: FormulaValue) =>
  value.kind === "empty" || (value.kind === "text" && value.text === "");

/** A pattern from a criterion's words: `*` any run, `?` one character, `~` before either is it. */
function wildcard(words: string) {
  const escaped = words
    .replaceAll(/[.+^${}()|[\]\\]/gu, String.raw`\$&`)
    .replaceAll(/~\*|~\?|\*|\?/gu, (wild) =>
      wild === "*" ? ".*" : wild === "?" ? "." : `\\${wild.slice(1)}`
    );
  return new RegExp(`^${escaped}$`, "isu");
}

/** A SUMIF or COUNTIF criterion, as Excel reads one: `>100`, `<>done`, `a*`, or a value. */
function matcher(criterion: FormulaValue): (value: FormulaValue) => boolean {
  if (criterion.kind === "number" || criterion.kind === "truth") {
    return (value) => compare(value, criterion, "=");
  }
  const found = /^(<>|<=|>=|=|<|>)?(.*)$/su.exec(asText(criterion));
  const op = found?.[1] ?? "=";
  const operand = found?.[2] ?? "";
  if (operand.trim() !== "" && Number.isFinite(Number(operand))) {
    const wanted = formulaNumber(Number(operand));
    return (value) => value.kind === "number" && compare(value, wanted, op);
  }
  if (op === "=" || op === "<>") {
    const pattern = wildcard(operand);
    const blank = operand === "";
    const hit = (value: FormulaValue) =>
      blank ? isBlank(value) : pattern.test(asText(value));
    return op === "=" ? hit : (value) => !hit(value);
  }
  const wanted = formulaText(operand);
  return (value) => value.kind === "text" && compare(value, wanted, op);
}

function flat(args: readonly Operand[]) {
  return args.flatMap((arg) =>
    arg.kind === "block"
      ? arg.values.map((value) => ({ value, fromBlock: true }))
      : [{ value: arg, fromBlock: false }]
  );
}

/** The numbers SUM, AVERAGE, MIN, MAX and COUNT read: a block's numbers, and each value given. */
function numbersOf(args: readonly Operand[]): number[] | FormulaError {
  const numbers: number[] = [];
  for (const { value, fromBlock } of flat(args)) {
    if (value.kind === "error") return value;
    if (fromBlock) {
      if (value.kind === "number") numbers.push(value.number);
      continue;
    }
    const number = asNumber(value);
    if (number instanceof Object) return number;
    numbers.push(number);
  }
  return numbers;
}

function single(arg: Operand | undefined): FormulaValue {
  if (arg === undefined) return empty;
  if (arg.kind !== "block") return arg;
  return arg.values.length === 1 ? (arg.values[0] ?? empty) : fail("#VALUE!");
}

const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0);

const average = (values: readonly number[]) =>
  values.length === 0
    ? fail("#DIV/0!")
    : formulaNumber(sum(values) / values.length);

/** SUMIF and AVERAGEIF: the numbers beside each cell the criterion picks. */
function picked(args: readonly Operand[]): number[] | FormulaError {
  const [where, criterion, summed] = args;
  if (where?.kind !== "block") return fail("#VALUE!");
  const matches = matcher(single(criterion));
  const values = summed?.kind === "block" ? summed.values : where.values;
  const numbers: number[] = [];
  where.values.forEach((value, index) => {
    const taken = values[index];
    if (matches(value) && taken?.kind === "number") numbers.push(taken.number);
  });
  return numbers;
}

/** Applies a function over numbers to what a SUM-like function reads, or passes its error on. */
function overNumbers(
  args: readonly Operand[],
  read: (args: readonly Operand[]) => number[] | FormulaError,
  then: (numbers: readonly number[]) => FormulaValue
): FormulaValue {
  const numbers = read(args);
  return Array.isArray(numbers) ? then(numbers) : numbers;
}

function ifValue(args: readonly Operand[]): FormulaValue {
  const test = single(args[0]);
  if (test.kind === "error") return test;
  let truth: boolean | undefined;
  if (test.kind === "text") {
    const upper = test.text.toUpperCase();
    truth = upper === "TRUE" ? true : upper === "FALSE" ? false : undefined;
  } else {
    truth = asNumber(test) !== 0;
  }
  if (truth === undefined) return fail("#VALUE!");
  const chosen = truth ? args[1] : args[2];
  return chosen === undefined ? truthOf(truth) : single(chosen);
}

function roundValue(args: readonly Operand[]): FormulaValue {
  const value = asNumber(single(args[0]));
  const digits = asNumber(single(args[1] ?? formulaNumber(0)));
  if (value instanceof Object) return value;
  if (digits instanceof Object) return digits;
  return formulaNumber(roundHalfAway(value, Math.trunc(digits)));
}

const functions: ReadonlyMap<
  string,
  (args: readonly Operand[]) => FormulaValue
> = new Map([
  ["SUM", (args) => overNumbers(args, numbersOf, (n) => formulaNumber(sum(n)))],
  ["AVERAGE", (args) => overNumbers(args, numbersOf, average)],
  [
    "MIN",
    (args) =>
      overNumbers(args, numbersOf, (n) =>
        formulaNumber(n.length === 0 ? 0 : Math.min(...n))
      ),
  ],
  [
    "MAX",
    (args) =>
      overNumbers(args, numbersOf, (n) =>
        formulaNumber(n.length === 0 ? 0 : Math.max(...n))
      ),
  ],
  [
    "COUNT",
    (args) =>
      formulaNumber(
        flat(args).filter(({ value, fromBlock }) =>
          fromBlock
            ? value.kind === "number"
            : !(asNumber(value) instanceof Object)
        ).length
      ),
  ],
  [
    "COUNTA",
    (args) =>
      formulaNumber(flat(args).filter(({ value }) => !isBlank(value)).length),
  ],
  ["ROUND", roundValue],
  ["IF", ifValue],
  ["SUMIF", (args) => overNumbers(args, picked, (n) => formulaNumber(sum(n)))],
  [
    "COUNTIF",
    (args) => {
      const [where, criterion] = args;
      if (where?.kind !== "block") return fail("#VALUE!");
      const matches = matcher(single(criterion));
      return formulaNumber(where.values.filter(matches).length);
    },
  ],
  ["AVERAGEIF", (args) => overNumbers(args, picked, average)],
]);

/** Precedence climbing over the tokens, in Excel's order: comparison, &, + -, * /, ^, unary, %. */
class Parser {
  #at = 0;
  readonly #list: readonly Token[];
  readonly #read: CellReader;

  constructor(list: readonly Token[], read: CellReader) {
    this.#list = list;
    this.#read = read;
  }

  run(): FormulaValue {
    const value = single(this.comparison());
    if (this.#at !== this.#list.length) {
      throw new Unsupported("trailing input");
    }
    return value;
  }

  private peekOp(...ops: string[]) {
    const token = this.#list[this.#at];
    return token?.kind === "op" && ops.includes(token.value)
      ? token.value
      : undefined;
  }

  private expect(op: string) {
    if (this.peekOp(op) === undefined) throw new Unsupported(`a missing ${op}`);
    this.#at += 1;
  }

  private comparison(): Operand {
    let left = this.concat();
    for (;;) {
      const op = this.peekOp("=", "<>", "<", ">", "<=", ">=");
      if (op === undefined) return left;
      this.#at += 1;
      const right = single(this.concat());
      const value = single(left);
      if (value.kind === "error") return value;
      if (right.kind === "error") return right;
      left = truthOf(compare(value, right, op));
    }
  }

  private concat(): Operand {
    let left = this.additive();
    while (this.peekOp("&") !== undefined) {
      this.#at += 1;
      const right = single(this.additive());
      const value = single(left);
      if (value.kind === "error") return value;
      if (right.kind === "error") return right;
      left = formulaText(asText(value) + asText(right));
    }
    return left;
  }

  private arithmetic(
    next: () => Operand,
    ops: readonly string[],
    apply: (op: string, a: number, b: number) => FormulaValue
  ): Operand {
    let left = next();
    for (;;) {
      const op = this.peekOp(...ops);
      if (op === undefined) return left;
      this.#at += 1;
      const a = asNumber(single(left));
      const b = asNumber(single(next()));
      if (a instanceof Object) return a;
      if (b instanceof Object) return b;
      left = apply(op, a, b);
    }
  }

  private additive(): Operand {
    return this.arithmetic(
      () => this.multiplicative(),
      ["+", "-"],
      (op, a, b) => formulaNumber(op === "+" ? a + b : a - b)
    );
  }

  private multiplicative(): Operand {
    return this.arithmetic(
      () => this.power(),
      ["*", "/"],
      (op, a, b) => {
        if (op === "*") return formulaNumber(a * b);
        return b === 0 ? fail("#DIV/0!") : formulaNumber(a / b);
      }
    );
  }

  private power(): Operand {
    return this.arithmetic(
      () => this.unary(),
      ["^"],
      (_op, a, b) => formulaNumber(a ** b)
    );
  }

  private unary(): Operand {
    const op = this.peekOp("-", "+");
    if (op === undefined) return this.percent();
    this.#at += 1;
    const value = asNumber(single(this.unary()));
    if (value instanceof Object) return value;
    return formulaNumber(op === "-" ? -value : value);
  }

  private percent(): Operand {
    let value = this.primary();
    while (this.peekOp("%") !== undefined) {
      this.#at += 1;
      const number = asNumber(single(value));
      value = number instanceof Object ? number : formulaNumber(number / 100);
    }
    return value;
  }

  private block(token: Extract<Token, { kind: "range" }>): CellBlock {
    const [c1, r1] = token.from;
    const [c2, r2] = token.to;
    if ((Math.abs(c2 - c1) + 1) * (Math.abs(r2 - r1) + 1) > 1_000_000) {
      throw new Unsupported("a range too large");
    }
    const values: FormulaValue[] = [];
    for (let row = Math.min(r1, r2); row <= Math.max(r1, r2); row += 1) {
      for (
        let column = Math.min(c1, c2);
        column <= Math.max(c1, c2);
        column += 1
      ) {
        values.push(this.#read(column, row));
      }
    }
    return { kind: "block", values };
  }

  private call(name: string): Operand {
    if (name === "TRUE" || name === "FALSE") return truthOf(name === "TRUE");
    const fn = functions.get(name);
    if (fn === undefined || this.peekOp("(") === undefined) {
      throw new Unsupported(name);
    }
    this.#at += 1;
    const args: Operand[] = [];
    if (this.peekOp(")") === undefined) {
      for (;;) {
        args.push(this.comparison());
        if (this.peekOp(",") === undefined) break;
        this.#at += 1;
      }
    }
    this.expect(")");
    return fn(args);
  }

  private primary(): Operand {
    const token = this.#list[this.#at];
    this.#at += 1;
    if (token === undefined) throw new Unsupported("an empty formula");
    switch (token.kind) {
      case "number":
        return formulaNumber(token.value);
      case "string":
        return formulaText(token.value);
      case "cell":
        return this.#read(token.column, token.row);
      case "range":
        return this.block(token);
      case "name":
        return this.call(token.value);
      default: {
        if (token.value !== "(") throw new Unsupported(token.value);
        const inner = this.comparison();
        this.expect(")");
        return inner;
      }
    }
  }
}

/**
 * A formula's value over the sheet `read` shows, or undefined when this cannot compute it the way
 * a spreadsheet would. `lastRow` is where a whole column (`B:B`) stops.
 */
export function evaluateFormula(
  formula: string,
  read: CellReader,
  lastRow: number
): FormulaValue | undefined {
  try {
    const text = formula.startsWith("=") ? formula.slice(1) : formula;
    const value = new Parser(tokens(text, lastRow), read).run();
    return value.kind === "number" && !Number.isFinite(value.number)
      ? fail("#NUM!")
      : value;
  } catch (cause) {
    if (cause instanceof Unsupported) return undefined;
    throw cause;
  }
}
