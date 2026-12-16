import { NextResponse, type NextRequest } from "next/server";
import { getAuthSession } from "@db/services/auth/session";
import { env } from "@shared/environment/env";
import {
  operatorCookie,
  operatorToken,
  readOperatorSession,
} from "@shared/identity/operator-access";

/** What a person's account has no part in, and no answer it gives can open. */
const privateHeaders = {
  "cache-control": "no-store, no-transform",
  // Not `no-referrer`: a browser then says `Origin: null` on the sign-in form, which is refused.
  // Another site still hears nothing of where someone came from.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex",
};

/**
 * The public pages anyone opens with no account (`/trust` and `/waitlist`): the framework's own
 * words for a page that is never kept, which a header set here replaces rather than joins, and
 * `no-transform`, so the edge in front injects no script and rewrites no address (OPH45).
 */
const publicPageHeaders = {
  "cache-control":
    "private, no-cache, no-store, max-age=0, must-revalidate, no-transform",
};

/**
 * On every `/ops` answer, pages and API alike (decision OV10; review finding D11): no third-party
 * script, font or frame, and nothing may put the console inside a page of its own. A page the
 * console renders takes `operatorPagePolicy` in its place, which adds the nonce its framework's own
 * scripts need (RAP8).
 */
const operatorHeaders = {
  ...privateHeaders,
  "content-security-policy":
    "default-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};

/** Whether this framework draws its scripts with `eval` here: development's React, for its stacks. */
function development() {
  return env.NODE_ENV === "development";
}

/** One answer's nonce, never another's. */
function drawNonce() {
  return Buffer.from(crypto.randomUUID()).toString("base64");
}

/**
 * A page rendered under `policy`, which holds `nonce`: Next.js reads the nonce off the request it
 * renders and puts it on its own scripts, and a page's own script reads it as `x-nonce` (RAP7).
 */
function underPolicy(
  request: NextRequest,
  policy: string,
  nonce: string,
  headers: Readonly<Record<string, string>>
) {
  const forwarded = new Headers(request.headers);
  forwarded.set("content-security-policy", policy);
  forwarded.set("x-nonce", nonce);
  const response = NextResponse.next({ request: { headers: forwarded } });
  for (const [name, value] of Object.entries(headers)) {
    response.headers.set(name, value);
  }
  response.headers.set("content-security-policy", policy);
  return response;
}

/**
 * The console's pages (RAP8): the console's own policy, with the framework's inline scripts let in
 * by this answer's nonce. No `strict-dynamic`, so the dashboard's one script, a file of this
 * origin, still runs by `'self'`. React writes some styles inline.
 */
function operatorPagePolicy(nonce: string) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${development() ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * The operator console. It does not exist while the token is unset, and nothing but its own
 * cookie opens it, whatever else a request holds. Three things here are not a read: signing in, a
 * founder's change to the prompt registry on its one route under `/ops/prompts/change/` (decision
 * PRG117), and a founder's invite or removal of a lead at `/ops/waitlist/change` (WLM35), each POST
 * alone; every other request that is not a read stops at this door.
 * The API under `/ops/api` answers a missing sitting with a 401, never a redirect, and refuses any
 * request that carries an `Authorization` header: there is no bearer in v1 (review finding D1).
 */
function operatorGate(request: NextRequest) {
  if (!operatorToken()) return new NextResponse(null, { status: 404 });
  const { pathname } = request.nextUrl;
  const signingIn = pathname === "/ops/session";
  const changing =
    pathname.startsWith("/ops/prompts/change/") ||
    pathname === "/ops/waitlist/change";
  const api = pathname === "/ops/api" || pathname.startsWith("/ops/api/");
  const reading = request.method === "GET" || request.method === "HEAD";
  if (signingIn || changing ? request.method !== "POST" : !reading) {
    return new NextResponse(null, {
      status: 405,
      headers: { allow: signingIn || changing ? "POST" : "GET, HEAD" },
    });
  }
  if (api && request.headers.has("authorization")) {
    return new NextResponse(null, { status: 401, headers: operatorHeaders });
  }
  const signedIn = readOperatorSession(
    request.cookies.get(operatorCookie.name)?.value,
    Date.now()
  );
  if (api && !signedIn) {
    return new NextResponse(null, { status: 401, headers: operatorHeaders });
  }
  if (!signingIn && !signedIn && pathname !== "/ops/login") {
    // A change with no sitting is sent to sign in as a new page, never posted on to it.
    return NextResponse.redirect(new URL("/ops/login", request.url), {
      status: changing ? 303 : 307,
      headers: operatorHeaders,
    });
  }
  // The API and the three posts answer with no page; every read of a page renders one (RAP8).
  if (api || signingIn || changing) {
    return NextResponse.next({ headers: operatorHeaders });
  }
  const nonce = drawNonce();
  return underPolicy(request, operatorPagePolicy(nonce), nonce, privateHeaders);
}

/**
 * The public record, its policies and the waitlist, which anyone reads with no account (the site
 * audit of 2026-11-28, LND11). An edge in front of the app once put its analytics script into
 * these pages; `deploy/Caddyfile` now tells it not to, and this makes sure no script anyone adds
 * could run here anyway: a script runs only by a nonce drawn for this one answer, which Next.js
 * puts on its own scripts as it renders (so these pages render per request), and the page may
 * send nothing to any other origin. React writes some styles inline, so those stay allowed.
 */
function publicPageGate(request: NextRequest) {
  const nonce = drawNonce();
  return underPolicy(
    request,
    pagePolicy(nonce, { formsHere: true }),
    nonce,
    publicPageHeaders
  );
}

/**
 * The policy of a page anyone reads and of a page a person's own link or session opens (RAP7), for
 * one answer's nonce. A signed-in page's form may land on another origin: the wallet's step on
 * `/vault/confirm` posts to `/api/link`, which goes on to the wallet's own consent page, and a
 * browser holds a form's redirects to `form-action` too, so only the public pages keep their forms
 * here.
 */
function pagePolicy(nonce: string, options: { readonly formsHere: boolean }) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development() ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    ...(options.formsHere ? ["form-action 'self'"] : []),
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * A page that holds a person's own things, or the link that opens them (`/vault`, `/memory`,
 * `/grant/<token>`, RAP7): the private headers, and a policy under which no script but our own
 * runs, by this answer's nonce, and nothing is sent to another origin.
 */
