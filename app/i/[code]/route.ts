import { portalResponse } from "../../_portal/page";

/**
 * An invite link (design 1.10, decision FI6): the sign-up page itself, kept out of every index. The
 * page reads the invite from its own address and asks our server about it read-only, since a link
 * preview fetches every link: this HTML says nothing about the invite, and nothing is held or spent
 * until the message that proves their number arrives.
 */
export function GET() {
  return portalResponse({ invite: true });
}
