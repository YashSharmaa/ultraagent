/**
 * The cookie that ties a sign-in at a vendor to the browser that pressed its link: set at the
 * press, sent back with that browser's return from the vendor, and nowhere else. First-party,
 * HttpOnly, SameSite=Lax (a vendor's redirect back is a top-level GET, which Lax sends it with) and
 * Secure over https, for as long as the sign-in may take. Its value is random, and only its hash is
 * kept beside the press, so a copy of the database finishes nothing.
 *
 * The apps' sign-ins (`agent/lib/apps/connection/connect.ts`, `app_connect`) had it first; our own
 * providers' links (`agent/channels/connect.ts`) use it since decision OIB6, so a callback finishes
 * only in the browser that pressed, and a signed-in browser loading someone else's callback finishes
 * nothing.
 */
import { publicConnectOrigin } from "@shared/environment/origin";

/** Over https a cookie says so. A development run on loopback has none. */
function secureFlag(origin: string | undefined) {
  return origin?.startsWith("https:") === true ? "; Secure" : "";
}

/** The `set-cookie` value: `maxAgeSeconds` 0 clears it. */
export function pressCookieHeader(input: {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly maxAgeSeconds: number;
}) {
  return `${input.name}=${input.value}; Path=${input.path}; Max-Age=${String(input.maxAgeSeconds)}; HttpOnly; SameSite=Lax${secureFlag(publicConnectOrigin())}`;
}

/** The named cookie this request carries, or undefined. */
export function pressCookieOf(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}
