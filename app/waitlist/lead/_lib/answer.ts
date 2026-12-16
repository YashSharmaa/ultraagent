import { applicationOrigin } from "@shared/environment/origin";
import { seeOther } from "@app/_lib/public-form";
import { resultPage } from "../../_lib/form";

/** This deployment's own origin, or undefined where `BETTER_AUTH_URL` is not set. */
function ownOrigin() {
  try {
    return applicationOrigin();
  } catch {
    return undefined;
  }
}

/**
 * Who may post to the public waitlist (JWL6): the app's own page, at this deployment's own origin,
 * and no other site. A browser always says where a post came from; one that says nothing, or names
 * another site, is refused.
 */
export function cameFromTheSiteOrOurs(request: Request) {
  const origin = request.headers.get("origin");
  return origin !== null && origin === ownOrigin();
}

const statusOf = {
  joined: 200,
  left: 200,
  invalid: 400,
  busy: 503,
  limited: 429,
  leaveInvalid: 400,
} as const;

/** What a script reads: `limited` is `busy` past the limit, and a leave's refusal is `invalid`. */
const jsonResultOf = {
  joined: "joined",
  left: "left",
  invalid: "invalid",
  busy: "busy",
  limited: "busy",
  leaveInvalid: "invalid",
} as const satisfies Record<keyof typeof statusOf, string>;

/**
 * The answer the contract fixes (JWL7): JSON to a page's script that asks for it, readable by this
 * deployment's own origin alone, never cached and with no credentials; otherwise a 303 to the app's
 * own /waitlist page, which says the same in words. A leave's refusal has words of its own there,
 * since that form asks no name (cold check W7).
 */
export function leadAnswer(request: Request, outcome: keyof typeof statusOf) {
  const result = jsonResultOf[outcome];
  const wantsJson = (request.headers.get("accept") ?? "")
    .toLowerCase()
    .includes("application/json");
  if (!wantsJson) {
    const page = outcome === "leaveInvalid" ? outcome : result;
    return seeOther(resultPage(`lead_${page}`));
  }
  const headers = new Headers({ vary: "Origin", "cache-control": "no-store" });
  const origin = ownOrigin();
  if (origin !== undefined) headers.set("access-control-allow-origin", origin);
  return Response.json({ result }, { status: statusOf[outcome], headers });
}