function privatePage(request: NextRequest) {
  const nonce = drawNonce();
  return underPolicy(
    request,
    pagePolicy(nonce, { formsHere: false }),
    nonce,
    privateHeaders
  );
}

/**
 * Whether a path is one of the pages anyone reads with no account: `/trust`, the pages under it, and
 * `/waitlist`. The waitlist's own routes (`/waitlist/join`, `/waitlist/leave`) answer a form and are
 * not pages, so they keep their own answer's headers.
 */
function isPublicPage(pathname: string) {
  return (
    pathname === "/trust" ||
    pathname.startsWith("/trust/") ||
    pathname === "/waitlist"
  );
}

/**
 * A one-time link holds its token in its address, so nothing it lands on may give that away, and
 * no script but our own runs on it (RAP7).
 */
function grantGate(request: NextRequest) {
  return privatePage(request);
}

/**
 * What takes a session that a one-time link or /account/signin opened; with none, a person hears
 * that the link has run out, and a call from a page hears nothing.
 */
async function sessionGate(request: NextRequest, pathname: string) {
  if (await getAuthSession(request.headers)) {
    // A page under the policy its things need (RAP7); a call from a page renders nothing.
    return pathname.startsWith("/api/")
      ? NextResponse.next({ headers: privateHeaders })
      : privatePage(request);
  }
  return pathname.startsWith("/api/")
    ? new NextResponse(null, { status: 401, headers: privateHeaders })
    : NextResponse.redirect(new URL("/vault/expired", request.url), {
        headers: privateHeaders,
      });
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  if (pathname === "/ops" || pathname.startsWith("/ops/")) {
    return operatorGate(request);
  }
  if (
    pathname.startsWith("/grant/") ||
    pathname === "/vault/expired" ||
    pathname.startsWith("/status/confirm/") ||
    pathname.startsWith("/status/leave/")
  ) {
    return grantGate(request);
  }
  if (
    pathname === "/vault" ||
    pathname.startsWith("/vault/") ||
    pathname === "/memory" ||
    pathname.startsWith("/memory/") ||
    pathname === "/api/link" ||
    pathname.startsWith("/api/trpc/")
  ) {
    return sessionGate(request, pathname);
  }
  // The public record and the waitlist open by themselves, under a policy no added script passes,
  // and are never kept or altered on the way (`no-transform`, OPH45).
  if (isPublicPage(pathname)) return publicPageGate(request);
  // Everything else opens by itself or does not exist. The waitlist's own routes and a webhook are
  // meant for someone with no session, and the agent's server checks its own routes.
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|fonts|favicon.ico|icon\\.svg$|apple-icon\\.png$|opengraph-image\\.png$).*)",
  ],
};
