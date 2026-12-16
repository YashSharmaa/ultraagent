/**
 * Local OCR measured on our bill and statement sets (MX16), by layout and by how the page was
 * captured. Run: `pnpm exec tsx evals/ocr/measure.ts --engine paddleocr-vl --url
 * http://127.0.0.1:61504 --per-layout 2 --out <file.json>`, or `--engine tesseract` for the
 * classic baseline (English only here). `--table-url` sends table reads (statements) to a second
 * server, GLM-OCR by default, as the shipped split does (MX15). Nothing leaves this machine; the
 * pages are made up.
 *
 * Per page: figure recall (`core/ocr/figures.ts`), character error rate over the page's own
 * characters with spaces and markup gone, the same over Devanagari letters alone for the Hindi
 * pages, and for a statement the rows the statement reader got exactly right (date, signed
 * amount and running balance) from the scan, through `readScan`, the product's own path.
 *
 * `--engine openai` reads on OpenAI vision instead (decision LO2), through the product's own adapter,
 * with `--model` for pages and `--table-model` for tables, `--sets` and `--conditions` to measure a
 * part of the set (`--suffix` the end of a page id, "-0" for one page a layout), and `--cap-usd` to stop before the spend passes the cap. Each read's cost is the
 * vendor's own token count priced, and a statement's rows are also counted as skipped, invented
 * and changed, each on its own. That run sends the made-up pages to OpenAI; nothing else does.
 *
 * `--product` reads each page as a message's picture is read (`readPicture`, WMS9): one text read,
 * then a table read only where the page reads as a statement, so the kind it chose, the rows it
 * proved and the whole wall time are what a person waits for. It also reads the plain photos in
 * `tests/fixtures/media`, which must come back as no document.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { localOcr, openaiOcr } from "@compose/local-models";
import { processEnvironment } from "@shared/environment/process";
import type { CallUsage } from "@core/ports/common";
import { readTransactions } from "@core/documents/ledger";
import { figureRecall } from "@core/ocr/figures";
import { readFileSync } from "node:fs";
import { localOcrConfig } from "@config/settings";
import { readPicture } from "@core/ocr/picture";
import { readScan } from "@core/ocr/read";
import type { OcrImage, OcrPort } from "@core/ports/ocr";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";
import { ocrPages } from "./pages";
import type { OcrPage } from "./pages";
import { aged, conditions, drawPages } from "./render";
import type { Condition } from "./render";

const { values } = parseArgs({
  options: {
    engine: { type: "string", default: "paddleocr-vl" },
    url: { type: "string", default: "http://127.0.0.1:61504" },
    "table-url": { type: "string" },
    "per-layout": { type: "string", default: "2" },
    out: { type: "string" },
    only: { type: "string" },
    product: { type: "boolean", default: false },
    model: { type: "string", default: "gpt-6.1-terra" },
    "table-model": { type: "string", default: "gpt-6.1-terra" },
    sets: { type: "string" },
    suffix: { type: "string" },
    conditions: { type: "string" },
    "cap-usd": { type: "string" },
  },
});
const product = values.product;
const thresholds = {
  minChars: localOcrConfig.minChars,
  minFigures: localOcrConfig.minFigures,
  dayFirst: true,
};

/** Levenshtein distance, two rows. */
function distance(one: readonly string[], other: readonly string[]) {
  let before = Array.from({ length: other.length + 1 }, (_, at) => at);
  for (let i = 1; i <= one.length; i += 1) {
    const now = [i];
    for (let j = 1; j <= other.length; j += 1) {
      now[j] = Math.min(
        (before[j] ?? 0) + 1,
        (now[j - 1] ?? 0) + 1,
        (before[j - 1] ?? 0) + (one[i - 1] === other[j - 1] ? 0 : 1)
      );
    }
    before = now;
  }
  return before[other.length] ?? 0;
}

