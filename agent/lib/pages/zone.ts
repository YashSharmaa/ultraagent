/**
 * The time zone of the conversation a page was made in, so its days read on their clock (OS-5): as
 * far as anyone knows it, or undefined, and then the page reads as UTC, as pages kept before do. A
 * read that fails is undefined too, and never stops a page.
 */
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { zoneFactsOf } from "@db/services/messaging";

export async function pageZoneOf(
  conversationId: string
): Promise<string | undefined> {
  try {
    const facts = await zoneFactsOf(db, conversationId);
    return facts ? personZone(facts, Date.now()).zone : undefined;
  } catch {
    return undefined;
  }
}
