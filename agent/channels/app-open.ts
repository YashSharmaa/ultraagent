/**
 * The memory page as a Telegram Mini App (wave 6, 6E; decision PR5). On Telegram,
 * `request_memory_page` sends a button that opens the page inside the chat, and Telegram's own
 * signed opening (`initData`) stands in for the LINK code a forwarded link needs (FX15): it proves
 * which Telegram account opened the page, and only that account's own chat could have sent the code.
 * The check runs here, on the agent's server, because only the channel adapter holds the bot's
 * token and the web app may not import an adapter.
 *
 * - `GET /app-open/memory/:token`: an inert page. It reads nothing and spends nothing, so a link
 *   preview or a HEAD can never use a link up, and it says nothing about whether the token is good.
 *   Inside Telegram it keeps the signed opening in the tab's own storage and presses the one-time
 *   link's button itself, which opens a short session that waits for its code as always; outside
 *   Telegram it shows that button for a person to press.
 * - `POST /app-open/confirm`: from the memory page itself, once that session shows its code. The
 *   signed opening must be fresh and Telegram's, and the code (in the cookie only that browser
 *   holds) must be one waiting for the account that opened it. Then the session is confirmed
 *   exactly as the code arriving in their chat would confirm it, and the page opens.
 *
 * Telegram Web opens a Mini App in a frame on its own site, where a browser neither sets nor sends
 * the web app's cookies (they are `SameSite`), so a session could never hold there and the web app
 * refuses to be framed (wave 7 leftover 25). Framed in a browser, the page shows the button with
 * the link opening in a tab of its own, where the session holds and the code is the way in; the
 * phone and desktop apps open it in their own webview and go straight on, as before.
 *
 * Nothing here logs an address, a token, a code or anything the page posts.
 */
import { randomBytes } from "node:crypto";
import { defineChannel, GET, HEAD, POST } from "eve/channels";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { frameOrigin } from "@core/pages/script";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { confirmByCode } from "@db/services/confirmations";
import { findChannelIdentity } from "@db/services/messaging";
import { publicWebOrigin } from "@shared/environment/origin";
import { subjectHash } from "@agent/lib/messaging/subject";
import { logFailure } from "@agent/lib/messaging/trace";

const maxBody = 8 * 1024;
/** A one-time link's token: 32 random bytes in base64url (`db/services/web-grants.ts`). */
const grantToken = /^[A-Za-z0-9_-]{43}$/u;
/** The cookie the one-time link's button sets with the code its session shows (`web/auth`). */
const codeCookie = "oi_confirm_code";

const privateHeaders = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
};

/**
 * The opening page posts its form to `/grant/<token>/open`, whose check refuses `Origin: null`, and
 * a browser sends `Origin: null` on a form posted from a page under `no-referrer` (cold audit 28).
 * A same-origin referrer reaches only our own server, so the token in the path goes nowhere new; the
 * JSON and 503 answers keep `no-referrer`.
 */
const pageHeaders = { ...privateHeaders, "referrer-policy": "same-origin" };

async function plane() {
  return (await productionComposition.source.effective()).plane;
}

/** Where Telegram's own apps may frame this page from, asked of the adapter that knows (PR3). */
async function frameAncestors() {
  const current = await plane();
  for (const [market, config] of Object.entries(current.markets)) {
    if (config.channels.telegram?.enabled !== true) continue;
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The first market that answers is enough.
      const origins = await productionComposition
        .stackFor(market, { asDeployment: true })
        .channel.appFrameOrigins?.("telegram", {
          market,
          signal: AbortSignal.timeout(2000),
        });
      if (origins) {
        return origins.filter((origin) =>
          /^https:\/\/[a-z0-9.-]+$/u.test(origin)
        );
      }
    } catch {
      // Not this market.
    }
  }
  return [];
}

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * The page's one script: inside Telegram, keep the signed opening for the memory page to post, tell
 * Telegram the page is ready at full height through its own event bridge (never telegram.org's
 * script), and press the link's button; outside Telegram, wait for a person to press it.
 */
const openScript = String.raw`(function () {
  var hash = new URLSearchParams(location.hash.slice(1));
  var initData = hash.get("tgWebAppData") || "";
  var frame = document.body.getAttribute("data-frame") || "";
  function post(type) {
    try {
      if (window.TelegramWebviewProxy) { window.TelegramWebviewProxy.postEvent(type, "{}"); return; }
      if (window.parent !== window && frame) window.parent.postMessage(JSON.stringify({ eventType: type, eventData: {} }), frame);
    } catch (e) { /* not in Telegram */ }
  }
  if (initData.length === 0 || initData.length > 4096) {
    document.getElementById("manual").hidden = false;
    return;
  }
  try { sessionStorage.setItem("oi_app_open", initData); } catch (e) { /* the code is the way in */ }
  post("web_app_ready");
  post("web_app_expand");
  history.replaceState(null, "", location.pathname);
  // Telegram Web frames this page from its own site, where a browser keeps our sign-in out of the
  // frame: the button opens the page in a tab of its own, and the code is the way in there.
  if (!window.TelegramWebviewProxy && window.parent !== window) {
    document.getElementById("go").target = "_blank";
    document.getElementById("manual").hidden = false;
    return;
  }
  document.getElementById("go").submit();
})();`;

