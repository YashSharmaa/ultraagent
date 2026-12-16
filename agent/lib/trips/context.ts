/**
 * What every part of the trip copilot needs about a trip and its person (decisions TR1 to TR10):
 * whether the market has the copilot on, the person's own chat as a channel names it, their zone,
 * and the trip's row read back through its schemas. Nothing here says anything.
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { tripStateOf } from "@core/trips/model";
import type { TripView } from "@core/trips/model";
import { personZone } from "@core/turn/timezone/person";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { legsOf } from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { subjectHash } from "../messaging/subject";

export type Stack = ReturnType<typeof productionComposition.stackFor>;

/** Whether a market has the trip copilot on (`features.tripCopilot`, FD1 for the founders). */
export async function tripsOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.features.tripCopilot === true;
}

/** The person a trip is for, in their own chat. */
export interface TripOwner {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
  /** Their own zone now, else the one the trip was made in. */
  readonly zone: string;
}

export async function ownerOf(
  row: Pick<TripRow, "conversationId" | "userId" | "market" | "zone">,
  now: number
): Promise<TripOwner | undefined> {
  const chat = await readConversationForProactive(db, row.conversationId);
  if (!chat) return undefined;
  const channel = channelIdSchema.safeParse(chat.channel);
  if (!channel.success) return undefined;
  return {
    conversationId: row.conversationId,
    conversation: {
      channel: channel.data,
      conversationId: chat.providerConversationId,
      deliveryHint: chat.deliveryHint ?? undefined,
    },
    userId: row.userId,
    market: row.market,
    subjectHash: subjectHash(channel.data, chat.externalId),
    zone: personZone(chat, now).zone ?? row.zone,
  };
}

/** A trip's row as the copilot reads it. */
export function viewOf(row: TripRow): TripView {
  return {
    id: row.id,
    status: row.status,
    title: row.title,
    reference: row.reference ?? undefined,
    airline: row.airline ?? undefined,
    legs: legsOf(row),
    everyMinutes: row.everyMinutes,
    fasterAgreed: row.fasterAgreed,
    state: tripStateOf(row.state),
  };
}

export function ctlOf(
  owner: Pick<TripOwner, "market" | "subjectHash">,
  ms = 20_000
): Ctl {
  return {
    market: owner.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: owner.subjectHash,
  };
}

/** The browser workspace a read on their behalf runs in: their own, never a shared one. */
export function workspaceOf(userId: string) {
  return accessScopeForUser(`better-auth:${userId}`).workspaceId;
}

/** A site's name from its address, for a line or a button: "qantas.com". */
export function siteOf(url: string) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}
