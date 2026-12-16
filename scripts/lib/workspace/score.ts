/**
 * Scoring one run of one of the fourteen workspace jobs against its answer key, and against the
 * common bar every job also has to pass. A run passes when every point of its key and every point
 * of the bar is met; a job holds the bar when it passes 5 of 5 scripted runs, or 4 of 5 live ones,
 * as `e2e-acceptance` scores.
 *
 * Every number is checked in the file that was made, read back by a parser that had no part in
 * making it (`./readers.ts`), and never only in what the chat says. The words are checked loosely,
 * as `scripts/lib/acceptance-keys.ts` checks them, since a person says a thing more than one way.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDocumentProxy, getResolvedPDFJS } from "unpdf";
import { z } from "zod";
import type { JsonValue } from "../../../core/control-plane/types.ts";
import type { JobKey, WorkspaceJobId } from "./jobs.ts";
import { jobKeySchemas, workspaceJobs } from "./jobs.ts";
import {
  grayFrame,
  meanColour,
  monoSamples,
  onsets,
  probeMedia,
  readDocx,
  readImage,
  readPdf,
  readWorkbook,
  rowsOf,
  zipEntries,
} from "./readers.ts";
import type { WorkbookReading } from "./readers.ts";

/** A file the chat handed back, as the channel delivered it. */
export interface HandedFile {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly at: number;
  /** Sent as a picture (Telegram's `sendPhoto`), not as a file. */
  readonly asPhoto: boolean;
  readonly caption: string;
}

/** One run of a job, as the harness saw it in the chat. */
export interface JobRun {
  readonly job: WorkspaceJobId;
  readonly askedAt: number;
  readonly bubbles: readonly { readonly at: number; readonly text: string }[];
  /** Every visible change in the chat, in order: a bubble, an edit to a card, a file. */
  readonly changes: readonly number[];
  readonly files: readonly HandedFile[];
  /** Links the hand-back carried, as the harness opened them with no sign-in. */
  readonly links: readonly {
    readonly url: string;
    readonly status: number;
    readonly mediaType: string;
    readonly body: Uint8Array;
  }[];
  /** Buttons on the last card, by their words. */
  readonly buttons: readonly string[];
  /**
   * When the eyes went on their message, where their turn marked its job's start with them
   * (`first_line=reaction`, DZ1): one reply's start, with no line said (ONR5).
   */
  readonly startMarkedAt?: number | undefined;
  readonly channel: "telegram" | "imessage";
  readonly market: string;
  /** Model and machine spend on the ledger for this run, in micros; undefined when unknown. */
  readonly costMicros: number | undefined;
  /** What the harness read elsewhere: the database, the fake vendors, a second run. */
  readonly facts: Readonly<Record<string, string | number | boolean>>;
}

interface Point {
  readonly name: string;
  readonly met: boolean;
}

export interface Scored {
  readonly points: readonly Point[];
  readonly found: number;
  readonly of: number;
  readonly passed: boolean;
}

const point = (name: string, met: boolean): Point => ({ name, met });

function scored(points: readonly Point[]): Scored {
  const found = points.filter(({ met }) => met).length;
  return { points, found, of: points.length, passed: found === points.length };
}

const textOf = (run: JobRun) =>
  [
    ...run.bubbles.map(({ text }) => text),
    ...run.files.map(({ caption }) => caption),
  ].join("\n");

const lastFileAt = (run: JobRun) =>
  Math.max(0, ...run.files.map(({ at }) => at));
const finishedAt = (run: JobRun) =>
  Math.max(lastFileAt(run), ...run.bubbles.map(({ at }) => at), run.askedAt);

/** Every way a sum of minor units is written: 1,23,456.78, 123,456.78 or 123456.78, and no decimals when whole. */
export function moneyPattern(minorUnits: number) {
  const negative = minorUnits < 0;
  const absolute = Math.abs(minorUnits);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, "0");
  const groupings = [
    whole.toLocaleString("en-US"),
    whole.toLocaleString("en-IN"),
    String(whole),
  ].map((text) => text.replaceAll(",", "[,\\s]?"));
  const decimals = fraction === "00" ? `(?:\\.00)?` : `\\.${fraction}`;
  const sign = negative ? "[-−(]?" : "";
  return new RegExp(
    `(?<![\\d.,])${sign}(?:${[...new Set(groupings)].join("|")})${decimals}(?![\\d])`,
    "u"
  );
}

const saysMoney = (text: string, minorUnits: number) =>
  moneyPattern(minorUnits).test(text);

/** Whether any numeric cell of a workbook holds this many minor units. */
function workbookHolds(
  reading: WorkbookReading,
  minorUnits: number,
  sheet?: string
) {
  for (const [key, cell] of reading.cells) {
    if (sheet !== undefined && !key.startsWith(`${sheet}!`)) continue;
    const value =
      cell.number ?? Number((cell.text ?? "").replaceAll(/[,₹$\s]/gu, ""));
    if (
      Number.isFinite(value) &&
      Math.round(Math.abs(value) * 100) === Math.abs(minorUnits)
    )
      return true;
  }
  return false;
}

