import { applicationOrigin } from "@shared/environment/origin";

/** What the few forms anyone can post to have in common: each takes a small form, from our page. */
const largestFormBytes = 4096;

/**
 * A form of ours, or nothing: the wrong type, too long, or no form at all. A form that carries a
 * whole document (a founder's proposed wording, PRG118) says how much it may hold.
 */
export async function readFormPost(
  request: Request,
  largest = largestFormBytes
) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return undefined;
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A body arrives one piece after another. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > largest) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/**
 * A browser says where a form came from, so another site cannot post one here for someone. A
 * caller that is not a browser says nothing, and could say anything it liked. A form that changes
 * something on the operator console must say it came from our own origin (PRG121): every browser
 * sends `Origin` with a post, so one that does not is not a browser's.
 */
export function cameFromOurOwnPage(request: Request, originRequired = false) {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site") return false;
  if (originRequired && site === "same-site") return false;
  const origin = request.headers.get("origin");
  if (origin === null) return !originRequired;
  try {
    return origin === applicationOrigin();
  } catch {
    return false;
  }
}

/** A way to the next page. Relative, so nothing about it can come from a request's headers. */
export function seeOther(location: string) {
  return new Response(null, { status: 303, headers: { location } });
}
