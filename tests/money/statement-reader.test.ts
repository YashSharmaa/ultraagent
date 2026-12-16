/**
 * The statement reader on the chat path (MM-STATEMENT-READER; multimodal review 2.2, improvements
 * 4.5; decisions SD1 to SD4). Every row of a long export reaches code, Dr/Cr signs are proven by
 * the running balance, the day order is the file's or the market's and never a guess from its
 * first rows, the all-clear names the pairs it checked, and payees are keyed only once the day
 * order is right. Proven on a seeded generator of 11 layouts and 90,893 rows, with planted errors
 * and planted double payments, and against `datakit`, the code job's reader, as a second oracle.
 * Everything here is made up ($0, no model).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildLedger,
  ledgerRulesSchema,
  readTransactions,
  statementDigest,
} from "@core/documents/ledger";
import { balancePatterns, balanceRun } from "@core/documents/second-look";
import { prepareInboundMedia } from "@core/media/inbound";
import type { MediaPorts } from "@core/media/inbound";
import { mediaLimits } from "@core/media/limits";
import { documentFrameClose, documentFrameOpen } from "@core/media/notes";
import type { Ctl } from "@core/ports/common";
import type { MediaPort } from "@core/ports/media";
import {
  layouts,
  makeStatement,
  plantedDuplicates,
  plantedErrors,
  plantedKinds,
  seeded,
  statementCorpus,
} from "./statement-corpus";
import { pythonForSuite } from "../helpers/python";
import type { MadeStatement } from "./statement-corpus";

const corpus = statementCorpus();

/** Each row as read, against the truth it was made from. */
function rowsWrong(file: MadeStatement, dayFirst = true) {
  const read = readTransactions(file.text, { dayFirst });
  if (!read) return { read: 0, wrong: file.rows.length, signs: 0, days: 0 };
  let wrong = 0;
  let signs = 0;
  let days = 0;
  file.rows.forEach((row, at) => {
    const tx = read.transactions[at];
    const minor = tx === undefined ? undefined : Math.round(tx.amount * 100);
    const balance =
      tx?.balance === undefined ? undefined : Math.round(tx.balance * 100);
    if (tx === undefined || tx.date !== row.date || minor !== row.minor) {
      wrong += 1;
    } else if (balance !== row.balance) {
      wrong += 1;
    }
    if (minor !== undefined && Math.sign(minor) !== Math.sign(row.minor)) {
      signs += 1;
    }
    if (tx !== undefined && tx.date !== row.date) days += 1;
  });
  return {
    read: read.transactions.length,
    wrong: wrong + Math.max(0, read.transactions.length - file.rows.length),
    signs,
    days,
  };
}

// Reading 90,893 rows, 330 files and the code job's reader over them is heavy work, and says so
// (decision B2Y2): each block states the time it needs.
describe(
  "every row of 330 exports in 11 layouts, read exactly",
  { timeout: 60_000 },
  () => {
    it("is at least 30,000 rows, 30 files a layout, 50 to 500 rows a file", () => {
      expect(corpus).toHaveLength(330);
      expect(new Set(corpus.map((file) => file.layout))).toEqual(
        new Set(layouts)
      );
      const rows = corpus.reduce((total, file) => total + file.rows.length, 0);
      expect(rows).toBe(90_893);
      expect(
        corpus.every(
          (file) => file.rows.length >= 50 && file.rows.length <= 500
        )
      ).toBe(true);
    });

    it.each(layouts)(
      "reads %s: every date, amount, sign and balance as written",
      (layout) => {
        const files = corpus.filter((file) => file.layout === layout);
        const tally = files.map((file) => rowsWrong(file));
        // 0 row errors in at least 30,000 rows (one-sided 95% bound 0.0033% at 90,893).
        expect(tally.map((one) => one.wrong)).toEqual(files.map(() => 0));
        // 0 sign errors where a balance exists, and 0 day swaps (main: 6,605 and 7,136 on this
        // corpus, and 5 of the 11 layouts not read at all).
        expect(tally.reduce((total, one) => total + one.signs, 0)).toBe(0);
        expect(tally.reduce((total, one) => total + one.days, 0)).toBe(0);
      }
    );

    it("finds no break in the balance of any correct file, and checks every pair", () => {
      const runs = corpus.map((file) => {
        const read = readTransactions(file.text);
        return read && balanceRun(read.transactions);
      });
      expect(runs.filter((run) => (run?.breaks.length ?? 1) > 0)).toHaveLength(
        0
      );
      expect(runs.every((run) => run?.pairs === run?.possible)).toBe(true);
    });
  }
);