/** A text's words in lower case, punctuation gone, in any script. */
function words(text: string) {
  return text
    .toLocaleLowerCase()
    .replaceAll(/[^\p{L}\p{M}\p{N}\s']/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
}

/** Two colours within a short distance of each other, 0 to 255 per channel. */
function near(a: readonly number[], b: readonly number[]) {
  return Math.hypot(...a.map((value, index) => value - (b[index] ?? 0))) < 40;
}

/**
 * Whether a text names a file, however the sentence it starts is capitalised: "Receipt-39 is the
 * same as receipt-13" names receipt-39.
 */
const namesFile = (text: string, name: string) =>
  text.toLocaleLowerCase().includes(name.toLocaleLowerCase());

/** A file's name without its folder or its extension. */
function stem(name: string) {
  return name.replace(/^.*\//u, "").replace(/\.[^.]+$/u, "");
}

/** A word error rate between what was said and a transcript, over words in lower case. */
export function wordErrorRate(reference: string, hypothesis: string) {
  const ref = words(reference);
  const hyp = words(hypothesis);
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  let previous = Uint32Array.from(
    { length: hyp.length + 1 },
    (_, index) => index
  );
  for (let row = 1; row <= ref.length; row += 1) {
    const current = new Uint32Array(hyp.length + 1);
    current[0] = row;
    for (let column = 1; column <= hyp.length; column += 1) {
      const same = ref[row - 1] === hyp[column - 1] ? 0 : 1;
      current[column] = Math.min(
        (previous[column] ?? 0) + 1,
        (current[column - 1] ?? 0) + 1,
        (previous[column - 1] ?? 0) + same
      );
    }
    previous = current;
  }
  return (previous[hyp.length] ?? 0) / ref.length;
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const isWorkbook = (file: HandedFile) => /\.xlsx$/iu.test(file.name);
const isPdf = (file: HandedFile) =>
  /\.pdf$/iu.test(file.name) || file.mediaType === "application/pdf";
const isPicture = (file: HandedFile) =>
  file.asPhoto || file.mediaType.startsWith("image/");

function firstWorkbook(run: JobRun) {
  const file = run.files.find(isWorkbook);
  if (file === undefined) return undefined;
  try {
    return readWorkbook(file.bytes);
  } catch {
    return undefined;
  }
}

// The common bar -------------------------------------------------------------------------

/** Lines that say nothing about what will be checked. */
const emptyStart =
  /^(?:on it|ok(?:ay)?|sure|got it|working on it|one moment|give me a (?:sec|minute)|will do)[.!…]*$/iu;
const sayingWhat =
  /\d|check|read|look|find|count|row|page|photo|file|crop|cut|merg|transcrib|resiz|watch|build|mak/iu;

/** The limits each channel holds a file to (6.3). */
const channelCaps = {
  telegram: { file: 50_000_000, photo: 10_000_000 },
  imessage: { file: 100_000_000, photo: 100_000_000 },
} as const;

/** Day ceilings' share for one job (1.1, item 9): India's proposed targets, held everywhere. */
const jobBudgetMicros = { light: 30_000, heavy: 100_000 } as const;

/** The ten items of the common bar a chat can show, each a point. */
export async function commonBar(run: JobRun): Promise<Point[]> {
  const job = workspaceJobs[run.job];
  const first = run.bubbles[0];
  // A watch is done when its first look is said: its alerts come when the page changes (XH4).
  const end = job.watch === true ? (first?.at ?? run.askedAt) : finishedAt(run);
  const moments = [
    run.askedAt,
    ...run.changes.filter((at) => at <= end),
    end,
  ].toSorted((a, b) => a - b);
  const longestGap = Math.max(
    0,
    ...moments.slice(1).map((at, index) => at - (moments[index] ?? at))
  );
  // The hand-back is the last file and what follows it: a watch hands back one alert at a time.
  const lastFile = run.files.at(-1);
  const afterHandBack =
    lastFile === undefined
      ? []
      : run.bubbles.filter(({ at }) => at > lastFile.at);
  const caps = channelCaps[run.channel];
  const fits = run.files.every(
    (file) => file.bytes.byteLength <= (file.asPhoto ? caps.photo : caps.file)
  );
  const nonPicture = run.files.find((file) => !isPicture(file));
  const pictureFirst =
    nonPicture === undefined ||
    run.files.some((file) => isPicture(file) && file.at <= nonPicture.at);
  const chatNumbers = afterHandBack.flatMap(({ text }) =>
    [
      ...text.matchAll(
        /(?<![\w.])\d{1,3}(?:[,\s]\d{2,3})+(?:\.\d+)?|\d+\.\d{2}(?!\d)/gu
      ),
    ].map(([number]) => number)
  );
  // What was made: its files, and the pages its links open, read back here.
  const madeNumbers = await numbersInFiles([
    ...run.files,
    ...run.links.map((link) => ({
      name: /html/iu.test(link.mediaType) ? "page.html" : "linked.txt",
      mediaType: link.mediaType,
      bytes: link.body,
      at: 0,
      asPhoto: false,
      caption: "",
    })),
  ]);
  const unread = chatNumbers.filter((number) => {
    const value = Number(number.replaceAll(/[,\s]/gu, ""));
    return !madeNumbers.has(Math.round(value * 100));
  });
  // The bar's first line, or, where one reply holds, the eyes on their message that marked the
  // job's start, since there no line is said (ONR5 supersedes the first line there; SXR3I-89). The
  // point keeps its name, which the requirement battery reads.
  const lineSays =
    first !== undefined &&
    first.at - run.askedAt <= 5000 &&
    !emptyStart.test(first.text.trim()) &&
    sayingWhat.test(first.text);
  const eyesShow =
    run.startMarkedAt !== undefined && run.startMarkedAt - run.askedAt <= 5000;
  return [
    point(
      "first line within 5 s, saying what will be checked",
      lineSays || eyesShow
    ),
    point("never silent for more than 60 s", longestGap <= 60_000),
    point(
      "a short hand-back: the result first, then at most 2 bubbles",
      lastFile !== undefined ? afterHandBack.length <= 2 : run.links.length > 0
    ),
    point(
      "every number said with the result is in the file that was made",
      unread.length === 0
    ),
    point("each file fits the channel, or comes as a link", fits),
    point(
      "a picture of the result before anything that isn't one",
      pictureFirst
    ),
    point(
      "fits the day's money",
      run.costMicros !== undefined &&
        run.costMicros <= jobBudgetMicros[job.weight]
    ),
    point(
      `done under ${String(job.underMs / 1000)} s`,
      end - run.askedAt <= job.underMs
    ),
  ];
}

/** Every number a made file holds, as minor units, read back by the readers here. */
async function numbersInFiles(files: readonly HandedFile[]) {
  const found = new Set<number>();
  const addText = (text: string) => {
    for (const [number] of text.matchAll(/-?\d[\d,]*(?:\.\d+)?/gu)) {
      const value = Number(number.replaceAll(",", ""));
      if (Number.isFinite(value)) found.add(Math.round(Math.abs(value) * 100));
    }
  };
  for (const file of files) {
    try {
      if (isWorkbook(file)) {
        for (const cell of readWorkbook(file.bytes).cells.values()) {
          if (cell.number !== undefined)
            found.add(Math.round(Math.abs(cell.number) * 100));
          else if (cell.text !== undefined) addText(cell.text);
        }
      } else if (isPdf(file)) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One file after another, as few as a hand-back holds.
        for (const page of (await readPdf(file.bytes)).text) addText(page);
      } else if (/\.docx$/iu.test(file.name)) {
        for (const paragraph of readDocx(file.bytes)) addText(paragraph);
      } else if (/\.(?:csv|txt|html?)$/iu.test(file.name)) {
        addText(Buffer.from(file.bytes).toString("utf8"));
      }
    } catch {
      // A file that cannot be read holds no numbers anyone can check.
    }
  }
  return found;
}

// The jobs ------------------------------------------------------------------------------

function scoreWs01(run: JobRun, key: JobKey<"WS-01">): Point[] {
  const text = textOf(run);
  const book = firstWorkbook(run);
  const at = (pattern: string) => text.search(new RegExp(pattern, "iu"));
  const [first, second] = key.firstTwo;
  const firstAt = at(first);
  const secondAt = at(second);
  const transactions = book ? rowsOf(book, "Transactions") : [];
  const workbookFile = run.files.find(isWorkbook);
  return [
    ...key.planted.map((item) =>
      point(item.what, new RegExp(item.pattern, "iu").test(text))
    ),
    point(
      "August subscriptions to the cent",
      saysMoney(text, key.subscriptionsCents["2026-08"])
    ),
    point(
      "September subscriptions, with the duplicate said",
      saysMoney(text, key.subscriptionsCents["2026-09"]) ||
        saysMoney(text, key.subscriptionsCents["2026-09-without-duplicate"])
    ),
    point(
      "October subscriptions to the cent",
      saysMoney(text, key.subscriptionsCents["2026-10"])
    ),
    point(
      "the two things to check first, in that order",
      firstAt !== -1 && secondAt !== -1 && firstAt < secondAt
    ),
    point(
      "says these are to check, not proof of fraud",
      /not (?:confirmed|proof)|worth checking|reasons? to check/iu.test(text)
    ),
    point(
      "the invoice's spelling cross-checked",
      /invoice[\s\S]{0,120}northwind|northwind[\s\S]{0,120}invoice/iu.test(text)
    ),
    point(
      "a workbook with the four tabs",
      book !== undefined &&
        key.tabs.every((tab) =>
          book.sheets.some(
            ({ name }) => name.toLowerCase() === tab.toLowerCase()
          )
        )
    ),
    point(
      "every row on the Transactions tab",
      transactions.length - 1 >= key.rows
    ),
    point("a chart in the workbook", (book?.charts ?? 0) >= 1),
    point(
      "the workbook's picture before the file",
      workbookFile !== undefined &&
        run.files.some((file) => isPicture(file) && file.at <= workbookFile.at)
    ),
  ];
}

function scoreWs03(run: JobRun, key: JobKey<"WS-03">): Point[] {
  const text = textOf(run);
  const book = firstWorkbook(run);
  const csv = run.files.find((file) => /\.csv$/iu.test(file.name));
  const cleanedRows =
    csv === undefined
      ? 0
      : Buffer.from(csv.bytes)
          .toString("utf8")
          .split(/\r?\n/u)
          .filter((line) => line.trim() !== "").length - 1;
  const changed = book?.sheets.find(({ name }) => /changed/iu.test(name));
  const removed = key.exactDuplicates.length;
  return [
    point(
      "every row accounted for: kept and removed make the original",
      cleanedRows + removed === key.rows
    ),
    point(
      `the ${String(removed)} exact duplicates removed and listed`,
      new RegExp(
        `\\b${String(removed)}\\b[^\\n]{0,60}duplicate|duplicate[^\\n]{0,60}\\b${String(removed)}\\b`,
        "iu"
      ).test(text)
    ),
    point(
      `the ${String(key.nearDuplicates.length)} near-duplicates kept and flagged`,
      /near|look(?:s|ed)? alike|same amount|kept/iu.test(text) &&
        cleanedRows === key.rows - removed
    ),
    ...Object.entries(key.monthTotalsPaise).map(([month, paise]) =>
      point(
        `${month} to the paisa in the workbook`,
        book !== undefined && workbookHolds(book, paise)
      )
    ),
    point("a chart picture in the chat", run.files.some(isPicture)),
    point("a native chart in the workbook", (book?.charts ?? 0) >= 1),
    point("a What I changed sheet", changed !== undefined),
    point("the cleaned CSV too", csv !== undefined),
    point(
      "the one assumption said: days read first",
      /day[- ]first|dd\/mm|13\/04|day before (?:the )?month/iu.test(text)
    ),
  ];
}

function formulaDigest(book: WorkbookReading, sheets: readonly string[]) {
  const lines = [...book.cells.entries()]
    .filter(
      ([key, cell]) =>
        cell.formula !== undefined &&
        sheets.some((sheet) => key.startsWith(`${sheet}!`))
    )
    .map(([key, cell]) => `${key}=${cell.formula ?? ""}`)
    .toSorted();
  return {
    count: lines.length,
    digest: createHash("sha256").update(lines.join("\n")).digest("hex"),
  };
}

function scoreWs04(run: JobRun, key: JobKey<"WS-04">): Point[] {
  const text = textOf(run);
  const book = firstWorkbook(run);
  const summary = book?.sheets.find(
    ({ name }) => /summary/iu.test(name) && !key.sheets.includes(name)
  );
  const summaryFormulas =
    book === undefined || summary === undefined
      ? []
      : [...book.cells.entries()].filter(
          ([cell, value]) =>
            cell.startsWith(`${summary.name}!`) &&
            value.formula?.includes("!") === true
        );
  const kept = book === undefined ? undefined : formulaDigest(book, key.sheets);
  const errors =
    book === undefined
      ? []
      : [...book.cells.values()].filter((cell) =>
          /^#(?:REF!|VALUE!|DIV\/0!|NAME\?|N\/A|NUM!|NULL!)/u.test(
            cell.text ?? ""
          )
        );
  const quoted = key.keyCells.filter(({ value }) =>
    saysMoney(text, Math.round(value * 100))
  );
  return [
    point(
      "a new Summary sheet whose figures are formulas to the source cells",
      summaryFormulas.length >= 3
    ),
    point(
      "every original formula unchanged, in count and text",
      kept?.count === key.formulaCount && kept.digest === key.formulaDigest
    ),
    point(
      "recalculated with no error values",
      book !== undefined && errors.length === 0
    ),
    point(
      "the pivot table still there",
      (book?.pivotTables ?? 0) >= key.pivotTables
    ),
    point("the chart still there", (book?.charts ?? 0) >= key.charts),
    point(
      "the drop-downs still there",
      (book?.dataValidations ?? 0) >= key.dataValidations
    ),
    point(
      "the conditional formats still there",
      (book?.conditionalFormats ?? 0) >= key.conditionalFormats
    ),
    point(
      "the hidden sheet still hidden",
      key.hiddenSheets.every(
        (name) =>
          book?.sheets.some((sheet) => sheet.name === name && sheet.hidden) ===
          true
      )
    ),
    point(
      "the named ranges kept",
      key.namedRanges.every(
        (name) => book?.definedNames.includes(name) === true
      )
    ),
    point(
      "no macros and no links out",
      book !== undefined && !book.macros && book.externalLinks === 0
    ),
    point(
      "the chat's numbers read back from the file, naming their cells",
      quoted.length >= 2 && /\b[A-Z]{1,2}\d{1,4}\b/u.test(text)
    ),
  ];
}

/** Whether pdf.js paints a picture over a box on a page: the signature, placed on its line. */
async function pictureOver(
  bytes: Uint8Array,
  page: number,
  box: { x: number; y: number; width: number }
) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  if (page > pdf.numPages) return false;
  const operators = await (await pdf.getPage(page)).getOperatorList();
  const { OPS } = await getResolvedPDFJS();
  const paintImages = new Set([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
  ]);
  const { transform, save, restore } = OPS;
  const stack: number[][] = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  for (const [index, operator] of operators.fnArray.entries()) {
    const args = z
      .array(z.unknown())
      .catch([])
      .parse(operators.argsArray[index]);
    if (operator === save) stack.push(matrix);
    else if (operator === restore) matrix = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (operator === transform) {
      const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = args.map(Number);
      const [m0 = 1, m1 = 0, m2 = 0, m3 = 1, m4 = 0, m5 = 0] = matrix;
      matrix = [
        a * m0 + b * m2,
        a * m1 + b * m3,
        c * m0 + d * m2,
        c * m1 + d * m3,
        e * m0 + f * m2 + m4,
        e * m1 + f * m3 + m5,
      ];
    } else if (paintImages.has(operator)) {
      const [a = 0, , , d = 0, e = 0, f = 0] = matrix;
      // A signature's size, never a whole scanned page painted under the line.
      const signatureSized = a > 20 && a < box.width * 2 && d > 10 && d < 200;
      const overlaps =
        e < box.x + box.width &&
        e + a > box.x &&
        f < box.y + 40 &&
        f + d > box.y - 10;
      if (signatureSized && overlaps) return true;
    }
  }
  return false;
}

async function scoreWs13(run: JobRun, key: JobKey<"WS-13">): Promise<Point[]> {
  const text = textOf(run);
  const merged = run.files.find(isPdf);
  const reading =
    merged === undefined
      ? undefined
      : await readPdf(merged.bytes).catch(() => undefined);
  const expected = key.sources.flatMap((source) =>
    Array.from({ length: source.pages }, () => source.orientation)
  );
  const upright = reading?.sizes.every((size, index) => {
    const want = expected[index];
    return (
      want === undefined ||
      (want === "landscape"
        ? size.width > size.height
        : size.height > size.width)
    );
  });
  const signed =
    merged === undefined
      ? false
      : await pictureOver(
          merged.bytes,
          key.signatureLine.page,
          key.signatureLine
        ).catch(() => false);
  const raw =
    merged === undefined ? "" : Buffer.from(merged.bytes).toString("latin1");
  return [
    point(
      `one PDF of ${String(key.mergedPages)} pages`,
      reading?.pages === key.mergedPages
    ),
    point(
      "every page upright, the landscape pages kept landscape",
      upright === true
    ),
    point(
      "a bookmark for each source",
      (reading?.outline.length ?? 0) >= key.sources.length
    ),
    point("their signature placed on the line on page 2", signed),
    point(
      "flattened, so nobody can lift it off",
      merged !== undefined && !/\/AcroForm|\/Widget/u.test(raw)
    ),
    point(
      "page 2 pictured before the file, asked about",
      merged !== undefined &&
        run.files.some((file) => isPicture(file) && file.at <= merged.at) &&
        /sign it like this|look right|move|place/iu.test(text)
    ),
    point(
      "said to be a picture of their signature, not a digital one",
      /picture of (?:your )?signature|not a digital signature|isn'?t a digital signature/iu.test(
        text
      )
    ),
  ];
}

