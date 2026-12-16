import { cookies } from "next/headers";
import {
  founderCookie,
  readFounderAccess,
} from "@shared/identity/founder-access";
import {
  operatorCookie,
  readOperatorSession,
} from "@shared/identity/operator-access";

/**
 * This request's sitting, and the founder signed in to it for changes, if one is (the registry
 * design's D1, step 2; decision PRG117): the operator's own cookie first, then the founder's, which
 * proves itself only for the sitting it was made for. Nothing at all with no sitting.
 */
export async function readConsoleFounder(now: number) {
  const jar = await cookies();
  const sitting = readOperatorSession(jar.get(operatorCookie.name)?.value, now);
  if (sitting === undefined) return undefined;
  return {
    sitting,
    founder: readFounderAccess(
      jar.get(founderCookie.name)?.value,
      sitting.id,
      now
    ),
  };
}
