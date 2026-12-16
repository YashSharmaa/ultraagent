/**
 * The ledger at the model's door (registry batch 7b, design 3.6, decision PRG246), as the door to
 * a session (`agent/lib/registry/eve-words.ts`) records what it hands one: the keyed digest of each
 * paragraph, never the words, with the session's conversation, so a conversation's deletion takes
 * them. The gate then counts each user text on a session's call whose digest is not here, and
 * refuses its call once its switch says so, so the door awaits this before it hands the words on:
 * a text it handed that is not yet written would count as one that came round it. Anything handed
 * here in a digest's place is refused before a row is written, and a write that fails rejects, so
 * the door's caller knows. The digest is core's own (`@core/ports/session-words`), under the
 * ledger's key (`sessionLedgerKey`, derived from `SESSION_WORDS_KEY` alone, the ledger's own secret,
 * since the convergence cold check, PRG287; the composition's gate takes it too), so the door and
 * the route model, which works it out where the model reads the words,
 * cannot drift apart: each paragraph's (`sessionParagraphDigests`, PRG257), HMAC-SHA-256 since the
 * fix round's cold check (PRG266), and only the door may write here (`ledgerOwners`, PRG261).
 */
import { db } from "@db";
import { recordSessionDigests } from "@db/services/session-words";
import { sessionParagraphDigests as paragraphDigestsUnder } from "@core/ports/session-words";
import { sessionLedgerKey } from "@shared/identity/subject-hash";

/** Each paragraph's keyed digest of these words, as the door puts them on the ledger. */
export function sessionParagraphDigests(words: string): readonly string[] {
  return paragraphDigestsUnder(sessionLedgerKey(), words);
}

/** Put each digest the door is handing a session on the ledger. */
export async function recordSessionWords(input: {
  conversationId: string | null;
  digests: readonly string[];
}): Promise<void> {
  await recordSessionDigests(db, input);
}
