import { portalResponse } from "../_portal/page";

/**
 * The landing is the sign-up (design SU1, decision FI1): the mobile number alone, proved by a
 * six-digit code by text where one can be sent, before any way into a chat (SMS1, superseding
 * OBW1's three fields), as server-rendered HTML with one small script of our own, so the page is under its
 * 100 kB (P5, decision TV1). It opens no session. `/trust` is linked from it, and says what this is.
 */
export function GET() {
  return portalResponse({ invite: false });
}