function openPage(
  token: string,
  words: { opening: string; open: string },
  frames: readonly string[]
) {
  const nonce = randomBytes(16).toString("base64");
  // Telegram's web app frames it from an origin the adapter names, and only that one is told.
  const frame = frames.find((origin) => frameOrigin.test(origin));
  const frameAttribute =
    frame === undefined ? "" : ` data-frame="${escaped(frame)}"`;
  return {
    nonce,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="same-origin"><meta name="color-scheme" content="light dark"><title>${escaped(words.opening)}</title><style nonce="${nonce}">body{font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;margin:0;min-height:100svh;display:flex;align-items:center;justify-content:center;background:#fbfaf7;color:#1d1c1a}@media (prefers-color-scheme:dark){body{background:#121211;color:#f0efec}}main{padding:24px;text-align:center}button{font:inherit;font-weight:600;padding:12px 22px;border-radius:999px;border:0;background:#1d1c1a;color:#fbfaf7}@media (prefers-color-scheme:dark){button{background:#f0efec;color:#121211}}[hidden]{display:none!important}</style></head><body${frameAttribute}><main><p>${escaped(words.opening)}</p><form id="go" method="post" action="/grant/${token}/open"><div id="manual" hidden><button type="submit">${escaped(words.open)}</button></div></form></main><script nonce="${nonce}">${openScript}</script></body></html>`,
  };
}

async function servePage(token: string, head: boolean) {
  const current = await plane();
  const words = current.copy.memoryPage;
  // Not one of ours: the same page, so nothing says whether a token was ever good.
  const shown = grantToken.test(token) ? token : "0".repeat(43);
  const ancestors = await frameAncestors();
  const { nonce, html } = openPage(
    shown,
    {
      opening: fillName(current, words.appOpening),
      open: fillName(current, words.appButton),
    },
    ancestors
  );
  return new Response(head ? null : html, {
    headers: {
      ...pageHeaders,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "form-action 'self'",
        "base-uri 'none'",
        `frame-ancestors ${ancestors.length > 0 ? ancestors.join(" ") : "'none'"}`,
      ].join("; "),
    },
  });
}

/**
 * Only the memory page posts here, from the web app's own public address: a form or a script
 * elsewhere is refused, and with no such address there is no Mini App to post from.
 */
function fromOurPage(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const ours = publicWebOrigin();
  if (ours === undefined) return false;
  const origin = request.headers.get("origin");
  if (origin === null) return request.headers.get("sec-fetch-site") !== "none";
  return origin === ours;
}

const confirmBodySchema = z.object({ initData: z.string().min(1).max(4096) });

/** The Telegram account a signed opening names, read only to find whose it is. The adapter checks it. */
function openerOf(initData: string) {
  const raw = new URLSearchParams(initData).get("user");
  if (!raw) return undefined;
  try {
    const parsed = z
      .object({ id: z.union([z.number().int(), z.string().regex(/^\d+$/u)]) })
      .safeParse(JSON.parse(raw));
    return parsed.success ? String(parsed.data.id) : undefined;
  } catch {
    return undefined;
  }
}

function codeOf(request: Request) {
  const cookies = request.headers.get("cookie") ?? "";
  const found = new RegExp(
    `(?:^|;\\s*)${codeCookie}=(\\d{6})(?:;|$)`,
    "u"
  ).exec(cookies);
  return found?.[1];
}

function answer(ok: boolean) {
  return new Response(JSON.stringify({ ok }), {
    status: ok ? 200 : 403,
    headers: { ...privateHeaders, "content-type": "application/json" },
  });
}

async function confirm(request: Request) {
  if (!fromOurPage(request)) return answer(false);
  const text = await request.text();
  if (text.length > maxBody) return answer(false);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return answer(false);
  }
  const parsed = confirmBodySchema.safeParse(body);
  const code = codeOf(request);
  if (!parsed.success || code === undefined) return answer(false);
  const opener = openerOf(parsed.data.initData);
  if (opener === undefined) return answer(false);
  const identity = await findChannelIdentity(db, "telegram", opener);
  if (!identity) return answer(false);
  const now = Date.now();
  const verdict = await productionComposition
    .stackFor(identity.market)
    .channel.verifyAppOpen?.(
      {
        channel: "telegram",
        initData: parsed.data.initData,
        expectedUserId: opener,
        now,
      },
      {
        market: identity.market,
        signal: AbortSignal.timeout(3000),
        // Whose opening this is, so a market that serves only some people serves them (LB2).
        correlationHash: subjectHash("telegram", opener),
      }
    )
    .catch((cause: unknown) => {
      logFailure("app open", cause);
      return undefined;
    });
  if (verdict?.ok !== true) return answer(false);
  // The same step as the code arriving in their own chat (FX15): only their rows, once, in time.
  const confirmed = await confirmByCode(db, {
    userId: identity.userId,
    code,
    now: new Date(now),
  });
  return answer(confirmed.outcome === "confirmed");
}

export default defineChannel({
  routes: [
    GET("/app-open/memory/:token", async (_request, { params }) => {
      try {
        return await servePage(params.token ?? "", false);
      } catch (cause) {
        logFailure("app open page", cause);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    HEAD("/app-open/memory/:token", async (_request, { params }) => {
      try {
        return await servePage(params.token ?? "", true);
      } catch (cause) {
        logFailure("app open page", cause);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
    POST("/app-open/confirm", async (request) => {
      try {
        return await confirm(request);
      } catch (cause) {
        logFailure("app open confirm", cause);
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }),
  ],
});
