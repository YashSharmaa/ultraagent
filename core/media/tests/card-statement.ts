/**
 * A made-up card statement for the file card tests (FCG1 to FCG3): the cardholder's full number in
 * its header, as every real statement prints it, a charge taken twice the same day, and eating out
 * across three payees. Its rows are a table's, a tab between cells, as a table reader writes
 * them. The numbers are the networks' published test numbers, built here at run time so no file
 * holds one whole; no real person's statement is used.
 */

/** Mastercard's published test number, in fours as a statement prints it. */
export function headerCard() {
  return ["5555", "5555", "5555", "4444"].join(" ");
}

/** Visa's published test number. */
export function visaTestCard() {
  return ["4242", "4242", "4242", "4242"].join(" ");
}

/** Every digit of a card, for a search through anything written down. */
export function cardDigits(card: string) {
  return card.replaceAll(/\D/gu, "");
}

/** The charge taken twice, word for word, the same day. */
export const doubleCharge = "03/11/2026\tZOMATO ORDER\t300.00 Dr";

/**
 * The statement's text, its cells apart by a tab, or by `separator` for a PDF writer that draws no
 * tab ("|" reads as a table's bar to the statement reader).
 */
export function cardStatement(card = headerCard(), separator = "\t") {
  const lines = [
    "ACME BANK CREDIT CARD STATEMENT",
    `Card Number ${card}`,
    "Statement date 12/11/2026",
    "Statement period 01/11/2026 to 11/11/2026",
    "Date\tDescription\tAmount",
    "01/11/2026\tAMAZON RETAIL\t2,499.00 Dr",
    doubleCharge,
    doubleCharge,
    "05/11/2026\tSWIGGY FOOD\t450.00 Dr",
    "07/11/2026\tBESCOM ELECTRICITY\t1,800.00 Dr",
    "08/11/2026\tPAYMENT RECEIVED THANK YOU\t4,000.00 Cr",
    "09/11/2026\tCAFE COFFEE DAY\t180.00 Dr",
    // Money in, so no payee by money out moves, and enough rows that a PDF's own lines above
    // them (its properties) do not outnumber the table's.
    ...["02", "04", "06", "08", "10", "11"].map(
      (day) => `${day}/11/2026\tCASHBACK REWARD\t5.00 Cr`
    ),
    "Total of this statement 5,529.00",
    "Please pay by 02/12/2026. Late fees apply after that date.",
    "This statement is made up for a test, and no part of it is real.",
  ];
  return lines.join("\n").replaceAll("\t", separator);
}