describe(
  "a planted error is read as the pattern its residuals make",
  { timeout: 60_000 },
  () => {
    const planted = plantedErrors();

    it.each(plantedKinds)(
      "reads 50 of 50 planted %s as %s",
      (kind, pattern) => {
        const files = planted.filter((file) => file.kind === kind);
        expect(files).toHaveLength(50);
        const read = files.map((file) => {
          const transactions = readTransactions(file.text)?.transactions ?? [];
          const run = balanceRun(transactions);
          return run ? balancePatterns(run).map((found) => found.pattern) : [];
        });
        expect(read).toEqual(files.map(() => [pattern]));
      }
    );

    it("says a misprinted balance as one finding, with the transactions agreeing", () => {
      const file = planted.find((one) => one.kind === "misprinted");
      const read = file && readTransactions(file.text);
      if (!read) throw new Error("unread");
      const look = buildLedger(read, ledgerRulesSchema.parse({})).look;
      const breaks = look.findings.filter(
        (finding) => finding.kind === "balance_break"
      );
      expect(breaks).toHaveLength(1);
      expect(breaks[0]?.label).toBe("Balance printed wrong");
      expect(breaks[0]?.detail).toContain("is off by 900");
      expect(breaks[0]?.detail).toContain(
        "the next balance agrees with the transactions again"
      );
    });
  }
);

describe(
  "payees keyed as the code job keys them, after the day order",
  { timeout: 60_000 },
  () => {
    const files = plantedDuplicates();

    it("finds 150 of 150 double payments whose reference, handle and remark differ, with no false lead", () => {
      let found = 0;
      let falseLeads = 0;
      for (const file of files) {
        const read = readTransactions(file.text, { dayFirst: true });
        if (!read) throw new Error("unread");
        const leads = buildLedger(read, ledgerRulesSchema.parse({})).leads;
        const [first, second] = file.pair;
        const caught = (rows: readonly number[]) =>
          rows.includes(first) && rows.includes(second);
        if (
          leads.some((lead) => lead.kind === "duplicate" && caught(lead.rows))
        ) {
          found += 1;
        }
        falseLeads += leads.filter(
          (lead) =>
            (lead.kind === "duplicate" && !caught(lead.rows)) ||
            lead.kind === "large_first_payment"
        ).length;
      }
      // At least 148 of 150 was the bar. Main found 0 of these, with 452 false leads.
      expect(found).toBe(150);
      expect(falseLeads).toBe(0);
      expect(files.filter((file) => file.daysUnder13)).toHaveLength(50);
    });

    it("finds the monthly rent, pay and subscription as regular, and none of them as a lead", () => {
      const file = files[1];
      const read = file && readTransactions(file.text);
      if (!read) throw new Error("unread");
      const ledger = buildLedger(read, ledgerRulesSchema.parse({}));
      expect(ledger.services.map((service) => service.payee)).toEqual(
        expect.arrayContaining([expect.stringContaining("NETFLIX")])
      );
      expect(
        ledger.leads.filter((lead) => lead.kind === "large_first_payment")
      ).toEqual([]);
    });
  }
);

