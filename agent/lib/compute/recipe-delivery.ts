/**
 * What a recipe run made, sent to them after its line (workspace round, HX-F; decision HX84): a
 * file as itself, with its own link where the channel cannot carry it, and a page as its card and
 * pictures, with its links on buttons where a phone can open them (PR4), as any made page goes.
 * Each part has its own key from the run's, so a retry never sends one twice. Only to the recipe's
 * own conversation, and only what its run kept and they have not asked to forget.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { storedPageSchema } from "@core/pages/model";
import type { ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { recipeMadeRows } from "@db/services/code-recipes";
import type { RecipeMade } from "@db/services/code-recipes";
import { renewMadeFileLink } from "@db/services/files";
import { readConversationForProactive } from "@db/services/proactive";
import {
  madeFileDays,
  madeFileLink,
  sendMadeFile,
} from "@agent/lib/documents/files";
import { logFailure } from "@agent/lib/messaging/trace";
import { sendPage } from "@agent/lib/pages/send";

const dayMs = 86_400_000;

/** Sends a run's made files and page, in the order it kept them. How many went. */
export async function deliverRecipeMade(input: {
  readonly conversationId: string;
  readonly made: readonly RecipeMade[];
  /** The run's own key: each part's send key is made from it. */
  readonly key: string;
  readonly subjectHash: string;
  readonly now: number;
}): Promise<number> {
  if (input.made.length === 0) return 0;
  const row = await readConversationForProactive(db, input.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return 0;
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const { plane } = await productionComposition.source.effective();
  const stack = productionComposition.stackFor(row.market);
  const ctl: Ctl = {
    market: row.market,
    signal: AbortSignal.timeout(60_000),
    correlationHash: input.subjectHash,
  };
  const rows = await recipeMadeRows(db, {
    conversationId: input.conversationId,
    ids: input.made.map((each) => each.id),
    now: input.now,
  });
  let sent = 0;
  for (const made of rows) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In order: each goes after the one before.
      const bytes = await stack.blob.get(made.blobKey, ctl);
      if (!bytes) continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const token = await renewMadeFileLink(
        db,
        made.id,
        new Date(
          Math.min(made.expiresAt.getTime(), input.now + madeFileDays * dayMs)
        )
      );
      const link = madeFileLink(token);
      if (made.kind === "page") {
        const page = storedPageSchema.safeParse(
          JSON.parse(new TextDecoder().decode(bytes))
        );
        if (!page.success) continue;
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        const shown = await sendPage({
          stack,
          ctl,
          plane,
          page: page.data,
          row: made,
          conversationId: input.conversationId,
          conversation,
          market: row.market,
          subjectHash: input.subjectHash,
          key: `${input.key}:page:${made.id}`,
          links:
            link === undefined
              ? undefined
              : { open: link, share: `${link}#share` },
        });
        if (shown.sent) sent += 1;
        continue;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const outcome = await sendMadeFile({
        stack,
        ctl,
        conversation,
        file: { name: made.name, mediaType: made.mediaType, bytes },
        kept: { row: made, url: link ?? "" },
        caption: made.title,
        idempotencyKey: `${input.key}:file:${made.id}`,
        // A document a recipe made for them goes to their own store first, as a result's does
        // (DFO1, DFO8; R3Y2). A picture stays in the chat.
        toStore: made.kind === "document",
      });
      if (outcome.mode === "native" || outcome.mode === "degraded") sent += 1;
    } catch (cause) {
      logFailure("recipe made file", cause);
    }
  }
  return sent;
}