/** Letters as code points: the error rate is counted per code point, a Devanagari mark as one. */
function letters(text: string, only?: RegExp) {
  const plain = text
    .normalize("NFC")
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll(/[\s|*#\t,]+/gu, "")
    .replaceAll("₹", "")
    .toLowerCase();
  return Array.from(plain).filter((char) => !only || only.test(char));
}

function cer(truth: string, reading: string, only?: RegExp) {
  const wanted = letters(truth, only);
  if (wanted.length === 0) return undefined;
  return distance(wanted, letters(reading, only)) / wanted.length;
}

/**
 * A statement's rows held to the truth row by row, apart from their order: a row read with its date,
 * amount and balance all right is right; a truth row met by a read row of its date with any figure
 * different is changed; a truth row with neither is skipped; a read row left over is invented.
 */
function rowErrors(page: OcrPage, text: string) {
  const truth = page.rows ?? [];
  const read = (
    readTransactions(text, { dayFirst: true })?.transactions ?? []
  ).map((tx) => ({
    date: tx.date,
    minor: Math.round(tx.amount * 100),
    balance:
      tx.balance === undefined ? undefined : Math.round(tx.balance * 100),
  }));
  const left = [...read];
  const take = (match: (row: (typeof read)[number]) => boolean) => {
    const at = left.findIndex(match);
    if (at === -1) return false;
    left.splice(at, 1);
    return true;
  };
  const unmatched = truth.filter(
    (row) =>
      !take(
        (got) =>
          got.date === row.date &&
          got.minor === row.minor &&
          got.balance === row.balance
      )
  );
  let changed = 0;
  let skipped = 0;
  for (const row of unmatched) {
    if (take((got) => got.date === row.date)) changed += 1;
    else skipped += 1;
  }
  return { skipped, invented: left.length, changed };
}

function rowsRight(page: OcrPage, text: string) {
  const truth = page.rows ?? [];
  const read = readTransactions(text, { dayFirst: true });
  if (!read) return { right: 0, of: truth.length };
  let right = 0;
  truth.forEach((row, at) => {
    const tx = read.transactions[at];
    if (
      tx !== undefined &&
      tx.date === row.date &&
      Math.round(tx.amount * 100) === row.minor &&
      (tx.balance === undefined ? undefined : Math.round(tx.balance * 100)) ===
        row.balance
    ) {
      right += 1;
    }
  });
  return { right, of: truth.length };
}

/** The baseline is the local Tesseract binary, not a model route (the one model factory rule). */
const tesseractBaseline = "tesseract-5-eng";

function tesseract(): OcrPort {
  const scratch = mkdtempSync(path.join(tmpdir(), "ms-tess-"));
  return {
    model: tesseractBaseline,
    read(image: OcrImage) {
      const file = path.join(
        scratch,
        `page.${image.mimeType === "image/png" ? "png" : "jpg"}`
      );
      writeFileSync(file, image.bytes);
      const started = Date.now();
      const run = spawnSync(
        "tesseract",
        [file, "stdout", "-l", "eng", "--psm", "6"],
        {
          encoding: "utf8",
        }
      );
      return Promise.resolve({
        text: run.stdout,
        ms: Date.now() - started,
        model: tesseractBaseline,
      });
    },
  };
}

interface Row {
  readonly id: string;
  readonly set: OcrPage["set"];
  readonly layout: string;
  readonly condition: Condition;
  readonly figures: { found: number; of: number; missed: readonly string[] };
  readonly cer: number | undefined;
  readonly devanagariCer: number | undefined;
  readonly rows: { right: number; of: number } | undefined;
  readonly rowErrors?:
    | { skipped: number; invented: number; changed: number }
    | undefined;
  /** What the page's reads cost, in millionths of a dollar, and the tokens they used. */
  readonly costMicros?: number | undefined;
  /** The reading itself, kept in the report for a look at what went wrong (made-up pages only). */
  readonly reading?: string | undefined;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly ms: number;
  readonly failed: boolean;
  /** With `--product`: the kind the picture was read as, and whether that was its own. */
  readonly kind?: string | undefined;
  readonly kindRight?: boolean | undefined;
}

const engine = values.engine;
/** Every billed try of the current page, from the adapter's own accounting. */
let spent: CallUsage[] = [];
const hosted = (): OcrPort => {
  const inner = openaiOcr(
    { OPENAI_API_KEY: processEnvironment().OPENAI_API_KEY },
    fetch,
    { text: values.model, table: values["table-model"] },
    // The deployed seeds' words (registry batch 6, PRG190): the reader is told what ships.
    () => Promise.resolve(seedSnapshot(promptSeeds).view())
  );
  return {
    model: inner.model,
    read: (image, mode, call) =>
      inner.read(image, mode, {
        ...call,
        account: (usage) => {
          spent.push(usage);
        },
      }),
  };
};
const ocr =
  engine === "tesseract"
    ? tesseract()
    : engine === "openai"
      ? hosted()
      : localOcr(
          {
            OCR_LOCAL_URL: values.url,
            OCR_LOCAL_MODEL: engine,
            OCR_LOCAL_TABLE_URL: values["table-url"],
          },
          fetch
        );

const all = await ocrPages(Number(values["per-layout"]));
const sets = values.sets?.split(",");
const pages = all.filter(
  (page) =>
    (values.only === undefined || page.id.startsWith(values.only)) &&
    (values.suffix === undefined || page.id.endsWith(values.suffix)) &&
    (sets === undefined || sets.includes(page.set))
);
const measured = values.conditions
  ? conditions.filter((condition) =>
      values.conditions?.split(",").includes(condition)
    )
  : conditions;
const capMicros =
  values["cap-usd"] === undefined
    ? Number.POSITIVE_INFINITY
    : Number(values["cap-usd"]) * 1e6;
let spentMicros = 0;
let stoppedAtCap = false;
const drawn = await drawPages(pages);
const results: Row[] = [];

/** What the current page's reads cost and used, for the hosted engine, and its reading. */
function hostedUse(text: string): Partial<Row> {
  if (engine !== "openai") return {};
  const total = (pick: (usage: CallUsage) => number | undefined) =>
    spent.reduce((sum, usage) => sum + (pick(usage) ?? 0), 0);
  return {
    reading: text,
    costMicros: total((usage) => usage.costMicros),
    inputTokens: total((usage) => usage.inputTokens),
    outputTokens: total((usage) => usage.outputTokens),
  };
}
/* oxlint-disable eslint/no-await-in-loop -- One read at a time, so each page's time is its own. */
for (const page of pages) {
  const png = drawn.get(page.id);
  if (!png) continue;
  for (const condition of measured) {
    if (spentMicros >= capMicros) {
      stoppedAtCap = true;
      break;
    }
    spent = [];
    const image = await aged(png, condition);
    const started = Date.now();
    const bytes = {
      bytes: new Uint8Array(image.bytes),
      mimeType: image.mimeType,
    };
    const picture = product
      ? await readPicture(ocr, bytes, thresholds)
      : undefined;
    const reading = product
      ? picture && { text: picture.text, ms: Date.now() - started }
      : await readScan(
          ocr,
          bytes,
          page.set === "statement" ? "statement" : "bill"
        );
    const text = reading?.text ?? "";
    const own = page.set === "statement" ? "statement" : "bill";
    results.push({
      id: page.id,
      set: page.set,
      layout: page.layout,
      condition,
      figures: figureRecall(page.truth, text),
      cer: page.set === "statement" ? undefined : cer(page.truth, text),
      devanagariCer:
        page.set === "hindi" ? cer(page.truth, text, /[ऀ-ॿ]/u) : undefined,
      rows: page.set === "statement" ? rowsRight(page, text) : undefined,
      rowErrors: page.set === "statement" ? rowErrors(page, text) : undefined,
      ...hostedUse(text),
      ms: reading?.ms ?? Date.now() - started,
      failed: reading === undefined,
      kind: product ? (picture?.kind ?? "none") : undefined,
      kindRight: product ? picture?.kind === own : undefined,
    });
    spentMicros += spent.reduce(
      (total, usage) => total + (usage.costMicros ?? 0),
      0
    );
    process.stderr.write(reading === undefined ? "x" : ".");
  }
}
/* oxlint-enable eslint/no-await-in-loop */
process.stderr.write("\n");

/** Plain photos, which a message's reading must leave as photos. */
const photoNames = ["photo.png", "photo-tagged.jpg"] as const;
const photos = product
  ? await Promise.all(
      photoNames.map(async (name) => {
        const started = Date.now();
        const bytes = new Uint8Array(
          readFileSync(path.join("tests/fixtures/media", name))
        );
        const read = await readPicture(
          ocr,
          {
            bytes,
            mimeType: name.endsWith(".png") ? "image/png" : "image/jpeg",
          },
          thresholds
        );
        return {
          name,
          kind: read?.kind ?? "none",
          ms: Date.now() - started,
        };
      })
    )
  : undefined;

function mean(list: readonly number[]) {
  return list.length === 0
    ? undefined
    : Number((list.reduce((a, b) => a + b, 0) / list.length).toFixed(4));
}

function summary(rows: readonly Row[]) {
  const sum = (pick: (row: Row) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  const found = sum((row) => row.figures.found);
  const of = sum((row) => row.figures.of);
  const cers = rows.flatMap((row) => (row.cer === undefined ? [] : [row.cer]));
  const dev = rows.flatMap((row) =>
    row.devanagariCer === undefined ? [] : [row.devanagariCer]
  );
  const right = sum((row) => row.rows?.right ?? 0);
  const rowsOf = sum((row) => row.rows?.of ?? 0);
  const ms = rows.map((row) => row.ms).toSorted((a, b) => a - b);
  const judged = rows.filter((row) => row.kindRight !== undefined);
  return {
    kindRight:
      judged.length === 0
        ? undefined
        : `${String(judged.filter((row) => row.kindRight === true).length)}/${String(judged.length)}`,
    pages: rows.length,
    figureRecall: of === 0 ? undefined : Number((found / of).toFixed(4)),
    figures: `${String(found)}/${String(of)}`,
    pagesAllFigures: rows.filter((row) => row.figures.found === row.figures.of)
      .length,
    meanCer: mean(cers),
    meanDevanagariCer: mean(dev),
    statementRows:
      rowsOf === 0 ? undefined : `${String(right)}/${String(rowsOf)}`,
    statementRowRate:
      rowsOf === 0 ? undefined : Number((right / rowsOf).toFixed(4)),
    p50ms: ms[Math.floor(ms.length / 2)],
    p95ms: ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.95))],
    failed: rows.filter((row) => row.failed).length,
    rowsSkipped:
      rowsOf === 0 ? undefined : sum((row) => row.rowErrors?.skipped ?? 0),
    rowsInvented:
      rowsOf === 0 ? undefined : sum((row) => row.rowErrors?.invented ?? 0),
    rowsChanged:
      rowsOf === 0 ? undefined : sum((row) => row.rowErrors?.changed ?? 0),
    costUsd:
      engine === "openai"
        ? Number((sum((row) => row.costMicros ?? 0) / 1e6).toFixed(4))
        : undefined,
  };
}

const group = (key: (row: Row) => string) => {
  const out: Record<string, ReturnType<typeof summary>> = {};
  for (const name of new Set(results.map(key))) {
    out[name] = summary(results.filter((row) => key(row) === name));
  }
  return out;
};

const report = {
  engine,
  model: ocr.model,
  measured: new Date().toISOString(),
  stoppedAtCap,
  overall: summary(results),
  byCondition: group((row) => row.condition),
  bySet: group((row) => `${row.set} / ${row.condition}`),
  byLayout: group((row) => `${row.set}: ${row.layout}`),
  photos,
  pages: results,
};
const json = JSON.stringify(report, null, 2);
if (values.out) writeFileSync(values.out, json);
console.log(
  JSON.stringify(
    {
      model: report.model,
      stoppedAtCap,
      overall: report.overall,
      byCondition: report.byCondition,
      bySet: report.bySet,
      photos,
    },
    null,
    2
  )
);