describe("the day order", () => {
  it("is the market's when no date shows it, and the file's when one does", () => {
    const random = seeded(7);
    const file = makeStatement("days-under-13", random, 80);
    // Day first in India and most markets: every row exact.
    expect(rowsWrong(file, true).wrong).toBe(0);
    // The US reads 03/08 as 8 March: the market decides only where the file cannot.
    expect(rowsWrong(file, false).days).toBeGreaterThan(0);
    const us = [
      "Date,Description,Amount,Balance",
      "08/03/2026,Coffee,-4.50,995.50",
      "08/13/2026,Pay,1000.00,1995.50",
    ].join("\n");
    expect(
      readTransactions(us, { dayFirst: true })?.transactions.map(
        (tx) => tx.date
      )
    ).toEqual(["2026-08-03", "2026-08-13"]);
    expect(readTransactions(us)?.reading).toMatchObject({
      dayFirst: false,
      dayOrder: "shown",
    });
  });

  it("reads a decimal comma, semicolons and dotted dates", () => {
    const read = readTransactions(
      "Date;Description;Amount;Balance\n01.08.2026;Rent;-1.234,56;8.765,44\n02.08.2026;Refund;12,00;8.777,44"
    );
    expect(read?.transactions.map((tx) => [tx.date, tx.amount])).toEqual([
      ["2026-08-01", -1234.56],
      ["2026-08-02", 12],
    ]);
    expect(read?.reading?.delimiter).toBe(";");
  });
});

describe("the all-clear says only what it checked", () => {
  it("names the pairs it checked and the rows with no balance (R17d)", () => {
    const text = [
      "Date,Narration,Withdrawal,Deposit,Balance",
      "01/08/2026,NEFT SALARY ACME,,50000.00,60000.00",
      "02/08/2026,UPI SWIGGY,412.00,,",
      "03/08/2026,POS AMAZON,1299.00,,",
      "04/08/2026,UPI ZOMATO,289.00,,58000.00",
      "05/08/2026,UPI DMART,1000.00,,57000.00",
    ].join("\n");
    const read = readTransactions(text);
    if (!read) throw new Error("unread");
    const checks = buildLedger(read, ledgerRulesSchema.parse({})).look.checks;
    expect(checks[0]).toMatchObject({
      ok: true,
      brief:
        "the balance column reconciles for the 1 of 4 pairs of rows it could check (2 rows have no balance)",
    });
  });

  it("says how a statement's signs were read, and that the balance bears them out", () => {
    const file = corpus.find((one) => one.layout === "drcr-suffix");
    const read = file && readTransactions(file.text);
    const digest = read && statementDigest(read);
    expect(read?.reading?.signs).toBe("suffix");
    expect(digest?.balance).toMatchObject({ breaks: 0 });
    expect(digest?.balance?.pairs).toBe((file?.rows.length ?? 0) - 1);
  });
});

/** The media port, where only reading a text file's words is asked of it. */
function textPorts(text: string): MediaPorts {
  const media: MediaPort = {
    normalizeImage: () => Promise.reject(new Error("not in this test")),
    transcodeAudio: () => Promise.reject(new Error("not in this test")),
    extractText: () =>
      Promise.resolve({ kind: "text", text, truncated: false }),
    checkPdf: () => Promise.reject(new Error("not in this test")),
    rasterizeSvg: () => Promise.reject(new Error("not in this test")),
  };
  return {
    media,
    voice: { transcribe: () => Promise.reject(new Error("not here")) },
  };
}

