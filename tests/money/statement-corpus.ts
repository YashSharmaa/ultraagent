/**
 * Made-up bank and card exports in the 11 layouts the statement reader must read (MM-STATEMENT-
 * READER; multimodal review 2.2, improvements 4.5), each with the truth it was made from: every
 * row's date, amount and running balance. Seeded, so every run makes the same files. No real
 * bank, account, person or reference is in it: names, handles and references are made up here.
 *
 * - `statementCorpus` makes 30 correct files a layout, 50 to 500 rows each.
 * - `plantedErrors` makes 300 files with one balance error each, 50 of each signature kind.
 * - `plantedDuplicates` makes 150 UPI files with one double payment each, whose narrations differ
 *   in their references, handles and remarks.
 */

export const layouts = [
  "value-date-drcr",
  "withdrawal-deposit",
  "month-names",
  "days-under-13",
  "drcr-suffix",
  "tab-separated",
  "xlsx-text",
  "quoted-lakh",
  "particulars-dr-cr-bal",
  "upi-narrations",
  "signed-iso",
] as const;
export type Layout = (typeof layouts)[number];

interface TrueRow {
  /** ISO. */
  readonly date: string;
  readonly payee: string;
  /** Signed, in paise or cents: negative is money out. */
  readonly minor: number;
  /** In paise or cents. */
  readonly balance: number;
}

export interface MadeStatement {
  readonly layout: Layout;
  readonly name: string;
  readonly text: string;
  /** What the file says, row by row, in its order. */
  readonly rows: readonly TrueRow[];
  /** Every day in it is 12 or under, so only the market's convention can say the order. */
  readonly daysUnder13: boolean;
}

/** mulberry32, as the review's probes used. */
export function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Random = () => number;
function pick<T>(random: Random, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("nothing to pick from");
  return item;
}
const between = (random: Random, low: number, high: number) =>
  low + Math.floor(random() * (high - low + 1));

const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** Western grouping, "12,345.67". */
function grouped(minor: number) {
  const whole = Math.floor(Math.abs(minor) / 100);
  const paise = Math.abs(minor) % 100;
  return `${whole.toLocaleString("en-US")}.${pad(paise)}`;
}

/** Indian grouping, "1,23,456.78". */
function lakh(minor: number) {
  const whole = String(Math.floor(Math.abs(minor) / 100));
  const paise = pad(Math.abs(minor) % 100);
  if (whole.length <= 3) return `${whole}.${paise}`;
  let head = whole.slice(0, -3);
  const pairs: string[] = [];
  while (head.length > 2) {
    pairs.unshift(head.slice(-2));
    head = head.slice(0, -2);
  }
  if (head !== "") pairs.unshift(head);
  return `${[...pairs, whole.slice(-3)].join(",")}.${paise}`;
}

const plain = (minor: number) =>
  `${String(Math.floor(Math.abs(minor) / 100))}.${pad(Math.abs(minor) % 100)}`;

/** How a spreadsheet's raw number cell reads: no grouping, no trailing zero. */
const raw = (minor: number) => String(Math.abs(minor) / 100);

/** A running balance as printed: a minus in front when the account is overdrawn. */
const owing = (written: (minor: number) => string, minor: number) =>
  `${minor < 0 ? "-" : ""}${written(minor)}`;

// Who is paid, and who pays ------------------------------------------------------------

const merchants = [
  "AMAZON",
  "SWIGGY",
  "ZOMATO",
  "BIGBASKET",
  "UBER INDIA",
  "FLIPKART",
  "AIRTEL",
  "CROMA",
  "DMART",
  "MYNTRA",
];
const people = ["RAVI KUMAR", "PRIYA NAIR", "ANIL MEHTA", "SNEHA RAO"];
const remarks = [
  "Payment from Phone",
  "PAY",
  "UPI",
  "dinner",
  "groceries",
  "Sent via app",
  "monthly",
  "NA",
];
const banks = ["HDFC", "ICIC", "SBIN", "UTIB", "KKBK"];
const handleBanks = ["okaxis", "okicici", "ybl", "paytm", "oksbi", "ibl"];

