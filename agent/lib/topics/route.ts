/**
 * Which topic a send about one errand goes to, and which errand a topic is (decision BD5, the
 * founders' trial of a topic per errand). Read from 7A's errand rows, where a topic's id is kept, so
 * the door, the note and every send agree. Only where the market has the trial on and the
 * conversation has a topic at all, so everyone else pays one cheap read at most.
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import { db } from "@db";
import { hasErrandThreads, threadOfSource } from "@db/services/board";
import { readConversationForProactive } from "@db/services/proactive";
import { readTask } from "@db/services/tasks";
import { subjectHash } from "../messaging/subject";

/**
 * The job a send is about, by its key: a job's card and status lines, a worker's question, the
 * browser's screen and pictures, and the result (`task:`, `living:screen:`, `proactive:result:`).
 */
const jobKey =
  /^(?:proactive:)?(?:task|result|living:screen):(?<task>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::|$)/u;

/**
 * The automation a send is about (8B, AT5): its card, each run's message and a run's next step
 * (`living:automation:`, `proactive:automation:`), which go to its topic where it has one.
 */
const automationKey =
  /^(?:proactive:)?(?:living:)?automation:(?<automation>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::|$)/u;

/** Whether the founders' trial is on where this conversation is. */
export async function topicsOnIn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.features.errandTopics === true;
}

/** The topic a send under this key goes to, or undefined for the main thread. */
export async function topicForSend(
  conversationId: string,
  market: string,
  key: string
) {
  const automation = automationKey.exec(key)?.groups?.automation;
  if (automation !== undefined) {
    if (!(await topicsOnIn(market))) return undefined;
    if (!(await hasErrandThreads(db, conversationId))) return undefined;
    return threadOfSource(db, { conversationId, sourceId: automation });
  }
  const task = jobKey.exec(key)?.groups?.task;
  if (task === undefined || !(await topicsOnIn(market))) return undefined;
  if (!(await hasErrandThreads(db, conversationId))) return undefined;
  const row = await readTask(db, task);
  if (row && row.conversationId !== conversationId) return undefined;
  return threadOfSource(db, {
    conversationId,
    sourceId: row?.rootId ?? task,
  });
}

/**
 * A job has ended: its topic's name says so ("Done: Goa trip"), where it had one (BD5). A courtesy
 * that changes nothing else, so a failure here is only logged by whoever asked.
 */
export async function markTopicDone(input: {
  readonly conversationId: string;
  readonly rootId: string;
  readonly label: string;
}) {
  if (!(await hasErrandThreads(db, input.conversationId))) return;
  const threadId = await threadOfSource(db, {
    conversationId: input.conversationId,
    sourceId: input.rootId,
  });
  if (threadId === undefined) return;
  const row = await readConversationForProactive(db, input.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return;
  const { plane } = await productionComposition.source.effective();
  const title = plane.copy.touches.topicDone.replaceAll(
    "{{title}}",
    input.label
  );
  await productionComposition.stackFor(row.market).channel.renameThread?.(
    {
      channel: channel.data,
      conversationId: row.providerConversationId,
      deliveryHint: row.deliveryHint ?? undefined,
    },
    threadId,
    title,
    {
      market: row.market,
      signal: AbortSignal.timeout(15_000),
      correlationHash: subjectHash(channel.data, row.externalId),
    }
  );
}
