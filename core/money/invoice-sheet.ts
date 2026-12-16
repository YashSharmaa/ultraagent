/**
 * An invoice's page, decided here word for word from its figures (decision MO6), so the adapter
 * only places it and the read-back is held to exactly what was asked to be drawn: the title, the
 * number, both tax ids, every line's amount, the taxable value, each tax with its rate, the total,
 * and the total in words. The UPI QR code is drawn from modules made from the market's own rail's
 * link, and its link is what the person's client's UPI app opens. Pure.
 */
import type { QrModules } from "../commerce/qr/encode";
import type { InvoiceSheet } from "../ports/invoice";
import { invoiceMoney } from "./invoice";
import type { InvoiceFigures } from "./invoice";
import { dayShown } from "./model";

export interface InvoiceParties {
  readonly seller: {
    readonly name: string;
    readonly address?: readonly string[] | undefined;
    readonly email?: string | undefined;
    readonly upi?: string | undefined;
  };
  readonly client: {
    readonly name: string;
    readonly address?: readonly string[] | undefined;
    readonly email?: string | undefined;
  };
}

/** "7.5", "1", "12": a quantity as an invoice shows it. */
function quantityShown(quantity: number) {
  return String(Number(quantity.toFixed(3)));
}

/** "11 Nov 2026". */
function dateShown(day: string) {
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(Date.UTC(year, month - 1, date, 12));
}

export function invoiceSheet(input: {
  readonly figures: InvoiceFigures;
  readonly number: string;
  readonly issuedOn: string;
  readonly dueOn: string;
  readonly parties: InvoiceParties;
  /** Modules of the code their client scans, made from the rail's own link. */
  readonly qr?: QrModules | undefined;
  readonly footer: readonly string[];
}) {
  const { figures, parties } = input;
  const money = (minor: number) => invoiceMoney(minor, figures.currency);
  // The config's own name for a tax id, as the figures carry it, never one written here (XJ4).
  const { idLabel } = figures;
  const withCode = figures.lines.some((line) => line.code !== undefined);
  const columns = [
    "Description",
    ...(withCode ? ["SAC/HSN"] : []),
    "Qty",
    "Rate",
    "Amount",
  ];
  const numeric = [false, ...(withCode ? [false] : []), true, true, true];
  const rows = figures.lines.map((line) => [
    line.description,
    ...(withCode ? [line.code ?? ""] : []),
    quantityShown(line.quantity),
    money(line.unitMinor),
    money(line.amountMinor),
  ]);
  const totals: [string, string][] = [
    [
      figures.taxes.length > 0 && figures.kind === "gst-india"
        ? "Taxable value"
        : "Subtotal",
      money(figures.subtotalMinor),
    ],
    ...figures.taxes.map((tax): [string, string] => [
      tax.label,
      money(tax.amountMinor),
    ]),
    ["Total", money(figures.totalMinor)],
  ];
  const facts: [string, string][] = [
    ["Invoice no.", input.number],
    ["Date", dateShown(input.issuedOn)],
    ["Due", dateShown(input.dueOn)],
  ];
  if (figures.placeOfSupply !== undefined) {
    facts.push(["Place of supply", figures.placeOfSupply]);
  }
  const sellerLines = [
    ...(parties.seller.address ?? []),
    ...(figures.sellerTaxId !== undefined && idLabel !== undefined
      ? [`${idLabel} ${figures.sellerTaxId}`]
      : []),
    ...(parties.seller.email === undefined ? [] : [parties.seller.email]),
  ];
  const clientLines = [
    ...(parties.client.address ?? []),
    ...(figures.clientTaxId !== undefined && idLabel !== undefined
      ? [`${idLabel} ${figures.clientTaxId}`]
      : []),
    ...(parties.client.email === undefined ? [] : [parties.client.email]),
  ];
  const upi = parties.seller.upi;
  const sheet: InvoiceSheet = {
    title: figures.title,
    number: input.number,
    facts,
    seller: { name: parties.seller.name, lines: sellerLines },
    client: {
      heading: "Bill to",
      name: parties.client.name,
      lines: clientLines,
    },
    columns,
    numeric,
    rows,
    totals,
    inWords: figures.totalInWords,
    payment:
      upi === undefined
        ? undefined
        : {
            heading: "Pay by UPI",
            lines: [`UPI ID ${upi}`, `Amount ${money(figures.totalMinor)}`],
            qr:
              input.qr === undefined
                ? undefined
                : {
                    size: input.qr.size,
                    modules: input.qr.modules.map((row) => [...row]),
                    caption: `Scan with any UPI app to pay ${money(figures.totalMinor)} for ${input.number}`,
                  },
          },
    footer: [...input.footer],
  };
  const mustSay = [
    sheet.title,
    input.number,
    ...(figures.sellerTaxId === undefined ? [] : [figures.sellerTaxId]),
    ...(figures.clientTaxId === undefined ? [] : [figures.clientTaxId]),
    ...rows.map((row) => row.at(-1) ?? ""),
    ...totals.flatMap(([label, value]) =>
      label.includes("%") ? [label, value] : [value]
    ),
    ...(sheet.inWords === undefined ? [] : [sheet.inWords]),
    ...(upi === undefined ? [] : [upi]),
  ];
  // Each row as drawn, its cells in order, so a figure must read back on its own row (MD3): the
  // facts, each line's figures after its words, and the totals. A line's words are theirs, and a
  // character the PDF's fonts cannot draw comes back as another, so they are not held to it.
  const drawnRows: readonly (readonly string[])[] = [
    ...facts,
    ...rows.map((row) => row.slice(1)),
    ...totals,
  ];
  return { sheet, mustSay, rows: drawnRows };
}

/** The chat's own words for a made invoice, every figure from the same figures as the file. */
export function invoiceSaid(input: {
  readonly figures: InvoiceFigures;
  readonly number: string;
  readonly client: string;
  readonly dueOn: string;
}) {
  const { figures } = input;
  const money = (minor: number) => invoiceMoney(minor, figures.currency);
  return {
    headline: `${figures.title} ${input.number} for ${input.client}: ${money(figures.totalMinor)}, due ${dayShown(input.dueOn)}.`,
    taxes:
      figures.taxes.length === 0
        ? undefined
        : `${figures.taxes.map((tax) => `${tax.label} ${money(tax.amountMinor)}`).join(" and ")} on ${money(figures.subtotalMinor)}.`,
  };
}
