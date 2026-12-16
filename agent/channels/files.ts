import { createHash } from "node:crypto";
import { defineChannel, GET, HEAD, POST } from "eve/channels";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { storedPageSchema } from "@core/pages/model";
import { pageHtml } from "@core/pages/render";
import type { PageView } from "@core/pages/render";
import { pageContentPolicy, pageScript } from "@core/pages/script";
import { errorTagOf } from "@core/telemetry/sanitize";
import { brandName } from "@core/brand/mark";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { readMadeFileByToken } from "@db/services/files";
import type { MadeFileRow } from "@db/services/files";
import {
  isShareToken,
  readSharedPage,
  shareMadePage,
  unshareMadePage,
} from "@db/services/pages";
import { madeFileLink, madeFileUrl } from "@agent/lib/documents/files";
import { auditLater } from "@agent/lib/messaging/trace";
import { isMemoryCopy } from "@agent/lib/memory/snapshot";
import { pageCardFor } from "@agent/lib/pages/card";
import { pageCopyOf } from "@agent/lib/pages/copy";

/**
 * Where a file's link lands. A hosted page opens on a GET, as a page is meant to, with no script
 * but its own (HP6). A document or a picture opens on a button: a link preview fetches every
 * link it sees, and a GET that handed over the file would hand it to that too. Nobody is told
 * whether a token was ever any good.
 *
 * A hosted page has two kinds of link (wave 4, A). Its owner's, which shows who it was made for
 * and the share box, and whose POSTs make or stop the one share link; and that share link, a longer
 * token, which shows a copy without their name and nothing to share it on with. A share POST has to
 * come from the page itself: a header a form cannot send, and a same-origin fetch.
 */
const privateHeaders = {
  "cache-control": "private, no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};

const scriptHash = (script: string) =>
  createHash("sha256").update(script).digest("base64");
const pageHash = scriptHash(pageScript);

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function plainPage(
  heading: string,
  body: string,
  button?: string,
  status = 200
) {
  const form = button
    ? `<form method="post"><button type="submit">${escaped(button)}</button></form>`
    : "";
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escaped(heading)}</title><style>body{font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem}button{font:inherit;padding:.6rem 1rem}footer{margin-top:3rem;color:#888;font-size:.8rem}</style></head><body><h1>${escaped(heading)}</h1><p>${escaped(body)}</p>${form}<footer>${escaped(brandName(controlPlane))}</footer></body></html>`,
    {
      status,
      headers: {
        ...privateHeaders,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      },
    }
  );
}

const gone = () =>
  plainPage(
    fillName(controlPlane, controlPlane.product.name),
    fillName(controlPlane, controlPlane.copy.files.pageGone),
    undefined,
    410
  );

async function bytesOf(row: {
  readonly market: string;
  readonly blobKey: string;
}) {
  return productionComposition
    .stackFor(row.market, { asDeployment: true })
    .blob.get(row.blobKey, {
      market: row.market,
      signal: AbortSignal.timeout(20_000),
    });
}

/** A POST from the page's own script: a header no form can send, and no other site's fetch. */
function fromThePage(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return (
    request.headers.get("x-page-action") === "1" &&
    (site === null || site === "same-origin")
  );
}

function refused(status = 403) {
  return new Response(null, { status, headers: privateHeaders });
}

function pageAnswer(
  body:
    | { readonly url: string; readonly until: string }
    | { readonly stopped: true }
) {
  return new Response(JSON.stringify(body), {
    headers: {
      ...privateHeaders,
      "content-type": "application/json; charset=utf-8",
    },
  });
}

/** How long the channel apps' framing origins are kept before they are asked again. */
const framesKeptMs = 60_000;

/** The channel apps' framing origins, and when they were asked. */
interface KnownFrames {
  readonly at: number;
  readonly origins: readonly string[];
}

let frames: KnownFrames = { at: 0, origins: [] };

