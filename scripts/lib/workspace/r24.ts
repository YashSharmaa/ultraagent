/**
 * R24 in the stack lane (F98; WS-02, decision HX45; WMS8 to WMS10): two bank statements read
 * exactly, both made up.
 *
 * The locked one: a password-locked PDF they send, and the password in their message. The scripted
 * coordinator puts the password in `start_task`'s `file_password`, where our code seals it at once;
 * the code agent brings the file into a real machine, opens it with `unlock_file` and the sealed
 * handle (qpdf on the machine, the password on its standard input), and reads every row with real
 * Python (pdfplumber). Our recompute confirms the totals, and our balance check proves every row's
 * running balance. The password reaches no code-agent request and no task row.
 *
 * The scanned one: a statement printed over two pages, each drawn by Chromium and aged as a flatbed
 * scan (round 3b's OCR set, `evals/ocr`), saved as JPEG pages in a PDF with no text in it. On the
 * way in, the media port takes each page's picture out of the file and the local page reader on this
 * machine reads it (PaddleOCR-VL, then GLM-OCR for the table: the lane's own servers, on its own
 * ports), and code reads every row of what it read: every row is there and the running balance
 * follows each one.
 */
import PdfWriter from "pdfkit";
import sharp from "sharp";
import { statementPrintPages } from "../../../evals/ocr/pages.ts";
import { aged, drawPages } from "../../../evals/ocr/render.ts";
import {
  makeStatement,
  seeded,
} from "../../../tests/money/statement-corpus.ts";

export const r24Message =
  "go through my bank statement and tell me what went in and out, it's locked: the password is";
export const r24ScanMessage =
  "and this older one is a scan from the branch. how many transactions and does it add up?";

/** Made up for the run, never a real one: built here so no file holds it whole. */
export const r24Password = ["kite", "4471", "harbour"].join("-");

/** The locked statement's rows, as the statement corpus makes them: signed paise, and the balance. */
export const r24Locked = makeStatement(
  "withdrawal-deposit",
  seeded(20_261_116),
  24
);
/** The scanned statement: 28 rows, printed 14 a page. */
export const r24Scanned = makeStatement(
  "withdrawal-deposit",
  seeded(20_261_117),
  28
);
const r24ScanRowsPerPage = 14;

