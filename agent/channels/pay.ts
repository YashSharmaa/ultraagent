/**
 * `/pay/<token>`: a UPI payment handed to a person's own UPI app (decision FN6). A chat button can
 * carry only an https address, and a UPI app's own link is not one (beyond F-4), so the button opens
 * this page, which says who is paid what and where those details came from, and sends their phone
 * on to their UPI app's link at once (written by the market's own rail), with a button for a
 * browser that waits for a tap. It moves no money: their app asks for their PIN, and nothing is
 * paid until they approve it there. The page holds no script, takes nothing in, and says nothing
 * about a token that is wrong or has run out but that it has run out. Nothing here logs a token, a
 * payee or an amount.
 */
import { defineChannel, GET, HEAD } from "eve/channels";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { markPayLinkOpened, readPayLink } from "@db/services/pay-links";
import { payGoneHtml, payPageHtml } from "@agent/lib/commerce/pay-page";
import { logFailure } from "@agent/lib/messaging/trace";

const headers = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

async function plane() {
  return (await productionComposition.source.effective()).plane;
}

async function answer(token: string, withBody: boolean) {
  try {
    const row = await readPayLink(db, token, Date.now());
    if (!row) {
      return new Response(withBody ? payGoneHtml(await plane()) : null, {
        status: 404,
        headers,
      });
    }
    // The link to their app, in the market's own rail's format: none there, and there is no page.
    const link = await productionComposition
      .stackFor(row.market, { asDeployment: true })
      .payments.handOffLink(
        {
          payeeAddress: row.payeeAddress,
          payeeName: row.payeeName,
          amountMinor: row.amountMinor,
          currency: row.currency,
          note: row.note ?? undefined,
          reference: row.reference ?? undefined,
        },
        { market: row.market, signal: AbortSignal.timeout(5000) }
      );
    if (link === undefined) {
      return new Response(withBody ? payGoneHtml(await plane()) : null, {
        status: 404,
        headers,
      });
    }
    // A link preview's HEAD opens nothing: only a real visit is noted.
    if (withBody) await markPayLinkOpened(db, row.id, Date.now());
    return new Response(
      withBody ? payPageHtml(await plane(), row, link) : null,
      {
        status: 200,
        headers,
      }
    );
  } catch (cause) {
    logFailure("pay page", cause);
    return new Response(null, { status: 500, headers });
  }
}

export default defineChannel({
  routes: [
    GET("/pay/:token", async (_request, { params }) =>
      answer(params.token ?? "", true)
    ),
    HEAD("/pay/:token", async (_request, { params }) =>
      answer(params.token ?? "", false)
    ),
  ],
});