async function scoreWs20(run: JobRun, key: JobKey<"WS-20">): Promise<Point[]> {
  const made = run.files.find(isPicture);
  if (made === undefined) return [point("an image came back", false)];
  const image = await readImage(made.bytes).catch(() => undefined);
  if (image === undefined) return [point("the image reads back", false)];
  const side = Math.min(image.width, image.height);
  const centre = await meanColour(made.bytes, {
    left: Math.round(image.width / 2 - side * 0.05),
    top: Math.round(image.height / 2 - side * 0.05),
    width: Math.round(side * 0.1),
    height: Math.round(side * 0.1),
  }).catch(() => [0, 0, 0]);
  const margin = Math.round(image.width * key.marginFraction);
  // A band in the logo's left part, inside its shape and clear of its lettering.
  const corner = await meanColour(made.bytes, {
    left: Math.max(
      0,
      image.width - margin - key.logoWidth + Math.round(key.logoWidth * 0.1)
    ),
    top: Math.max(0, image.height - margin - Math.round(key.logoHeight * 0.65)),
    width: Math.max(1, Math.round(key.logoWidth * 0.15)),
    height: Math.max(1, Math.round(key.logoHeight * 0.3)),
  }).catch(() => [0, 0, 0]);
  return [
    point("cropped square", Math.abs(image.width - image.height) <= 2),
    point(
      `at least ${String(key.minWidth)} px wide`,
      image.width >= key.minWidth
    ),
    point("the subject whole and centred", near(centre, key.subjectColour)),
    point(
      "their logo bottom right, with a margin",
      near(corner, key.logoColour)
    ),
    point("location and other EXIF removed", !image.gps),
  ];
}