/**
 * Where a channel's own app may frame our pages from (decision PR3): Telegram Web opens a Mini App
 * in a frame, the phone apps in a webview. Asked of the adapter that knows, through the market's
 * port, the first market with Telegram on that answers.
 */
async function frameAncestors() {
  if (Date.now() - frames.at < framesKeptMs) return frames.origins;
  const { plane } = await productionComposition.source.effective();
  let origins: readonly string[] = [];
  for (const [market, config] of Object.entries(plane.markets)) {
    if (config.channels.telegram?.enabled !== true) continue;
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The first market that answers is enough.
      const found = await productionComposition
        .stackFor(market, { asDeployment: true })
        .channel.appFrameOrigins?.("telegram", {
          market,
          signal: AbortSignal.timeout(2000),
        });
      if (found) {
        origins = found;
        break;
      }
    } catch {
      // Not this market.
    }
  }
  frames = { at: Date.now(), origins };
  return origins;
}

/** The stored page, read back through its schema. Undefined for a page that does not read back. */
function storedPage(bytes: Uint8Array) {
  const parsed = storedPageSchema.safeParse(
    JSON.parse(new TextDecoder().decode(bytes))
  );
  if (!parsed.success) {
    console.error("[files] a stored page did not read back");
    return undefined;
  }
  return parsed.data;
}

/**
 * A page as its link's holder sees it: stored as its blocks and drawn here, read back through its
 * schema first. A row in any other shape (the HTML pages kept before wave 4, whose 7 days ended
 * long ago) fails that read and is gone (cold audit 300). Its preview's card is the card of the
 * token it was opened by, where a phone can reach it (PR1).
 */
async function servePage(
  row: MadeFileRow,
  view: Omit<PageView, "copy" | "card">,
  token: string
): Promise<Response> {
  const bytes = await bytesOf(row);
  if (!bytes || row.format !== "page") return gone();
  const page = storedPage(bytes);
  if (!page) return gone();
  const { plane } = await productionComposition.source.effective();
  const link = madeFileLink(token);
  const ancestors = await frameAncestors();
  return new Response(
    pageHtml(page, {
      ...view,
      copy: pageCopyOf(plane),
      card: link === undefined ? undefined : { url: `${link}/card.png` },
      frames: ancestors,
    }),
    {
      headers: {
        ...privateHeaders,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": pageContentPolicy(
          pageHash,
          view.mode === "owner",
          ancestors
        ),
      },
    }
  );
}

/** A made page's row by either of its links, owner's or share copy's. Undefined for anything else. */
async function pageByToken(token: string, now: Date) {
  if (isShareToken(token)) return readSharedPage(db, token, now);
  const row = await readMadeFileByToken(db, token, now);
  return row?.kind === "page" ? row : undefined;
}

/**
 * The page's card picture (PR1), for whoever holds a link to the page: the chat's preview, a link
 * preview's fetcher, a person. A GET that hands over a picture of a page anyone with its link can
 * read anyway. Drawn now where it was never kept. Nothing says whether a token was ever good.
 */
