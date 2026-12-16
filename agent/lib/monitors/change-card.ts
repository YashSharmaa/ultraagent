/**
 * A page watch's before-and-after card, drawn and sent just before its alert's words, once those
 * are cleared to go (decision XH4; WS-28). Drawn by the market's own browser port in a browser of
 * its own that holds nobody's page (`renderCard`), from words a judge already cleaned, and sent
 * through the one path a made file takes, under its own key, so a retry never sends it twice. A
 * card that cannot be drawn leaves the alert's words to say it: they always do.
 */
import controlPlane from "@config/control-plane";
import { visualMark } from "@core/brand/mark";
import {
  changeCardHtml,
  changeCardSize,
  changeCardText,
} from "@core/monitors/change-card";
import type { MonitorCopy, MonitorState } from "@core/monitors/model";
import { channelIdSchema } from "@core/control-plane/types";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { subjectHash } from "@agent/lib/messaging/subject";
import { sendMadeFile } from "@agent/lib/documents/files";
import { logFailure } from "@agent/lib/messaging/trace";

type ChangeCard = NonNullable<NonNullable<MonitorState["pending"]>["card"]>;

export async function sendChangeCard(input: {
  readonly conversationId: string;
  readonly market: string;
  readonly key: string;
  readonly card: ChangeCard;
  readonly copy: MonitorCopy;
}) {
  try {
    const row = await readConversationForProactive(db, input.conversationId);
    const channel = channelIdSchema.safeParse(row?.channel);
    if (!row || !channel.success) return;
    const stack = productionComposition.stackFor(input.market);
    // Whose it is, as every port call for them says, so the market's gate decides it for them.
    const ctl = {
      market: input.market,
      signal: AbortSignal.timeout(30_000),
      correlationHash: subjectHash(channel.data, row.externalId),
    };
    const words = {
      site: input.card.site,
      before: input.card.before,
      after: input.card.after,
      labels: { before: input.copy.cardBefore, now: input.copy.cardNow },
    };
    const drawn = await stack.browser.renderCard(
      {
        html: changeCardHtml(words, visualMark(controlPlane, input.market)),
        width: changeCardSize.width,
        maxHeight: changeCardSize.maxHeight,
        scale: changeCardSize.scale,
        maxMs: 15_000,
      },
      ctl
    );
    await sendMadeFile({
      stack,
      ctl,
      conversation: {
        channel: channel.data,
        conversationId: row.providerConversationId,
        deliveryHint: row.deliveryHint ?? undefined,
      },
      file: {
        name: "before-and-after.png",
        mediaType: drawn.mediaType,
        bytes: drawn.bytes,
      },
      kept: undefined,
      caption: changeCardText(words),
      idempotencyKey: `${input.key}:card`,
      // A picture of what changed, read in the chat as the alert itself: not a file they asked for.
      toStore: false,
    });
  } catch (cause) {
    logFailure("monitor change card", cause);
  }
}
