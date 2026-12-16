/**
 * The page `/pay/<token>` draws (decision FN6): who is paid what, where those details came from,
 * and on to the person's UPI app at once, with a button for a browser that waits. No script, and
 * every word is config copy filled by code from the row.
 */
import type { ControlPlane } from "@core/control-plane/types";
import { rupees } from "@core/commerce/last-mile";
import { fillName } from "@core/turn/entry";

/** What the page needs of a payment row. */
export interface PayPageRow {
  readonly payeeAddress: string;
  readonly payeeName: string;
  readonly amountMinor: number;
  readonly note: string | null;
  readonly reference: string | null;
  readonly source: "store_page" | "their_words";
  readonly site: string | null;
}

type Plane = Pick<ControlPlane, "product" | "copy">;

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(title: string, body: string, redirect?: string) {
  const refresh =
    redirect === undefined
      ? ""
      : `<meta http-equiv="refresh" content="0;url=${escaped(redirect)}">`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escaped(title)}</title>${refresh}<style>body{font:17px/1.45 system-ui,sans-serif;margin:0;padding:24px 16px;background:#fafaf7;color:#1b1b18}main{max-width:420px;margin:0 auto}h1{font-size:22px;margin:0 0 12px}.amount{font-size:34px;font-weight:650;margin:8px 0}.payee{margin:0 0 4px}.muted{color:#5c5c55;font-size:15px}a.button{display:block;text-align:center;background:#1b1b18;color:#fff;text-decoration:none;padding:14px;border-radius:12px;margin:20px 0 12px;font-weight:600}@media (prefers-color-scheme:dark){body{background:#151513;color:#efefe9}.muted{color:#a8a89f}a.button{background:#efefe9;color:#151513}}</style></head><body><main>${body}</main></body></html>`;
}

/**
 * The page for a payment that still lasts. `link` is the one that opens their UPI app on exactly
 * this payment, written by the market's own rail (`handOffLink`), never by us here.
 */
export function payPageHtml(plane: Plane, row: PayPageRow, link: string) {
  const copy = plane.copy.commerce;
  const named = (text: string) => fillName(plane, text);
  const from =
    row.source === "store_page" && row.site
      ? named(copy.payPageFromStore).replaceAll("{{site}}", row.site)
      : named(copy.payPageFromYou);
  const body = `<h1>${escaped(named(copy.payPageTitle))}</h1>
<p class="amount">${escaped(rupees(row.amountMinor))}</p>
<p class="payee">${escaped(row.payeeName)} · ${escaped(row.payeeAddress)}</p>
${row.note ? `<p class="muted">${escaped(row.note)}</p>` : ""}
<p class="muted">${escaped(from)}</p>
<a class="button" href="${escaped(link)}">${escaped(named(copy.payPageButton))}</a>
<p class="muted">${escaped(named(copy.payPagePin))}</p>`;
  return page(named(copy.payPageTitle), body, link);
}

/** The page for a link that has run out, or never was. It says nothing more than that. */
export function payGoneHtml(plane: Plane) {
  const copy = plane.copy.commerce;
  const named = (text: string) => fillName(plane, text);
  return page(
    named(copy.payPageTitle),
    `<h1>${escaped(named(copy.payPageTitle))}</h1><p>${escaped(named(copy.payPageGone))}</p>`
  );
}
