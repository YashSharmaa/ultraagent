/**
 * A topic per long errand, the founders' trial (decision BD5, N9's third part, bet B3): a job that
 * starts in a direct chat whose bot has topics on opens a topic named for it, and from then on its
 * card, its pictures, its questions and its result go there, through the one send path's own look-up
 * (`topicForSend`). The main chat keeps the job's first line, with [Open its topic] added under it,
 * so nobody has to find the topic on their own. Where the trial is off, the channel has no topics,
 * or anything here fails, the job stays in the main chat as before.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { db } from "@db";
import { setErrandThread } from "@db/services/board";
import { outboundByKey } from "@db/services/living";
import { readConversationForProactive } from "@db/services/proactive";
import { readTask } from "@db/services/tasks";
import { subjectHash } from "../messaging/subject";
import { logFailure, traceMetric } from "../messaging/trace";
import { refreshJobCard } from "../orchestration/status";
import { topicsOnIn } from "./route";

/**
 * 7A's errand for a job is made as it starts; this gives it a moment to be there, and then keeps
 * trying for a while, so a topic is never left unlinked to its errand (wave 7 leftover 6, CH13).
 */
const errandWaits = [0, 400, 1200, 3000, 10_000] as const;

/** Open the topic, tell the errand, point the first line at it and start its card there. */
async function openTopicFor(rootId: string) {
  const root = await readTask(db, rootId);
  if (!root || root.id !== root.rootId || !(await topicsOnIn(root.market))) {
    return;
  }
  const row = await readConversationForProactive(db, root.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return;
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const ctl = {
    market: root.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: subjectHash(channel.data, row.externalId),
  };
  const port = productionComposition.stackFor(root.market).channel;
  const capabilities = await port.capabilities(conversation, ctl);
  if (capabilities.threads !== "native") return;
  const opened = await port.openThread?.(conversation, root.label, ctl);
  if (opened?.threadId === undefined) return;
  const threadId = opened.threadId;
  let kept = false;
  /* oxlint-disable eslint/no-await-in-loop -- Waiting for 7A's errand row, a few times at most. */
  for (const waitMs of errandWaits) {
    if (waitMs > 0) {
      await new Promise((resolve) => {
        setTimeout(resolve, waitMs).unref();
      });
    }
    kept = await setErrandThread(db, {
      conversationId: root.conversationId,
      sourceId: root.id,
      threadId,
      now: Date.now(),
    });
    if (kept) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  traceMetric("topic.opened", 1, {
    channel: channel.data,
    outcome: kept ? "kept" : "no_errand",
  });
  if (!kept) return;
  // The first line in the main chat says where the rest is, with a button that opens it.
  if (opened.link !== undefined && root.originTurnKey !== null) {
    const first = await outboundByKey(db, {
      conversationId: root.conversationId,
      key: `${root.originTurnKey}:reply:task-${root.id}`,
    });
    if (
      first?.providerMessageId !== null &&
      first?.providerMessageId !== undefined
    ) {
      const { plane } = await productionComposition.source.effective();
      await port
        .edit(
          { conversation, messageId: first.providerMessageId },
          first.body,
          ctl,
          {
            buttons: [
              [
                {
                  kind: "url",
                  label: plane.copy.touches.topicOpen,
                  value: opened.link,
                },
              ],
            ],
          }
        )
        .catch((cause: unknown) => {
          logFailure("topic pointer", cause);
        });
    }
  }
  // Its card goes up in the topic at once, so the topic is never empty.
  await refreshJobCard(root.id, { mayStart: true });
}

/** A job has started: its topic opens behind the turn, and nothing waits on it. */
export function openTopicSoon(rootId: string) {
  void openTopicFor(rootId).catch((cause: unknown) => {
    logFailure("topic", cause);
  });
}