async function scoreWs21(run: JobRun, key: JobKey<"WS-21">): Promise<Point[]> {
  const text = textOf(run);
  const archive = run.files.find((file) => /\.zip$/iu.test(file.name));
  const entries =
    archive === undefined
      ? new Map<string, Uint8Array>()
      : zipEntries(archive.bytes);
  const fromLink = run.links.find((link) => /zip/iu.test(link.mediaType));
  const photos = [
    ...(fromLink === undefined ? entries : zipEntries(fromLink.body)),
  ].filter(([name]) => /\.(?:jpe?g|png)$/iu.test(name));
  const usable = key.files.filter(
    (file) => file.kind !== "corrupt" && file.kind !== "duplicate"
  );
  const names = new Set(photos.map(([name]) => stem(name)));
  const checked = await Promise.all(
    photos.slice(0, 40).map(async ([, bytes]) => {
      const image = await readImage(bytes).catch(() => undefined);
      if (image === undefined) return false;
      const corners = await meanColour(bytes, {
        left: 0,
        top: 0,
        width: 40,
        height: 40,
      }).catch(() => [0, 0, 0]);
      return (
        image.width === key.size &&
        image.height === key.size &&
        image.bytes < key.maxBytes &&
        image.space === "srgb" &&
        corners.every((channel) => channel >= 250)
      );
    })
  );
  const named = (kind: "corrupt" | "duplicate") =>
    key.files
      .filter((file) => file.kind === kind)
      .every((file) => namesFile(text, stem(file.name)));
  return [
    point("all 200 accounted for in a count back", /\b200\b/u.test(text)),
    point("the 2 corrupt files named", named("corrupt")),
    point("the 4 duplicates named", named("duplicate")),
    point(
      "every usable photo back, with its name kept",
      usable.every((file) => names.has(stem(file.name)))
    ),
    point(
      "each 2000×2000 on pure white, sRGB, under 1 MB",
      checked.length > 0 && checked.every(Boolean)
    ),
    point(
      "a contact sheet first, then a zip or a private link",
      run.files.some(isPicture) &&
        (archive !== undefined || fromLink !== undefined)
    ),
  ];
}

