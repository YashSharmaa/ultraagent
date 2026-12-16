/**
 * An automation's card, kept up to date from its rows (decision AT5, bet 14): sent when it is set,
 * in its own topic where the chat has them (BD5), changed in place after each run, pause, resume
 * or change, and settled once it has ended. Where a channel cannot change a message in place it goes
 * once, as a plain message, and each run's own message carries the news. Whoever holds its living
 * row's lease draws it, from the same rows, so two replicas never draw two cards.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { automationCard } from "@core/living/automation";
import { personZone } from "@core/turn/timezone/person";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { threadOfSource } from "@db/services/board";
import { errandOfSource } from "@db/services/errands";
import { readAutomation, runsOf } from "@db/services/automations";
import type { Automation } from "@db/services/automations";
import { readConversationForProactive } from "@db/services/proactive";
import { sendOwed } from "../messaging/delivery";
import { editsInPlace, showLiving } from "../messaging/living";
import type { LivingResult } from "../messaging/living";
import { logFailure } from "../messaging/trace";
import { automationCopyOf } from "./switch";

/** Where its card goes: their chat, in the automation's own topic where it has one. */
async function whereFor(
  automation: Pick<
    Automation,
    "id" | "conversationId" | "market" | "subjectHash"
  >
) {
  const row = await readConversationForProactive(db, automation.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const threadId = await threadOfSource(db, {
    conversationId: automation.conversationId,
    sourceId: automation.id,
  }).catch(() => undefined);
  const chat: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  const conversation: ConversationRef =
    threadId === undefined ? chat : { ...chat, threadId };
  const capabilities = await productionComposition
    .stackFor(automation.market)
    .channel.capabilities(conversation, {
      market: automation.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: automation.subjectHash,
    })
    .catch(() => undefined);
  return { row, conversation, capabilities };
}

/** The card's words now, from the rows. */
async function drawCard(automation: Automation, now: number) {
  const { plane } = await productionComposition.source.effective();
  const copy = automationCopyOf(plane);
  const [row, runs, errand] = await Promise.all([
    readConversationForProactive(db, automation.conversationId),
    runsOf(db, { automationIds: [automation.id] }),
    errandOfSource(db, { kind: "automation", sourceId: automation.id }).catch(
      () => undefined
    ),
  ]);
  const zone = (row && personZone(row, now).zone) ?? "UTC";
  const card = automationCard({
    id: automation.id,
    handle: errand?.handle,
    label: automation.label,
    spec: automation.spec,
    status: automation.status,
    nextRunAt: automation.nextRunAt?.getTime(),
    runs: (runs.get(automation.id) ?? []).map((run) => ({
      at: run.at.getTime(),
      line: run.line,
    })),
    zone,
    now,
    copy,
  });
  return {
    text: fillName(plane, card.text),
    content: fillName(plane, card.content),
    buttons: card.buttons,
    settled: card.settled,
  };
}

/**
 * Brings its card up to date: sends it the first time when `mayStart`, changes it in place after.
 * Never throws: a card that could not be drawn now is drawn by the next change.
 */
export async function refreshAutomationCard(
  automationId: string,
  options: { readonly mayStart?: boolean; readonly now?: number } = {}
): Promise<LivingResult> {
  try {
    const automation = await readAutomation(db, automationId);
    if (!automation) return "refused";
    const where = await whereFor(automation);
    if (!where) return "refused";
    const now = options.now ?? Date.now();
    if (where.capabilities === undefined || !editsInPlace(where.capabilities)) {
      // A chat that cannot change a message gets the card once, when it is set.
      if (options.mayStart !== true) return "unchanged";
      const card = await drawCard(automation, now);
      const outcome = await sendOwed({
        conversationId: automation.conversationId,
        conversation: where.conversation,
        market: automation.market,
        subjectHash: automation.subjectHash,
        key: `living:automation:${automation.id}`,
        body: card.text,
        bubbles: [card.text],
        buttons: card.buttons,
      });
      return outcome === "landed" ? "sent" : "refused";
    }
    return await showLiving({
      target: {
        conversationId: automation.conversationId,
        conversation: where.conversation,
        market: automation.market,
        subjectHash: automation.subjectHash,
        kind: "automation",
        subjectId: automation.id,
        // Gone again at the bottom with news, it goes quietly: the run's own message notified.
        quiet: true,
      },
      capabilities: where.capabilities,
      mayStart: options.mayStart ?? false,
      now,
      async render() {
        const fresh = (await readAutomation(db, automationId)) ?? automation;
        return drawCard(fresh, Date.now());
      },
    });
  } catch (cause) {
    logFailure("automation card", cause);
    return "waiting";
  }
}

/**
 * A change the channel's gap between edits held back, or another drawer held the card for, is tried
 * again after it, a few times: what is drawn is read from the rows each time, so the last try shows
 * the last change.
 */
const againAfterMs = 4000;
const mostTries = 4;

/** The card's change, behind whatever asked for it: nothing waits on it. */
export function refreshAutomationCardSoon(
  automationId: string,
  options: { readonly mayStart?: boolean } = {}
) {
  void (async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Each try waits out the gap the one before met. */
    for (let attempt = 1; attempt <= mostTries; attempt += 1) {
      const result = await refreshAutomationCard(automationId, options);
      if (result !== "waiting" && result !== "busy") return;
      await new Promise((resolve) => {
        setTimeout(resolve, againAfterMs).unref();
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
  })().catch((cause: unknown) => {
    logFailure("automation card", cause);
  });
}