function reference(random: Random, digits: number) {
  return Array.from({ length: digits }, (_, at) =>
    String(at === 0 ? 1 + Math.floor(random() * 9) : Math.floor(random() * 10))
  ).join("");
}

function handleOf(random: Random, name: string) {
  const base = name
    .toLowerCase()
    .replaceAll(/[^a-z]/gu, "")
    .slice(0, 10);
  return `${base}${pick(random, ["", "1", "99", ".pay", "upi"])}@${pick(random, handleBanks)}`;
}

/** A UPI narration in one of the shapes Indian banks print, its handle and remark varying. */
function upiNarration(random: Random, name: string) {
  const ref = reference(random, 12);
  const handle = handleOf(random, name);
  const remark = pick(random, remarks);
  const ifsc = `${pick(random, banks)}0${reference(random, 6)}`;
  switch (between(random, 0, 3)) {
    case 0:
      return `UPI-${name}-${handle}-${ifsc}-${ref}-${remark}`;
    case 1:
      return `UPI/DR/${ref}/${name}/${pick(random, banks)}/${handle}/${remark}`;
    case 2:
      return `UPI/P2M/${ref}/${name}/${remark}/${pick(random, banks)} Bank`;
    default:
      return `UPI-${name}-${ref}-${remark}`;
  }
}

/** A row's narration in a plain layout: card spends, transfers, salary, rent. */
function plainNarration(random: Random, outgoing: boolean) {
  if (!outgoing) {
    return pick(random, [
      "NEFT SALARY ACME TECHNOLOGIES",
      "IMPS REFUND FLIPKART",
      `UPI CREDIT ${pick(random, people)}`,
      "INTEREST CREDIT",
    ]);
  }
  return pick(random, [
    `POS ${pick(random, merchants)}`,
    `UPI ${pick(random, merchants)}`,
    `NEFT ${pick(random, people)}`,
    "ATM WITHDRAWAL",
    `BILL PAY ${pick(random, ["ELECTRICITY", "WATER", "GAS"])}`,
  ]);
}

// The rows themselves -----------------------------------------------------------------

/** Days in order over three months from August 2026; with `under13`, only the 1st to the 12th. */
function datesFor(random: Random, count: number, under13: boolean) {
  const days: string[] = [];
  const months = [8, 9, 10];
  for (let at = 0; at < count; at += 1) {
    const month = months[Math.floor((at * months.length) / count)] ?? 8;
    const span = under13 ? 12 : 28;
    days.push(`2026-${pad(month)}-${pad(1 + Math.floor(random() * span))}`);
  }
  return days.toSorted();
}

interface Movement {
  readonly date: string;
  readonly payee: string;
  readonly minor: number;
}

function movementsFor(
  random: Random,
  count: number,
  options: { readonly under13: boolean; readonly upi: boolean }
): Movement[] {
  const dates = datesFor(random, count, options.under13);
  return dates.map((date) => {
    const incoming = random() < 0.2;
    const size = incoming
      ? between(random, 50_000, 9_000_000)
      : between(random, 1_000, 2_500_000);
    const payee = options.upi
      ? upiNarration(
          random,
          incoming
            ? pick(random, people)
            : pick(random, [...merchants, ...people])
        )
      : plainNarration(random, !incoming);
    return { date, payee, minor: incoming ? size : -size };
  });
}

function withBalances(movements: readonly Movement[], opening: number) {
  let balance = opening;
  return movements.map((movement) => {
    balance += movement.minor;
    return { ...movement, balance };
  });
}

const ddmmyyyy = (date: string, separator = "/") => {
  const [year, month, day] = date.split("-");
  return `${day ?? ""}${separator}${month ?? ""}${separator}${year ?? ""}`;
};
const ddmmyy = (date: string) => {
  const [year = "", month, day] = date.split("-");
  return `${day ?? ""}/${month ?? ""}/${year.slice(2)}`;
};
const monthWords = (date: string, separator: " " | "-") => {
  const [year, month, day] = date.split("-");
  return `${day ?? ""}${separator}${monthNames[Number(month) - 1] ?? ""}${separator}${year ?? ""}`;
};

