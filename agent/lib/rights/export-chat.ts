/**
 * A copy of their data as the file itself, in their chat, where no link of ours can open on a phone
 * (decision LK4): a development run with no tunnel, whose address is this machine. It is the same
 * file the export link's button would hand over (`buildExport`), made now and sent at once, and the
 * request closes as delivered with the same rows on the ledger as the link's own route writes. With
 * an address a phone can open, the link of before stands (`makeExportLink`).
 */
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { findConversationId } from "@db/services/messaging";
import { closeRightsRequest } from "@db/services/rights";
import { publicOrigin } from "@shared/environment/origin";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { auditLater } from "@agent/lib/messaging/trace";
import type { RightsPerson } from "./desk";
import { buildExport } from "./export";

/** Whether a link to their export would open on their phone. Without one it goes as a file. */
export function exportGoesAsFile() {
  return publicOrigin() === undefined;
}

/**
 * Makes their export and sends it, with one line, under `key`. Whether it reached them: when it
 * did, the request is closed as delivered; when it did not, it stays open on its clock.
 */
export async function sendExportInChat(input: {
  readonly person: RightsPerson;
  readonly requestId: string;
  readonly key: string;
  readonly turnKey?: string | undefined;
}) {
  const { person, requestId } = input;
  const conversationId = await findConversationId(
    db,
    person.channel,
    person.conversation.conversationId
  );
  if (conversationId === undefined) return false;
  const startedAt = Date.now();
  const file = await buildExport({
    userId: person.userId,
    workspaceId: person.workspaceId,
    subjectHash: person.subject,
    market: person.market,
  });
  const line = fillName(controlPlane, controlPlane.copy.rights.exportInChat);
  const sent = await sendOwed({
    conversationId,
    conversation: person.conversation,
    market: person.market,
    subjectHash: person.subject,
    turnKey: input.turnKey,
    key: input.key,
    body: "[answered from the record: export]",
    bubbles: [line],
    file: {
      name: "my-data.json",
      mediaType: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify(file, null, 2)),
    },
    retryFailed: true,
  });
  if (sent !== "landed") return false;
  await closeRightsRequest(db, requestId, {
    outcome: "delivered",
    at: new Date(),
  });
  auditLater({
    type: "export.delivered",
    actor: { kind: "user" },
    subject: person.subject,
    market: person.market,
    channel: person.channel,
    target: { kind: "rights_request", id: requestId },
    dedupeKey: `export:${requestId}`,
  });
  auditLater({
    type: "rights.request_closed",
    actor: { kind: "system" },
    subject: person.subject,
    market: person.market,
    channel: person.channel,
    reasonCode: "export",
    decision: "delivered",
    target: { kind: "rights_request", id: requestId },
    dedupeKey: `rights:${requestId}:closed`,
  });
  productionComposition.telemetry.metric(
    "export.duration",
    Date.now() - startedAt,
    { market: person.market }
  );
  return true;
}