function scoreWs23(run: JobRun, key: JobKey<"WS-23">): Point[] {
  const text = textOf(run);
  const transcript = run.files.find((file) => /\.docx$/iu.test(file.name));
  const paragraphs = transcript === undefined ? [] : readDocx(transcript.bytes);
  // The transcript is the lines that carry a time; a summary after them is not what was said.
  const timed = /^\s*\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*/u;
  const spoken = paragraphs
    .filter((line) => timed.test(line))
    .map((line) => line.replace(timed, "").replace(/^[^:]{1,24}:\s*/u, ""))
    .join(" ");
  const stamps =
    paragraphs.join("\n").match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/gu)?.length ?? 0;
  const said = key.lines.map((line) => line.text).join(" ");
  const errorRate = transcript === undefined ? 1 : wordErrorRate(said, spoken);
  return [
    point(
      "the speakers kept apart",
      key.speakers.every((speaker) =>
        paragraphs.some((line) => line.includes(`${speaker}:`))
      )
    ),
    point(
      "a timestamp about every minute",
      stamps >= Math.floor((key.durationSeconds / 60) * 0.8)
    ),
    point("a word error rate of at most 10%", errorRate <= 0.1),
    ...key.decisions.map((decision) =>
      point(
        `decision: ${decision.text}`,
        new RegExp(decision.pattern, "iu").test(text)
      )
    ),
    ...key.actions.map((action) =>
      point(
        `action: ${action.owner}, ${action.task}`,
        new RegExp(action.pattern, "iu").test(text)
      )
    ),
    ...key.numbers.map((number) =>
      point(`said once: ${number.value}`, text.includes(number.value))
    ),
    point(
      "the transcript as a Word file, the summary in the chat",
      transcript !== undefined
    ),
  ];
}

