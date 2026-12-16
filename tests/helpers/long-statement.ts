/**
 * A made-up business account in the acceptance run's 40 shape over as many months as a case needs
 * (decision SXS2-P3-6): the same subscriptions, usage bills, rent, payroll and payouts every month,
 * a little everyday spending twice a month (each amount its own and within a third of its usual, so
 * nothing ordinary reads as paid twice, as jumped or as a monthly bill), and in its last two months
 * the four things 40 planted: a same-day duplicate, a supplier paid twice, a lookalike payee and a
 * large new payee. Its last month also doubles a subscription and spikes a usage bill. A running
 * balance after every row, worked out so it reconciles.
 */

/** `count` months from `start` ("2024-01"), each as "YYYY-MM". */
export function monthsFrom(start: string, count: number) {
  const [year = 2026, month = 1] = start.split("-").map(Number);
  return Array.from({ length: count }, (_, at) => {
    const index = month - 1 + at;
    return `${String(year + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, "0")}`;
  });
}

/** What a model would name for the account's categories, as `from_their_file` takes them. */
export const longStatementRules = {
  categories: [
    { match: "Harbor", category: "Design" },
    { match: "Harbr", category: "Design" },
    { match: "Payroll", category: "Payroll" },
    { match: "rent", category: "Rent" },
    { match: "payout", category: "Income" },
  ],
};

/**
 * The account as a CSV export. `priced` charges a subscription another price before a month, and
 * `planted` adds rows of a case's own.
 */
export function longStatementCsv(input: {
  readonly months: readonly string[];
  readonly priced?: readonly {
    readonly payee: string;
    readonly before: string;
    readonly price: number;
  }[];
  readonly planted?: readonly (readonly [string, string, number])[];
}) {
  const { months: span } = input;
  const price = (payee: string, normal: number, month: string) => {
    const change = input.priced?.find((one) => one.payee === payee);
    return change !== undefined && month < change.before
      ? -change.price
      : -normal;
  };
  const rows: (readonly [string, string, number])[] = [];
  for (const [at, month] of span.entries()) {
    const last = at === span.length - 1;
    rows.push(
      [`${month}-01`, "Docs Suite", price("Docs Suite", 72, month)],
      [`${month}-02`, "Office rent", -1800],
      [`${month}-03`, "Sketchpad", price("Sketchpad", 45, month)],
      [`${month}-05`, "Notepad Cloud", last ? -192 : -96],
      [`${month}-07`, "Team Chat", price("Team Chat", 87.5, month)],
      [`${month}-09`, "Code Host", price("Code Host", 44, month)],
      [`${month}-11`, "Video Calls", -15.99],
      [`${month}-15`, "Payroll", -12_000],
      [
        `${month}-20`,
        "Cloud Compute",
        last ? -2940.17 : -(400 + ((at * 37) % 90) + 0.13),
      ],
      [`${month}-21`, "Model API", -(200 + ((at * 53) % 60) + 0.41)],
      [`${month}-28`, "Payroll", -12_000],
      [`${month}-06`, "Client payout", 21_000],
      [`${month}-19`, "Client payout", 17_500],
      [`${month}-10`, "Fuel Stop", -(62 + (at % 9) + 0.25)],
      [`${month}-23`, "Fuel Stop", -(63 + ((at + 4) % 9) + 0.6)],
      [`${month}-12`, "Courier Co", -(38 + (at % 7) + 0.5)],
      [`${month}-25`, "Courier Co", -(39 + ((at + 3) % 7) + 0.15)]
    );
  }
  const [before = "", end = ""] = span.slice(-2);
  rows.push(
    [`${before}-03`, "Sketchpad", price("Sketchpad", 45, before)],
    [`${before}-12`, "Harbor Design Studio", -2400],
    [`${before}-14`, "Harbor Design Studio", -2400],
    [`${end}-02`, "Harbr Design Studio", -9800],
    [`${end}-18`, "Transfer to R Mehta Consulting", -15_000],
    ...(input.planted ?? [])
  );
  let balance = 4_825_000;
  return [
    "date,description,amount_usd,balance_usd",
    ...rows
      .toSorted((a, b) => a[0].localeCompare(b[0]))
      .map(([date, payee, amount]) => {
        balance += Math.round(amount * 100);
        return `${date},${payee},${amount.toFixed(2)},${(balance / 100).toFixed(2)}`;
      }),
  ].join("\n");
}

/** 34 months, Jan 2024 to Oct 2026, with Sketchpad charged twice on one day every fourth month. */
export function recurringDuplicateCsv() {
  const span = monthsFrom("2024-01", 34);
  return longStatementCsv({
    months: span,
    planted: span
      .filter((_, at) => at % 4 === 3 && at < span.length - 2)
      .map((month) => [`${month}-03`, "Sketchpad", -45] as const),
  });
}
