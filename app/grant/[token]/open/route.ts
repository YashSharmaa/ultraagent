import { APIError } from "better-auth/api";
import { cameFromOurOwnPage, seeOther } from "@app/_lib/public-form";
import { errorTagOf } from "@core/telemetry/sanitize";
import { getAuth } from "@db/services/auth";
import { confirmMinutes } from "@db/services/confirmations";
import { confirmCodeCookie } from "@web/auth/request-scope";

const noStore = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "same-origin",
};

const gone = () => seeOther("/vault/expired");

/**
 * The button on a one-time link. It spends the link and opens a short session on this browser,
 * shut until the code it shows arrives in the owner's chat, then goes where the turn that made the
 * link said. Any link that does not open, for whatever
 * reason, gets the same page, so nothing here says whether a token ever existed.
 */
export async function POST(
  request: Request,
  { params }: RouteContext<"/grant/[token]/open">
) {
  if (!cameFromOurOwnPage(request)) return new Response(null, { status: 403 });
  const { token } = await params;
  try {
    const auth = await getAuth();
    const opened = await auth.api.openWebGrant({
      body: { token },
      headers: request.headers,
      returnHeaders: true,
    });
    const headers = new Headers({
      ...noStore,
      location: opened.response.target,
    });
    for (const cookie of opened.headers.getSetCookie()) {
      headers.append("set-cookie", cookie);
    }
    // The code goes to this browser and nowhere else, for the page to show until it is confirmed.
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    headers.append(
      "set-cookie",
      `${confirmCodeCookie}=${opened.response.code}; Path=/; Max-Age=${String(confirmMinutes * 60)}; HttpOnly; SameSite=Strict${secure}`
    );
    return new Response(null, { status: 303, headers });
  } catch (cause) {
    if (cause instanceof APIError) return gone();
    console.error(`[web grant] could not open: ${errorTagOf(cause)}`);
    return new Response(null, { status: 503, headers: noStore });
  }
}