const csvCell = (text: string) =>
  /[",\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

/** The text of one file in its layout, from its rows. */
function render(layout: Layout, rows: readonly TrueRow[], random: Random) {
  const lines: string[] = [];
  const add = (cells: readonly string[], delimiter = ",") =>
    lines.push(
      cells
        .map((cell) => (delimiter === "," ? csvCell(cell) : cell))
        .join(delimiter)
    );
  switch (layout) {
    case "value-date-drcr":
      add([
        "Txn Date",
        "Value Date",
        "Description",
        "Ref No./Cheque No.",
        "Amount",
        "Dr/Cr",
        "Balance",
      ]);
      for (const row of rows) {
        add([
          ddmmyyyy(row.date),
          ddmmyyyy(row.date),
          row.payee,
          `0000${reference(random, 8)}`,
          grouped(row.minor),
          row.minor < 0 ? "DR" : "CR",
          owing(grouped, row.balance),
        ]);
      }
      break;
    case "withdrawal-deposit":
      lines.push(
        "Statement of account,,,,,,",
        "Account No :,XXXXXXXX4821,,,,,"
      );
      add([
        "Date",
        "Narration",
        "Chq./Ref.No.",
        "Value Dt",
        "Withdrawal Amt.",
        "Deposit Amt.",
        "Closing Balance",
      ]);
      for (const row of rows) {
        add([
          ddmmyy(row.date),
          row.payee,
          `0000${reference(random, 8)}`,
          ddmmyy(row.date),
          row.minor < 0 ? plain(row.minor) : "",
          row.minor > 0 ? plain(row.minor) : "",
          owing(plain, row.balance),
        ]);
      }
      break;
    case "month-names":
      add(["Tran Date", "Particulars", "Debit", "Credit", "Balance"]);
      for (const row of rows) {
        add([
          monthWords(row.date, random() < 0.5 ? " " : "-"),
          row.payee,
          row.minor < 0 ? grouped(row.minor) : "",
          row.minor > 0 ? grouped(row.minor) : "",
          owing(grouped, row.balance),
        ]);
      }
      break;
    case "days-under-13":
      add(["Date", "Description", "Debit", "Credit", "Balance"]);
      for (const row of rows) {
        add([
          ddmmyyyy(row.date),
          row.payee,
          row.minor < 0 ? plain(row.minor) : "",
          row.minor > 0 ? plain(row.minor) : "",
          owing(plain, row.balance),
        ]);
      }
      break;
    case "drcr-suffix":
      add(["Date", "Description", "Amount", "Balance"]);
      for (const row of rows) {
        add([
          ddmmyyyy(row.date, "-"),
          row.payee,
          `${grouped(row.minor)} ${row.minor < 0 ? "Dr" : "Cr"}`,
          `${grouped(row.balance)} ${row.balance < 0 ? "Dr" : "Cr"}`,
        ]);
      }
      break;
    case "tab-separated":
      add(["Date", "Description", "Withdrawals", "Deposits", "Balance"], "\t");
      for (const row of rows) {
        add(
          [
            ddmmyyyy(row.date),
            row.payee,
            row.minor < 0 ? grouped(row.minor) : "",
            row.minor > 0 ? grouped(row.minor) : "",
            owing(grouped, row.balance),
          ],
          "\t"
        );
      }
      break;
    case "xlsx-text":
      lines.push("Sheet: Statement");
      add(["Date", "Narration", "Debit", "Credit", "Balance"], "\t");
      for (const row of rows) {
        add(
          [
            row.date,
            row.payee,
            row.minor < 0 ? raw(row.minor) : "",
            row.minor > 0 ? raw(row.minor) : "",
            `${row.balance < 0 ? "-" : ""}${raw(row.balance)}`,
          ],
          "\t"
        );
      }
      break;
    case "quoted-lakh":
      add(["Date", "Description", "Amount (INR)", "Balance (INR)"]);
      for (const row of rows) {
        lines.push(
          [
            ddmmyyyy(row.date),
            csvCell(row.payee),
            `"${row.minor < 0 ? "-" : ""}${lakh(row.minor)}"`,
            `"${row.balance < 0 ? "-" : ""}${lakh(row.balance)}"`,
          ].join(",")
        );
      }
      break;
    case "particulars-dr-cr-bal":
      lines.push("STATE BANK STATEMENT,,,,,", "Account,XXXXXXX9302,,,,");
      add(["Tran Date", "CHQNO", "PARTICULARS", "DR", "CR", "BAL"]);
      for (const row of rows) {
        add([
          ddmmyyyy(row.date, "-"),
          random() < 0.3 ? reference(random, 6) : "",
          row.payee,
          row.minor < 0 ? plain(row.minor) : "",
          row.minor > 0 ? plain(row.minor) : "",
          owing(plain, row.balance),
        ]);
      }
      break;
    case "upi-narrations":
      add([
        "Date",
        "Narration",
        "Withdrawal Amt",
        "Deposit Amt",
        "Closing Balance",
      ]);
      for (const row of rows) {
        add([
          ddmmyyyy(row.date),
          row.payee,
          row.minor < 0 ? plain(row.minor) : "",
          row.minor > 0 ? plain(row.minor) : "",
          owing(plain, row.balance),
        ]);
      }
      break;
    case "signed-iso":
      add(["date", "description", "amount_usd", "balance_usd"]);
      for (const row of rows) {
        add([
          row.date,
          row.payee,
          `${row.minor < 0 ? "-" : ""}${plain(row.minor)}`,
          `${row.balance < 0 ? "-" : ""}${plain(row.balance)}`,
        ]);
      }
      break;
  }
  return lines.join("\n");
}

/** One correct file. */
export function makeStatement(
  layout: Layout,
  random: Random,
  count: number,
  options: { readonly under13?: boolean } = {}
): MadeStatement {
  const under13 = options.under13 ?? layout === "days-under-13";
  const movements = movementsFor(random, count, {
    under13,
    upi: layout === "upi-narrations",
  });
  const rows = withBalances(
    movements,
    between(random, 20_000_000, 100_000_000)
  );
  return {
    layout,
    name: `${layout}-${String(count)}`,
    text: render(layout, rows, random),
    rows,
    daysUnder13: under13,
  };
}

/** 30 correct files a layout, 50 to 500 rows each: at least 30,000 rows in all. */
export function statementCorpus(seed = 20_261_113): readonly MadeStatement[] {
  const random = seeded(seed);
  return layouts.flatMap((layout) =>
    Array.from({ length: 30 }, () =>
      makeStatement(layout, random, between(random, 50, 500))
    )
  );
}

// Planted errors ------------------------------------------------------------------------

/** The kinds of single error a running balance shows, and the pattern each must be read as. */
export const plantedKinds = [
  ["misprinted", "misprinted"],
  ["sign", "sign"],
  ["repeated", "repeated"],
  ["swapped", "swapped"],
  ["missing", "one_off"],
  ["misread", "one_off"],
] as const;
type PlantedKind = (typeof plantedKinds)[number][0];

export interface PlantedStatement extends MadeStatement {
  readonly kind: PlantedKind;
  /** The place in the file's rows the error is at. */
  readonly at: number;
}

/** One error planted in a correct file's rows, before they are written out. */
function plant(rows: readonly TrueRow[], kind: PlantedKind, at: number) {
  const out = [...rows];
  const row = out[at];
  if (!row) return out;
  switch (kind) {
    case "misprinted":
      out[at] = { ...row, balance: row.balance + 90_000 };
      break;
    case "sign":
      out[at] = { ...row, minor: -row.minor };
      break;
    case "repeated":
      out.splice(at + 1, 0, { ...row });
      break;
    case "swapped": {
      const next = out[at + 1];
      if (next) {
        out[at] = { ...next, date: row.date };
        out[at + 1] = { ...row };
      }
      break;
    }
    case "missing":
      out.splice(at, 1);
      break;
    case "misread":
      out[at] = { ...row, minor: row.minor - 12_345 };
      break;
  }
  return out;
}

/**
 * 300 files with one error each, 50 of each kind, across the layouts. A swap is of two rows on one
 * day, which no reading by date can put right. The truth kept is what the file says.
 */
export function plantedErrors(seed = 20_261_114): readonly PlantedStatement[] {
  const random = seeded(seed);
  return plantedKinds.flatMap(([kind]) =>
    Array.from({ length: 50 }, (_, number) => {
      const layout = layouts[number % layouts.length] ?? "signed-iso";
      const made = makeStatement(layout, random, between(random, 50, 120));
      // Two rows on one day, for a swap; any inner row otherwise.
      const sameDay = made.rows.findIndex(
        (row, at) =>
          at > 2 &&
          at < made.rows.length - 3 &&
          row.date === made.rows[at + 1]?.date &&
          row.minor !== made.rows[at + 1]?.minor
      );
      const at =
        kind === "swapped" && sameDay !== -1
          ? sameDay
          : between(random, 3, made.rows.length - 4);
      const rows = plant(made.rows, kind, at);
      return {
        ...made,
        name: `${kind}-${String(number)}`,
        text: render(layout, rows, random),
        rows,
        kind,
        at,
      };
    })
  );
}

// Planted double payments ------------------------------------------------------------------

export interface DuplicatedStatement extends MadeStatement {
  /** The two rows of the double payment, by their place in the file's rows. */
  readonly pair: readonly [number, number];
}

/**
 * 150 UPI files, each with a payee paid the same amount twice within three days, the two
 * narrations differing in their reference, handle and remark. A third have every day 12 or
 * under, where the day order decides which rows are three days apart. Each file also carries a
 * month's rent, a maid's pay and a subscription, paid the same each month, which are not leads.
 */
export function plantedDuplicates(
  seed = 20_261_115
): readonly DuplicatedStatement[] {
  const random = seeded(seed);
  return Array.from({ length: 150 }, (_, number) => {
    const under13 = number % 3 === 0;
    const base = movementsFor(random, between(random, 40, 90), {
      under13,
      upi: true,
    });
    const monthly = [
      ["RAJESH SHARMA RENT", 2_500_000],
      ["SUNITA MAID", 300_000],
      ["NETFLIX", 64_900],
    ] as const;
    const regular = monthly.flatMap(([name, minor], which) =>
      ["08", "09", "10"].map((month) => ({
        date: `2026-${month}-${pad(1 + which * 2)}`,
        payee: upiNarration(random, name),
        minor: -minor,
      }))
    );
    const twice = pick(random, [
      "BLUE TOKAI",
      "CHAI POINT",
      "DECATHLON",
      "NYKAA",
    ]);
    const minor = -between(random, 20_000, 900_000);
    const day = between(random, 2, under13 ? 9 : 25);
    const apart = between(random, 0, 3);
    const doubled = [
      {
        date: `2026-09-${pad(day)}`,
        payee: upiNarration(random, twice),
        minor,
      },
      {
        date: `2026-09-${pad(day + apart)}`,
        payee: upiNarration(random, twice),
        minor,
      },
    ];
    const all = [...base, ...regular, ...doubled].toSorted((a, b) =>
      a.date.localeCompare(b.date)
    );
    const rows = withBalances(all, between(random, 5_000_000, 50_000_000));
    const first = rows.findIndex((row) => row.payee === doubled[0]?.payee);
    const second = rows.findIndex((row) => row.payee === doubled[1]?.payee);
    return {
      layout: "upi-narrations" as const,
      name: `duplicate-${String(number)}`,
      text: render("upi-narrations", rows, random),
      rows,
      daysUnder13: under13,
      pair: [first, second] as const,
    };
  });
}
