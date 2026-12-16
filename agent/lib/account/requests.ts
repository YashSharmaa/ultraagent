/**
 * How the web account and its places read a request (FCO6, WD7): only our own pages may post, a
 * form is small and url-encoded, and an answer is a 303 on to a page of ours that nobody keeps.
 * `agent/channels/account.ts` and `agent/channels/places.ts` both read them from here, so the two
 * can never drift (REL18-5).
 */
import { applicationOrigin, publicWebOrigin } from "@shared/environment/origin";

/**
 * A browser says where a post came from, and only our own pages may post here. With no `Origin`,
 * only a same-origin fetch is let through.
 */
export function fromOurPage(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return site === "same-origin";
  const ours = new Set<string>();
  try {
    ours.add(applicationOrigin());
  } catch {
    // No address of our own: only the next line can say.
  }
  const web = publicWebOrigin();
  if (web !== undefined) ours.add(web);
  return ours.has(origin);
}

export const refused = () =>
  new Response(null, { status: 403, headers: { "cache-control": "no-store" } });

/** A url-encoded form of at most 2 KiB, or nothing. */
export async function formOf(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return undefined;
  const text = await request.text().catch(() => "");
  if (text.length > 2048) return undefined;
  return new URLSearchParams(text);
}

/** A 303 on to `location`, with any headers the answer carries (a cookie set or cleared). */
export function seeOther(location: string, headers = new Headers()) {
  headers.set("location", location);
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", "same-origin");
  return new Response(null, { status: 303, headers });
}
