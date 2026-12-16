/**
 * The "checked" chip (bet 11, decision FI15): our judge made visible on a result's card. Every
 * claim a worker hands back is read against what it read before anyone hears it; the card says how
 * many stood, and where they were checked, in a line under it: "✓ 3 of 3 checked on the stores'
 * pages". A count of nought
 * says nothing, and the line never claims more than the judge kept. Pure.
 */

/** Where a kind of job's claims were checked, in the words the chip uses. */
const checkedOn = {
  shopping: "on the stores' pages",
  flight: "on the airline sites' pages",
  browser: "on the sites' own pages",
  research: "against their sources",
} as const satisfies Readonly<Record<string, string>>;

function whereChecked(kind: string) {
  return (
    Object.entries(checkedOn).find(([named]) => named === kind)?.[1] ??
    "against what was read"
  );
}

export function checkedChip(input: {
  /** Claims the judge kept: each backed by something read. */
  readonly kept: number;
  /** Claims it could not stand behind, which go hedged if at all. */
  readonly hedged: number;
  readonly kind: string;
}) {
  const of = input.kept + input.hedged;
  if (input.kept <= 0 || of <= 0) return undefined;
  const where = whereChecked(input.kind);
  return `✓ ${String(input.kept)} of ${String(of)} checked ${where}`;
}

/**
 * The chip drawn on a card of options read off pages (F70; FI15's line stays under the card): every
 * row's name and price was found on the page it was read on before the card was drawn, or the row
 * was dropped. Says no more than that check, which is code's, and nothing of the judge's, which
 * comes after.
 */
export function cardCheckedChip(kind: string, rows: number) {
  if (rows <= 0) return undefined;
  switch (kind) {
    case "product":
      return rows === 1
        ? "✓ Price checked on the store's page"
        : `✓ All ${String(rows)} prices checked on the stores' pages`;
    case "flight":
      return "✓ Fares checked on the page they were read on";
    default:
      return "✓ Checked on the pages they were read on";
  }
}
