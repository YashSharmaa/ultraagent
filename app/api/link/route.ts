import { z } from "zod";
import { getAuth } from "@db/services/auth";
import { db } from "@db";
import { getAuthSession } from "@db/services/auth/session";
import { sessionConfirmed } from "@db/services/confirmations";
import {
  linkAuthorizationCallback,
  linkConfigured,
} from "@db/services/auth/link";

const privateHeaders = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
};

function plain(text: string, status: number) {
  return new Response(text, { status, headers: privateHeaders });
}

/**
 * Where a wallet connection a turn asked for starts, once its one-time link has opened a session.
 * Only the owner of a live challenge gets as far as the redirect, and linking and granting wallet
 * access still take consent on Link's own page. Everything else is done from the chat.
 */
export async function GET(request: Request) {
  const attempt = z
    .uuid()
    .safeParse(new URL(request.url).searchParams.get("attempt"));
  if (!attempt.success) return plain("Invalid wallet request.", 400);
  const session = await getAuthSession(request.headers);
  if (!session) return plain("This link has run out.", 401);
  // A link can be forwarded: a wallet is connected only once the code reached the owner's chat.
  if (!(await sessionConfirmed(db, session.session.id))) {
    const here = new URL(request.url);
    return new Response(null, {
      status: 303,
      headers: {
        ...privateHeaders,
        location: `/vault/confirm?next=${encodeURIComponent(`${here.pathname}${here.search}`)}`,
      },
    });
  }
  if (!linkConfigured()) return plain("Link is not configured.", 503);
  try {
    const callbackURL = await linkAuthorizationCallback(
      session.user.id,
      attempt.data
    );
    const errorCallback = new URL(callbackURL);
    errorCallback.searchParams.set("error", "authorization_failed");
    const auth = await getAuth();
    const result = await auth.api.connectLink({
      body: { callbackURL, errorCallbackURL: errorCallback.href },
      headers: request.headers,
      returnHeaders: true,
    });
    const headers = new Headers({
      ...privateHeaders,
      location: result.response.url,
    });
    for (const cookie of result.headers.getSetCookie()) {
      headers.append("set-cookie", cookie);
    }
    return new Response(null, { status: 303, headers });
  } catch {
    // Provider failures may carry tokens or upstream response bodies.
    return plain(
      "That did not work. Go back to your messages and ask again.",
      502
    );
  }
}
