/**
 * The money desk (wave 9, 9B; decisions MO1 to MO12): its tools' rows in the tools table, kept
 * here so `config/control-plane.ts` stays under its cap (IX5), as the monitors' and automations'
 * are; and the tax fields its invoices take in each market, with the desk's own clock. Every tool
 * is behind `features.moneyDesk`, off where a market opens and on for the founders at `internal`
 * (FD1). Nothing here moves money: a payee's [Pay] is the money last mile's UPI hand-off, behind
 * `moneyLastMile` (on at `internal`, EON3), and a subscription is cancelled only by the browser on
 * its own site after a yes that names it (N4, `realSiteCommits`).
 */
import { defineMoneyDesk } from "@core/control-plane/money";
import { moneyDeskTimes } from "./settings";

export const moneyTools = {
  // Turning the desk on or off, and the card now. Reading and keeping their own rows, nothing sent.
  "money-desk": {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyDesk",
    slots: {},
  },
  // Something they spent, received, owe or pay every month, from their own words or a statement.
  // A payee's UPI ID is a payee: asked about with the value shown where it did not come from them.
  "money-note": {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyDesk",
    slots: {
      title: "payee",
      upi: "payee",
      amount_minor: "amount",
      on: "date",
      every_day: "date",
    },
  },
  // Paid, dismissed or stopped: a row of theirs, by its id on the card. Its line names the row,
  // which for a forwarded alert, bill or statement is the payee as that text wrote it (`titled` in
  // `core/money/read.ts`; SCV-PV19), so it reads as the document it came from.
  "money-update": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "document",
    feature: "moneyDesk",
    slots: { item: "id" },
  },
  // An invoice made from their figures by our own template, every figure worked out in code and
  // read back from the made file before it goes to them. Making one sends it to nobody else.
  "invoice-make": {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyDesk",
    port: "document",
    slots: {
      client: "recipient",
      client_email: "recipient",
      client_tax_id: "id",
      lines: "amount",
      rate_percent: "amount",
      seller_upi: "payee",
    },
  },
  // Paid, cancelled, or a chaser now. A chaser goes to the client only on [Send], its own yes.
  "invoice-update": {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyDesk",
    slots: { invoice: "id" },
  },
  // Cancelling a subscription: a browser job on the service's own site, after a yes naming it.
  "subscription-cancel": {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyDesk",
    port: "browser",
    slots: { item: "id" },
  },
  // The code agent's: the subscriptions a statement job found, read off its own machine by our
  // code and each line checked against the statement, kept on their own money desk (MO10). Like
  // every code agent tool it needs `codeExecution`; the tool itself keeps nothing where the money
  // desk is off in their market.
  keep_money_items: {
    effectClass: "reversible",
    reads: "machine",
    port: "compute",
    feature: "codeExecution",
    slots: {},
  },
  // Watching a purchase's price inside its return window; it only ever tells them.
  "price-protect": {
    effectClass: "reversible",
    reads: "own",
    feature: "moneyDesk",
    slots: { url: "url", paid_minor: "amount", until: "date" },
  },
} as const;

/** GST state codes, as the first two digits of a GSTIN name them (GSTN's state code list). */
const indiaStates = {
  "01": { name: "Jammu and Kashmir" },
  "02": { name: "Himachal Pradesh" },
  "03": { name: "Punjab" },
  "04": { name: "Chandigarh", utgst: true },
  "05": { name: "Uttarakhand" },
  "06": { name: "Haryana" },
  "07": { name: "Delhi" },
  "08": { name: "Rajasthan" },
  "09": { name: "Uttar Pradesh" },
  "10": { name: "Bihar" },
  "11": { name: "Sikkim" },
  "12": { name: "Arunachal Pradesh" },
  "13": { name: "Nagaland" },
  "14": { name: "Manipur" },
  "15": { name: "Mizoram" },
  "16": { name: "Tripura" },
  "17": { name: "Meghalaya" },
  "18": { name: "Assam" },
  "19": { name: "West Bengal" },
  "20": { name: "Jharkhand" },
  "21": { name: "Odisha" },
  "22": { name: "Chhattisgarh" },
  "23": { name: "Madhya Pradesh" },
  "24": { name: "Gujarat" },
  "26": {
    name: "Dadra and Nagar Haveli and Daman and Diu",
    utgst: true,
  },
  "27": { name: "Maharashtra" },
  "29": { name: "Karnataka" },
  "30": { name: "Goa" },
  "31": { name: "Lakshadweep", utgst: true },
  "32": { name: "Kerala" },
  "33": { name: "Tamil Nadu" },
  "34": { name: "Puducherry" },
  "35": { name: "Andaman and Nicobar Islands", utgst: true },
  "36": { name: "Telangana" },
  "37": { name: "Andhra Pradesh" },
  "38": { name: "Ladakh", utgst: true },
  "97": { name: "Other Territory" },
} as const;

export const moneyDesk = defineMoneyDesk({
  invoiceTax: {
    in: {
      kind: "gst-india",
      currency: "INR",
      title: "Tax Invoice",
      titleUnregistered: "Invoice",
      idLabel: "GSTIN",
      // The slabs in force from 22 September 2025 (the GST Council's 56th meeting): nil, 0.25%,
      // 3%, 5%, 18% and 40%. 12% and 28% were folded into them. To confirm with counsel (MO3).
      ratesBp: [0, 25, 300, 500, 1800, 4000],
      defaultRateBp: 1800,
      numberMaxLength: 16,
      dueDays: 15,
      states: indiaStates,
      footer: ["Whether tax is payable on reverse charge: No"],
      readFrom: "https://cbic-gst.gov.in/gst-goods-services-rates.html",
      readOn: "2026-11-11",
    },
    au: {
      kind: "gst-australia",
      currency: "AUD",
      title: "Tax invoice",
      titleUnregistered: "Invoice",
      idLabel: "ABN",
      rateBp: 1000,
      buyerNamedFromMinor: 100_000,
      dueDays: 14,
      footer: [],
      readFrom:
        "https://www.ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/tax-invoices",
      readOn: "2026-11-11",
    },
    us: {
      kind: "none",
      currency: "USD",
      title: "Invoice",
      dueDays: 30,
      footer: [],
    },
    ca: {
      kind: "none",
      currency: "CAD",
      title: "Invoice",
      dueDays: 30,
      footer: [],
    },
  },
  card: moneyDeskTimes.card,
  payeeMinute: moneyDeskTimes.payeeMinute,
  chasers: moneyDeskTimes.chasers,
  keepDays: moneyDeskTimes.keepDays,
  protectFromBp: moneyDeskTimes.protectFromBp,
  cancelSites: {
    Netflix: "netflix.com",
    Spotify: "spotify.com",
    "YouTube Premium": "youtube.com",
    "Amazon Prime": "amazon.in",
    JioHotstar: "hotstar.com",
    "Google One": "one.google.com",
    "Microsoft 365": "account.microsoft.com",
    Adobe: "account.adobe.com",
    Canva: "canva.com",
    Notion: "notion.so",
    Figma: "figma.com",
    Slack: "slack.com",
    Zoom: "zoom.us",
    GitHub: "github.com",
    Dropbox: "dropbox.com",
  },
});