describe("rows reaching code, through intake", { timeout: 30_000 }, () => {
  const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

  it("reads all 450 rows of a 450-row export in code, where the model is given its first third", async () => {
    const made = makeStatement("upi-narrations", seeded(450), 450);
    // Rows 110 characters wide, as the review priced them: f = C/(R·w) = 16,000/(450 × 110).
    const text = made.text
      .split("\n")
      .map((line, at) =>
        at === 0
          ? line
          : line.replace(
              /^([^,]*,)([^,]*)/u,
              (_, date: string, narration: string) =>
                `${date}${narration}${" ".repeat(Math.max(0, 110 - line.length))}`
            )
      )
      .join("\n");
    const file = { ...made, text };
    const prepared = await prepareInboundMedia(
      [
        {
          kind: "document",
          name: "statement.csv",
          bytes: new TextEncoder().encode(file.text),
        },
      ],
      textPorts(file.text),
      ctl,
      { dayFirst: true }
    );
    const context = prepared.context.join("\n");
    const framed = context.slice(
      context.indexOf(documentFrameOpen) + documentFrameOpen.length,
      context.indexOf(documentFrameClose)
    );
    const inFrame =
      (readTransactions(framed.trim(), { cut: true })?.transactions.length ??
        0) / file.rows.length;
    // Before: code read only what the model was given, 16,000 characters (main: f = C/(R·w)).
    expect(framed.length).toBeLessThanOrEqual(
      mediaLimits.document.maxDeliveredChars + 2
    );
    expect(inFrame).toBeCloseTo(0.32, 2);
    // After: every row, in a digest made by code beside the frame.
    expect(context).toContain(
      "Read in code over all of it, every row: 450 transactions"
    );
    expect(context).toMatch(
      /Its running balance follows every row it is printed on: 449 of 449 pairs of rows checked\./u
    );
    expect(context).toContain("The rows below are only its start, ");
    expect(context.indexOf("Read in code over all of it")).toBeLessThan(
      context.indexOf(documentFrameOpen)
    );
  });
});

const hasPython = pythonForSuite("datakit, the code job's reader");

describe.skipIf(!hasPython)(
  "datakit, the code job's reader, as a second oracle",
  { timeout: 120_000 },
  () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "statement-oracle-"));
    afterAll(() => {
      rmSync(scratch, { recursive: true, force: true });
    });
    const bank = path.resolve(
      import.meta.dirname,
      "../../agent/subagents/code-agent/skills/bank/scripts"
    );

    it("agrees row for row on all 11 layouts, a Dr/Cr column and a BAL column among them", () => {
      corpus.forEach((file, at) => {
        writeFileSync(
          path.join(scratch, `${String(at).padStart(3, "0")}.csv`),
          file.text
        );
      });
      const program = [
        "import sys, json, argparse",
        "from pathlib import Path",
        `sys.path.insert(0, ${JSON.stringify(bank)})`,
        "import review",
        "out = []",
        `for path in sorted(Path(${JSON.stringify(scratch)}).glob('*.csv')):`,
        "    rows, _ = review.rows_of_table(path, argparse.Namespace(monthfirst=False, dayfirst=False), [])",
        "    out.append([[r['date'].isoformat(), r['minor'], r['balance']] for r in rows])",
        "print(json.dumps(out))",
      ].join("\n");
      const run = spawnSync("python3", ["-I", "-B", "-c", program], {
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 64 * 1024 * 1024,
        cwd: scratch,
      });
      if (run.status !== 0) throw new Error(run.stderr);
      const theirs = z
        .array(
          z.array(z.tuple([z.string(), z.number(), z.number().nullable()]))
        )
        .parse(JSON.parse(run.stdout));
      const disagree = new Map<string, { amounts: number; balances: number }>();
      corpus.forEach((file, at) => {
        const ours = readTransactions(file.text)?.transactions ?? [];
        file.rows.forEach((row, index) => {
          const theirRow = theirs[at]?.[index];
          const our = ours[index];
          // Ours is the truth on every row (above); count where datakit is not.
          expect(our?.date).toBe(row.date);
          const tally = disagree.get(file.layout) ?? {
            amounts: 0,
            balances: 0,
          };
          if (theirRow?.[0] !== row.date || theirRow[1] !== row.minor) {
            tally.amounts += 1;
          }
          if (theirRow?.[2] !== row.balance) tally.balances += 1;
          disagree.set(file.layout, tally);
        });
      });
      const where = Object.fromEntries(
        [...disagree].filter(
          ([, tally]) => tally.amounts > 0 || tally.balances > 0
        )
      );
      // datakit once took a Dr/Cr column for the debit column ("^dr\b" named "Dr/Cr") and read the
      // amount beside it unsigned (7,182 of 8,906 rows wrong), and had no balance word for "BAL"
      // (7,688 rows with none): found here (SD14), and fixed in the code job's reader (FG): the
      // Dr/Cr column signs the amount, and "BAL" is a balance. It now reads every row as ours does.
      expect(where).toEqual({});
    });
  }
);