async function serveCard(token: string, head: boolean): Promise<Response> {
  const nothing = () =>
    new Response(null, { status: 404, headers: privateHeaders });
  const row = await pageByToken(token, new Date());
  if (row?.format !== "page") return nothing();
  const ctl = { market: row.market, signal: AbortSignal.timeout(20_000) };
  const stack = productionComposition.stackFor(row.market, {
    asDeployment: true,
  });
  const bytes = await stack.blob.get(row.blobKey, ctl);
  const page = bytes ? storedPage(bytes) : undefined;
  if (!page) return nothing();
  const { plane } = await productionComposition.source.effective();
  const card = await pageCardFor({ stack, ctl, plane, row, page });
  if (!card) return nothing();
  return new Response(head ? null : Buffer.from(card), {
    headers: {
      ...privateHeaders,
      "content-type": "image/png",
      "content-length": String(card.byteLength),
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}

/** The page by its link, owner's or share copy's, or our gone page. */
async function openPage(token: string) {
  const now = new Date();
  if (isShareToken(token)) {
    const row = await readSharedPage(db, token, now);
    return row ? servePage(row, { mode: "shared" }, token) : gone();
  }
  const row = await readMadeFileByToken(db, token, now);
  if (!row) return gone();
  if (row.kind !== "page") {
    return plainPage(row.title, row.name, "Open");
  }
  return servePage(
    row,
    {
      mode: "owner",
      shared:
        row.shareTokenHash !== null &&
        (row.shareExpiresAt?.getTime() ?? 0) > now.getTime(),
      // A copy of their memory page is theirs alone (PR10).
      shareable: !isMemoryCopy(row.name),
    },
    token
  );
}

/** A name a browser saves the file as, with nothing in it that a header could take another way. */
function dispositionName(name: string) {
  return name.replaceAll(/[^\w.-]/gu, "_").slice(0, 80) || "file";
}

export default defineChannel({
  routes: [
    GET("/files/:token", async (_request, { params }) => {
      try {
        return await openPage(params.token ?? "");
      } catch (cause) {
        console.error(`[files] page failed: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    // A preview's fetcher can ask what a link is first. The same answer, with no body.
    HEAD("/files/:token", async (_request, { params }) => {
      try {
        const answer = await openPage(params.token ?? "");
        return new Response(null, {
          status: answer.status,
          headers: answer.headers,
        });
      } catch (cause) {
        console.error(`[files] page failed: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    GET("/files/:token/card.png", async (_request, { params }) => {
      try {
        return await serveCard(params.token ?? "", false);
      } catch (cause) {
        console.error(`[files] card failed: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    HEAD("/files/:token/card.png", async (_request, { params }) => {
      try {
        return await serveCard(params.token ?? "", true);
      } catch (cause) {
        console.error(`[files] card failed: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    POST("/files/:token/share", async (request, { params }) => {
      if (!fromThePage(request)) return refused();
      try {
        const now = new Date();
        // A copy of their memory page is never shared, whatever a page posts (PR10).
        const own = await readMadeFileByToken(db, params.token ?? "", now);
        if (own && isMemoryCopy(own.name)) return refused();
        const made = await shareMadePage(db, params.token ?? "", now);
        if (!made) return refused(410);
        auditLater({
          type: "page.shared",
          actor: { kind: "user" },
          market: made.row.market,
          target: { kind: "page", id: made.row.id },
          reasonCode: "page_button",
        });
        return pageAnswer({
          url: madeFileUrl(made.token),
          until: made.row.expiresAt.toISOString(),
        });
      } catch (cause) {
        console.error(`[files] share failed: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    POST("/files/:token/unshare", async (request, { params }) => {
      if (!fromThePage(request)) return refused();
      try {
        const row = await unshareMadePage(db, params.token ?? "", new Date());
        if (!row) return refused(410);
        auditLater({
          type: "page.unshared",
          actor: { kind: "user" },
          market: row.market,
          target: { kind: "page", id: row.id },
          reasonCode: "page_button",
        });
        return pageAnswer({ stopped: true });
      } catch (cause) {
        console.error(`[files] unshare failed: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    POST("/files/:token", async (_request, { params }) => {
      try {
        const row = await readMadeFileByToken(
          db,
          params.token ?? "",
          new Date()
        );
        if (!row || row.kind === "page") return gone();
        // A stored page's JSON is read only through its renderer, never handed over raw.
        const bytes = await bytesOf(row);
        if (!bytes) return gone();
        return new Response(Buffer.from(bytes), {
          headers: {
            ...privateHeaders,
            "content-type": row.mediaType,
            "content-disposition": `attachment; filename="${dispositionName(row.name)}"`,
            "content-security-policy": "default-src 'none'; sandbox",
          },
        });
      } catch (cause) {
        console.error(`[files] file failed: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
  ],
});