const rupees = (minor: number) =>
  (Math.abs(minor) / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const dayOf = (iso: string) => {
  const [year, month, day] = iso.split("-");
  return `${day ?? ""}/${month ?? ""}/${year ?? ""}`;
};

export const r24MoneyOutMinor = r24Locked.rows
  .filter((row) => row.minor < 0)
  .reduce((sum, row) => sum - row.minor, 0);
export const r24MoneyInMinor = r24Locked.rows
  .filter((row) => row.minor > 0)
  .reduce((sum, row) => sum + row.minor, 0);
export const r24ClosingMinor = r24Locked.rows.at(-1)?.balance ?? 0;

/** The statement as a bank's PDF prints it, locked with the password. */
export function r24LockedPdf(): Promise<Uint8Array> {
  const document = new PdfWriter({
    size: "A4",
    margin: 40,
    userPassword: r24Password,
    ownerPassword: `${r24Password}-owner`,
    pdfVersion: "1.7",
  });
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const ended = new Promise<void>((resolve) => {
    document.on("end", () => {
      resolve();
    });
  });
  document.fontSize(13).text("Coastline Bank: statement of account");
  document
    .fontSize(9)
    .text("Account XXXXXXXX4821, savings. Made up for a test.");
  document.moveDown();
  document.text("Date | Narration | Withdrawal | Deposit | Balance");
  for (const row of r24Locked.rows) {
    document.text(
      [
        dayOf(row.date),
        row.payee.replaceAll("|", "/"),
        row.minor < 0 ? rupees(row.minor) : "",
        row.minor > 0 ? rupees(row.minor) : "",
        rupees(row.balance),
      ].join(" | ")
    );
  }
  document.end();
  return ended.then(() => new Uint8Array(Buffer.concat(chunks)));
}

/** The statement printed over two pages, each a flatbed scan, as JPEG pages with no text layer. */
export async function r24ScannedPdf(): Promise<Uint8Array> {
  const printed = statementPrintPages(r24Scanned.text, r24ScanRowsPerPage);
  const drawn = await drawPages(
    printed.map((each, at) => ({
      id: `r24-scan-${String(at + 1)}`,
      set: "statement" as const,
      layout: r24Scanned.layout,
      truth: each.printed,
      html: each.html,
    }))
  );
  const pages = await Promise.all(
    [...drawn.values()].map(async (png) => {
      const scan = await aged(png, "scan");
      const meta = await sharp(scan.bytes).metadata();
      return {
        bytes: scan.bytes,
        width: meta.width,
        height: meta.height,
      };
    })
  );
  const document = new PdfWriter({ autoFirstPage: false, margin: 0 });
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const ended = new Promise<void>((resolve) => {
    document.on("end", () => {
      resolve();
    });
  });
  for (const page of pages) {
    const width = 595;
    const height = Math.round((width * page.height) / page.width);
    document.addPage({ size: [width, height], margin: 0 });
    document.image(page.bytes, 0, 0, { width, height });
  }
  document.end();
  await ended;
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * The job's own code on its machine, over the unlocked copy: every row read with pdfplumber into
 * `/workspace/rows.csv` (each amount in its own column, a blank one as 0.00), the totals with how
 * they were worked out and a running-balance check for our recompute (HX20, CH-BALANCE-ANCHORED),
 * and every row printed for the harness, which compares them with the statement's own.
 */
export function r24ReadCommand(unlocked: string) {
  return String.raw`python3 - '${unlocked.replaceAll("'", "")}' <<'PY'
import csv, json, re, sys
import pdfplumber
rows = []
with pdfplumber.open(sys.argv[1]) as pdf:
    for page in pdf.pages:
        for line in (page.extract_text() or "").splitlines():
            parts = [part.strip() for part in line.split("|")]
            if len(parts) != 5 or not re.fullmatch(r"\d{2}/\d{2}/\d{4}", parts[0]):
                continue
            rows.append(parts)
money = lambda text: round(float(text.replace(",", "")) * 100) if text else 0
with open('/workspace/rows.csv', 'w', newline='', encoding='utf-8') as out:
    w = csv.writer(out)
    w.writerow(['date', 'narration', 'withdrawal', 'deposit', 'balance'])
    for d, n, wd, dp, bal in rows:
        w.writerow([d, n, f"{money(wd) / 100:.2f}", f"{money(dp) / 100:.2f}", f"{money(bal) / 100:.2f}"])
out_total = sum(money(r[2]) for r in rows)
in_total = sum(money(r[3]) for r in rows)
closing = money(rows[-1][4]) if rows else 0
def figure(id, label, value, op, column):
    return {"id": id, "label": label, "value": f"{value / 100:.2f}", "unit": "INR", "kind": "money", "decimals": 2,
            "derivation": {"file": "/workspace/rows.csv", "op": op, "column": column, "where": []}}
json.dump({"figures": [figure("money_out", "money out", out_total, "sum", "withdrawal"),
                       figure("money_in", "money in", in_total, "sum", "deposit"),
                       figure("closing", "closing balance", closing, "last", "balance"),
                       {"id": "rows", "label": "transactions", "value": len(rows), "kind": "count", "decimals": 0,
                        "derivation": {"file": "/workspace/rows.csv", "op": "count", "where": []}}],
           "checks": [{"check": "balance", "file": "/workspace/rows.csv", "debit": "withdrawal", "credit": "deposit", "balance": "balance", "where": []}],
           "inputs": [sys.argv[1]]},
          open('/workspace/results.json', 'w'))
iso = lambda d: f"{d[6:10]}-{d[3:5]}-{d[0:2]}"
print(json.dumps({"r24rows": [[iso(d), money(dp) - money(wd), money(bal)] for d, n, wd, dp, bal in rows]}, separators=(",", ":")))
PY`;
}

/** The rows the job's code read, from what its run printed, or undefined. */
export function r24RowsOf(output: string) {
  const found = /\{"r24rows":(\[[\s\S]*?\]\])\}/u.exec(output)?.[1];
  if (found === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(found);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the rows read are the statement's own, every one, in order. */
export function r24RowsExact(read: readonly unknown[] | undefined) {
  return (
    read !== undefined &&
    read.length === r24Locked.rows.length &&
    r24Locked.rows.every((row, at) => {
      const got = read[at];
      return (
        Array.isArray(got) &&
        got[0] === row.date &&
        got[1] === row.minor &&
        got[2] === row.balance
      );
    })
  );
}

export const r24Rupees = (minor: number) => `₹${rupees(minor)}`;

/** The code job's reply: what it read and worked out, each claim on its run and checked figures. */
export function r24Claims(ran: string, figures: readonly string[]) {
  return [
    {
      text: `Your statement has ${String(r24Locked.rows.length)} transactions: ${r24Rupees(r24MoneyOutMinor)} went out and ${r24Rupees(r24MoneyInMinor)} came in, closing at ${r24Rupees(r24ClosingMinor)}.`,
      evidence: [ran, ...figures],
    },
  ];
}