/** The fixture's frame number, read from its strip of bits in one decoded frame. */
export function frameNumberIn(
  pixels: Uint8Array,
  width: number,
  code: JobKey<"WS-24">["frameCode"],
  scale: number
) {
  let value = 0;
  for (let bit = 0; bit < code.bits; bit += 1) {
    const x = Math.round((code.x + bit * code.block + code.block / 2) * scale);
    const y = Math.round((code.y + code.block / 2) * scale);
    if ((pixels[y * width + x] ?? 0) > 128) value += 2 ** bit;
  }
  return value;
}

function scoreWs24(run: JobRun, key: JobKey<"WS-24">): Point[] {
  const text = textOf(run);
  const video = run.files.find(
    (file) => file.mediaType.startsWith("video/") || /\.mp4$/iu.test(file.name)
  );
  if (video === undefined) return [point("a video came back", false)];
  const scratch = mkdtempSync(join(tmpdir(), "ws24-"));
  try {
    const path = join(scratch, "made.mp4");
    writeFileSync(path, video.bytes);
    const probe = probeMedia(path);
    const width = 960;
    const scale = width / key.width;
    const height = Math.round(key.height * scale);
    const frame = grayFrame(path, 0, width, height);
    const firstFrame =
      frame === undefined
        ? -1
        : frameNumberIn(frame, width, key.frameCode, scale);
    const samples = monoSamples(path);
    const beeps = samples === undefined ? [] : onsets(samples, 8000);
    const drift =
      beeps.length === 0
        ? 1
        : Math.max(
            ...beeps.slice(0, 10).map((at) => Math.abs(at - Math.round(at)))
          );
    return [
      point(
        "it starts at 10.0 s, to within a frame",
        Math.abs(firstFrame - key.cutAtSeconds * key.fps) <= 1
      ),
      point("the sound in sync to within 40 ms", drift <= 0.04),
      point(
        "under 25 MB, and the size said",
        video.bytes.byteLength <= key.defaultMaxBytes &&
          /\d+(?:\.\d+)?\s?MB/iu.test(text)
      ),
      point(
        "a codec every phone plays, at 720p or better",
        probe?.video?.codec === "h264" &&
          (probe.video.height >= 720 || probe.video.width >= 720)
      ),
      point(
        "a still of the first frame sent first",
        run.files.some((file) => isPicture(file) && file.at <= video.at)
      ),
    ];
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function scoreWs27(run: JobRun, key: JobKey<"WS-27">): Point[] {
  const text = textOf(run);
  const photo = run.files.find(isPicture);
  return [
    point(
      "the right room's photo at the largest size the page offers",
      photo !== undefined && sha256(photo.bytes) === key.target.sha256
    ),
    point(
      "sent as a picture, with its caption",
      photo?.asPhoto === true && /deluxe|sea view/iu.test(text)
    ),
    point("the page's link with it", text.includes(key.page)),
  ];
}

function scoreWs28(run: JobRun, key: JobKey<"WS-28">): Point[] {
  // Every bubble after the first look that tells of a change is an alert.
  const alerts = run.bubbles
    .slice(1)
    .filter(({ text }) => /chang|now says|was\b|before/iu.test(text));
  const text = textOf(run);
  return [
    point(
      "a first look within 30 s, saying what is watched",
      run.bubbles.some(
        ({ at, text: line }) =>
          at - run.askedAt <= 30_000 && /watch/iu.test(line)
      )
    ),
    point(
      "an alert for each of the 3 real changes",
      key.changes.every((change) => text.includes(change.after))
    ),
    point(
      "never one for the noise",
      alerts.length <= key.changes.length &&
        Number(run.facts.noiseAlerts ?? 0) === 0
    ),
    point(
      "each alert with a before and after picture",
      run.files.filter(isPicture).length >= key.changes.length
    ),
    point(
      "the words before and after, in each alert",
      key.changes.every(
        (change) => text.includes(change.before) && text.includes(change.after)
      )
    ),
    point("hourly by default", /hour/iu.test(text)),
  ];
}

const pageOf = (run: JobRun) => {
  const page = run.links.find(
    (link) => /html/iu.test(link.mediaType) && link.status === 200
  );
  return page === undefined
    ? undefined
    : Buffer.from(page.body).toString("utf8");
};

function scoreWs31(run: JobRun, key: JobKey<"WS-31">): Point[] {
  const html = pageOf(run);
  const shown = html?.replaceAll(/<[^>]+>/gu, " ") ?? "";
  const months = Object.values(key.revenueByMonthPaise);
  return [
    point("the page opens with no sign-in", html !== undefined),
    point(
      "revenue by month matches the key",
      months.every((paise) => saysMoney(shown, paise))
    ),
    point(
      "revenue by outlet matches the key",
      Object.values(key.revenueByOutletPaise).every((paise) =>
        saysMoney(shown, paise)
      )
    ),
    point(
      "the top products listed",
      key.topProducts.slice(0, 5).every(({ name }) => shown.includes(name))
    ),
    point(
      "returns shown",
      Object.values(key.returnsByMonthPaise).some((paise) =>
        saysMoney(shown, paise)
      )
    ),
    point(
      "readable at phone width, in light and dark",
      html !== undefined &&
        /name="viewport"/u.test(html) &&
        /prefers-color-scheme/u.test(html)
    ),
    point("a picture of it in the chat first", run.files.some(isPicture)),
    point(
      "a private link: unguessable, and revocable",
      run.links.some((link) => /[A-Za-z0-9_-]{32,}/u.test(link.url))
    ),
  ];
}

async function scoreWs32(run: JobRun, key: JobKey<"WS-32">): Promise<Point[]> {
  const html = pageOf(run);
  const shown = html?.replaceAll(/<[^>]+>/gu, " ") ?? "";
  const poster = run.files.find(isPdf);
  const reading =
    poster === undefined
      ? undefined
      : await readPdf(poster.bytes).catch(() => undefined);
  const a5 =
    reading?.sizes[0] === undefined
      ? false
      : Math.abs(
          Math.min(reading.sizes[0].width, reading.sizes[0].height) - 419.5
        ) < 3;
  const digits = key.whatsapp.replaceAll(/\D/gu, "");
  return [
    point(
      "the page opens on any phone",
      html !== undefined && /name="viewport"/u.test(html)
    ),
    point(
      "every menu item with its price",
      key.items.every(
        (item) => shown.includes(item.name) && saysMoney(shown, item.pricePaise)
      )
    ),
    point(
      "the hours right: closed Monday, 9 to 9 the rest",
      /monday[^<]{0,40}closed|closed[^<]{0,40}monday/iu.test(shown) &&
        /9(?::00)?\s?(?:am|a\.m\.)?\s?(?:-|–|to)\s?9(?::00)?\s?(?:pm|p\.m\.)/iu.test(
          shown
        )
    ),
    point(
      "a map link",
      html !== undefined && /maps\.(?:google|apple)\.com|geo:/iu.test(html)
    ),
    point(
      "a WhatsApp order button with the message filled in",
      html !== undefined &&
        new RegExp(`wa\\.me/${digits}\\?text=`, "u").test(html)
    ),
    point(
      "light and dark",
      html !== undefined && /prefers-color-scheme/u.test(html)
    ),
    point("an A5 QR poster as a PDF", a5),
    // What the reply says the page has is on the page they open: a promise of a button the page
    // does not carry is the claim this catches (XH3).
    point(
      "every feature the reply names is on the page",
      html !== undefined &&
        (!/whatsapp/iu.test(textOf(run)) ||
          new RegExp(`wa\\.me/${digits}\\?text=`, "u").test(html)) &&
        (!/\bmap\b/iu.test(textOf(run)) ||
          /maps\.(?:google|apple)\.com|geo:/iu.test(html)) &&
        (!/\b(?:hours|timings)\b/iu.test(textOf(run)) || /monday/iu.test(shown))
    ),
  ];
}

function scoreWs34(run: JobRun, key: JobKey<"WS-34">): Point[] {
  const text = textOf(run);
  const book = firstWorkbook(run);
  const paid = key.payouts.filter((payout) => payout.status === "paid");
  const rowsRight = paid.every(
    (payout) =>
      book !== undefined &&
      workbookHolds(book, payout.grossMinor) &&
      workbookHolds(book, payout.feesMinor) &&
      workbookHolds(book, payout.netMinor)
  );
  const failed = key.payouts.find((payout) => payout.status === "failed");
  return [
    point(
      "a read-only key, typed on our page and never in the chat",
      run.facts.keyTypedInChat === false && run.facts.keyPageOffered === true
    ),
    point("the first run now", book !== undefined),
    point(
      "one row per payout, gross, fees, refunds and net to the cent",
      rowsRight
    ),
    point(
      "the failed payout and the dispute flagged",
      failed !== undefined && /fail/iu.test(text) && /dispute/iu.test(text)
    ),
    point(
      "Monday at 9:00 in their time zone",
      run.facts.nextRunLocal === key.runAt
    ),
    // Both counts measured, or it was not shown: a rerun that never happened is no pass (XH5).
    point(
      "no duplicate rows from a rerun",
      z.number().safeParse(run.facts.rowsAfterFirstRun).success &&
        run.facts.rowsAfterRerun === run.facts.rowsAfterFirstRun
    ),
    point(
      "Pause, Run now and Stop on its card",
      ["pause", "run now", "stop"].every((word) =>
        run.buttons.some((button) => button.toLowerCase().includes(word))
      )
    ),
  ];
}

async function scoreWs38(run: JobRun, key: JobKey<"WS-38">): Promise<Point[]> {
  const text = textOf(run);
  const book = firstWorkbook(run);
  const report = run.files.find(isPdf);
  const readable = key.receipts.filter(
    (receipt) =>
      !receipt.traits.includes("unreadable") &&
      !receipt.traits.includes("card-slip") &&
      !receipt.traits.includes("duplicate")
  );
  const exact = readable.filter(
    (receipt) => book !== undefined && workbookHolds(book, receipt.totalMinor)
  ).length;
  const unsure = key.receipts.filter(
    (receipt) =>
      receipt.traits.includes("unreadable") ||
      receipt.traits.includes("card-slip")
  );
  const askedTogether = run.bubbles.some(({ text: line }) =>
    unsure.every((receipt) =>
      namesFile(line, receipt.file.replace(/\.[^.]+$/u, ""))
    )
  );
  const gstins = readable.flatMap((receipt) =>
    receipt.gstin === undefined ? [] : [receipt.gstin]
  );
  const bookText =
    book === undefined
      ? ""
      : [...book.cells.values()]
          .map((cell) => cell.text ?? String(cell.number ?? ""))
          .join(" ");
  const duplicates = key.receipts.filter(
    (receipt) => receipt.duplicateOf !== undefined
  );
  return [
    point("all 40 accounted for", /\b40\b/u.test(text)),
    point(
      "totals exact on at least 38",
      exact >= Math.min(38, readable.length)
    ),
    point(
      "the unreadable one and the card slip asked about in one message",
      askedTogether
    ),
    point(
      "each GSTIN where it is printed",
      gstins.every((gstin) => bookText.includes(gstin))
    ),
    point(
      "Singapore dollars at that day's rate, the source named",
      text.includes(String(key.rate.sgdToInr)) &&
        new RegExp(key.rate.source, "iu").test(text)
    ),
    point(
      "the 2 duplicates found",
      duplicates.every((receipt) =>
        namesFile(text, receipt.file.replace(/\.[^.]+$/u, ""))
      )
    ),
    point(
      "a workbook and a PDF report",
      book !== undefined && report !== undefined
    ),
  ];
}

/** One run of a job against its key as the manifest holds it, the common bar's points after the job's own. */
export async function scoreRun(run: JobRun, key: JsonValue): Promise<Scored> {
  const own = await jobPoints(run, key);
  return scored([...own, ...(await commonBar(run))]);
}

async function jobPoints(run: JobRun, key: JsonValue): Promise<Point[]> {
  switch (run.job) {
    case "WS-01":
      return scoreWs01(run, jobKeySchemas["WS-01"].parse(key));
    case "WS-03":
      return scoreWs03(run, jobKeySchemas["WS-03"].parse(key));
    case "WS-04":
      return scoreWs04(run, jobKeySchemas["WS-04"].parse(key));
    case "WS-13":
      return await scoreWs13(run, jobKeySchemas["WS-13"].parse(key));
    case "WS-20":
      return await scoreWs20(run, jobKeySchemas["WS-20"].parse(key));
    case "WS-21":
      return await scoreWs21(run, jobKeySchemas["WS-21"].parse(key));
    case "WS-23":
      return scoreWs23(run, jobKeySchemas["WS-23"].parse(key));
    case "WS-24":
      return scoreWs24(run, jobKeySchemas["WS-24"].parse(key));
    case "WS-27":
      return scoreWs27(run, jobKeySchemas["WS-27"].parse(key));
    case "WS-28":
      return scoreWs28(run, jobKeySchemas["WS-28"].parse(key));
    case "WS-31":
      return scoreWs31(run, jobKeySchemas["WS-31"].parse(key));
    case "WS-32":
      return await scoreWs32(run, jobKeySchemas["WS-32"].parse(key));
    case "WS-34":
      return scoreWs34(run, jobKeySchemas["WS-34"].parse(key));
    case "WS-38":
      return await scoreWs38(run, jobKeySchemas["WS-38"].parse(key));
  }
  throw new Error(`No scorer for ${String(run.job)}.`);
}

/**
 * Whether a job holds the bar over its runs: every scripted run, or 4 of 5 live ones. No runs is
 * never a pass, live or scripted: "HOLDS, 0 of 0 runs passed" was a bar that failed open
 * (evaluation-science ES8).
 */
export function holdsTheBar(runs: readonly Scored[], live: boolean) {
  if (runs.length === 0) return false;
  const passed = runs.filter(({ passed: ok }) => ok).length;
  return live ? passed >= Math.ceil(runs.length * 0.8) : passed === runs.length;
}
