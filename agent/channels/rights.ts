import { defineChannel, GET, POST } from "eve/channels";
import { ledgerKeyring, productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { channelNameOf } from "@core/rights/copy";
import { receiptLines, receiptPageHtml } from "@core/rights/receipt";
import { errorTagOf } from "@core/telemetry/sanitize";
import { brandName } from "@core/brand/mark";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  claimExportLink,
  closeRightsRequest,
  readErasureReceipt,
  readExportRequest,
  releaseExportLink,
} from "@db/services/rights";
import { auditLater } from "@agent/lib/messaging/trace";
import { exportTokenHash } from "@agent/lib/rights/desk";
import { buildExport } from "@agent/lib/rights/export";

/**
 * Where an export link and a receipt land. A link preview fetches every link it sees, so a GET
 * shows a page with a button and reads nothing, and only that button's POST spends the link and
 * gets the file. Neither says whether a token is any good until someone asks for the file.
 */
const noStore = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};

const copy = () => controlPlane.copy.rights;

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(heading: string, body: string, button?: string) {
  const form = button
    ? `<form method="post"><button type="submit">${escaped(button)}</button></form>`
    : "";
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escaped(heading)}</title><style>body{font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem}button{font:inherit;padding:.6rem 1rem}footer{margin-top:3rem;color:#888;font-size:.8rem}</style></head><body><h1>${escaped(heading)}</h1><p>${escaped(body)}</p>${form}<footer>${escaped(brandName(controlPlane))}</footer></body></html>`,
    {
      headers: {
        ...noStore,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
      },
    }
  );
}

/** The whole receipt, as a person reads it, with what it takes to check it underneath. */
function receiptPage(lines: readonly string[], signed: string) {
  return new Response(
    receiptPageHtml({
      heading: fillName(controlPlane, copy().receiptPageHeading),
      check: fillName(controlPlane, copy().receiptPageCheck),
      lines,
      signed,
      name: brandName(controlPlane),
    }),
    {
      headers: {
        ...noStore,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      },
    }
  );
}

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

export default defineChannel({
  routes: [
    GET("/rights/export/:token", () =>
      Promise.resolve(
        page(
          fillName(controlPlane, copy().exportPageHeading),
          fillName(controlPlane, copy().exportPageBody),
          fillName(controlPlane, copy().exportPageButton)
        )
      )
    ),
    POST("/rights/export/:token", async (_request, { params }) => {
      const gone = () => {
        const response = page(
          fillName(controlPlane, copy().exportPageHeading),
          fillName(controlPlane, copy().exportPageGone)
        );
        return new Response(response.body, {
          status: 410,
          headers: response.headers,
        });
      };
      const token = params.token ?? "";
      if (!tokenPattern.test(token)) return gone();
      const tokenHash = exportTokenHash(token);
      const claimed = await claimExportLink(db, tokenHash, new Date());
      if (!claimed) return gone();
      const startedAt = Date.now();
      try {
        const request = await readExportRequest(db, claimed.requestId);
        if (!request?.subjectHash || !request.workspaceId) return gone();
        const file = await buildExport({
          userId: claimed.userId,
          workspaceId: request.workspaceId,
          subjectHash: request.subjectHash,
          market: request.market,
        });
        await closeRightsRequest(db, claimed.requestId, {
          outcome: "delivered",
          at: new Date(),
        });
        auditLater({
          type: "export.delivered",
          actor: { kind: "user" },
          subject: request.subjectHash,
          market: request.market,
          channel: request.channel,
          target: { kind: "rights_request", id: claimed.requestId },
          dedupeKey: `export:${claimed.requestId}`,
        });
        auditLater({
          type: "rights.request_closed",
          actor: { kind: "system" },
          subject: request.subjectHash,
          market: request.market,
          channel: request.channel,
          reasonCode: "export",
          decision: "delivered",
          target: { kind: "rights_request", id: claimed.requestId },
          dedupeKey: `rights:${claimed.requestId}:closed`,
        });
        productionComposition.telemetry.metric(
          "export.duration",
          Date.now() - startedAt,
          { market: request.market }
        );
        return new Response(JSON.stringify(file, null, 2), {
          headers: {
            ...noStore,
            "content-type": "application/json; charset=utf-8",
            "content-disposition": 'attachment; filename="my-data.json"',
          },
        });
      } catch (cause) {
        console.error(`[rights] export failed: ${errorTagOf(cause)}`);
        // It can be tried again: nobody got anything, so the one use is still theirs.
        await releaseExportLink(db, tokenHash).catch(() => undefined);
        return new Response(null, { status: 503, headers: noStore });
      }
    }),
    // A receipt names nobody, and whoever holds its id can check it was not changed. A phone's
    // browser gets it as a page it can read, and anything else the signed JSON (decision Y2).
    GET("/rights/receipt/:id", async (request, { params }) => {
      const id = params.id ?? "";
      if (!/^[0-9a-f-]{36}$/u.test(id)) {
        return new Response(null, { status: 404, headers: noStore });
      }
      const saved = await readErasureReceipt(db, id);
      if (!saved) return new Response(null, { status: 404, headers: noStore });
      const verifyKey = ledgerKeyring()?.verifyKey;
      const signed = {
        receipt: saved.body,
        signature: saved.signature,
        keyId: saved.keyId,
        verifyKey: verifyKey
          ?.export({ format: "der", type: "spki" })
          .toString("base64"),
        signedText:
          "erasure-receipt-v1, a line break, and this receipt as JSON",
      };
      if (!(request.headers.get("accept") ?? "").includes("text/html")) {
        return Response.json(signed, { headers: noStore });
      }
      return receiptPage(
        receiptLines({
          copy: copy(),
          receipt: saved.body,
          channelName: channelNameOf(saved.body.channel),
          url: undefined,
          keyId: saved.keyId,
        }).map((line) => fillName(controlPlane, line)),
        JSON.stringify(signed, null, 2)
      );
    }),
  ],
});
