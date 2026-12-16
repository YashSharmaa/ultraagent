/**
 * A trip found in their own Gmail (decisions TR2 and WT8). Where they connected Gmail and agreed to
 * the agent's own help, the help sweep files their newest confirmations every two hours; a flight
 * ticket among them is read into a trip, kept as offered, and offered once, since they did not send
 * it: [Yes, look after it] makes it theirs (its #n, its pinned itinerary, check-in and the day), and
 * [No thanks], or its first flight leaving untaken, lets it go. The filed watch that follows the same
 * mail keeps saying a change, and leaves check-in to the trip.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { tripKey } from "@core/trips/itinerary";
import { looksLikeTicket } from "@core/trips/ticket";
import { fillTrip, legsLine, tripWords, wallWords } from "@core/trips/words";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { legsOf } from "@db/services/trips";
import { reachPerson } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { tripsOn } from "./context";
import { tripFromTicket } from "./intake";

export async function offerTripFromMail(input: {
  readonly userId: string;
  readonly market: string;
  readonly conversationId: string;
  /** The mail's words with any card details out, and its subject. */
  readonly text: string;
  readonly subject: string;
  readonly filedItemId: string;
  readonly now: number;
}) {
  if (!looksLikeTicket(`${input.subject}\n${input.text}`)) return;
  if (!(await tripsOn(input.market))) return;
  const chat = await readConversationForProactive(db, input.conversationId);
  const channel = channelIdSchema.safeParse(chat?.channel);
  if (!chat || !channel.success) return;
  const maker = {
    conversationId: input.conversationId,
    conversation: {
      channel: channel.data,
      conversationId: chat.providerConversationId,
      deliveryHint: chat.deliveryHint ?? undefined,
    },
    userId: input.userId,
    market: input.market,
    subjectHash: subjectHash(channel.data, chat.externalId),
    zone: personZone(chat, input.now).zone ?? "UTC",
  };
  const made = await tripFromTicket({
    maker,
    text: input.text,
    subject: input.subject,
    source: "mail",
    status: "offered",
    filedItemId: input.filedItemId,
    stack: productionComposition.stackFor(input.market),
    ctl: {
      market: input.market,
      signal: AbortSignal.timeout(40_000),
      correlationHash: maker.subjectHash,
    },
    now: input.now,
  });
  // A mail that moved a trip they are on is said once, with both times: the itinerary changed in
  // place, and nothing else would tell them (cold audit 229).
  if (made.outcome === "existing" && made.retimedFrom !== undefined) {
    const now = legsOf(made.trip);
    const index = now.findIndex(
      (leg, at) => made.retimedFrom?.[at]?.departs !== leg.departs
    );
    const moved = now[index];
    const was = made.retimedFrom[index];
    if (moved !== undefined && was !== undefined) {
      await reachPerson({
        kind: "report",
        conversationId: input.conversationId,
        key: `trip:${made.trip.id}:retimed:${moved.departs}`,
        text: fillTrip(tripWords.retimed, {
          title: made.trip.title,
          time: wallWords(moved.departs),
          was: wallWords(was.departs),
        }),
        askedForThisTime: false,
        whole: true,
      }).catch((cause: unknown) => {
        logFailure("trip retimed", cause);
      });
    }
    return;
  }
  if (made.outcome !== "made" || made.trip.status !== "offered") return;
  const { trip } = made;
  const line = fillTrip(tripWords.offered, {
    title: trip.title,
    legs: legsLine(legsOf(trip)),
  });
  await reachPerson({
    kind: "report",
    conversationId: input.conversationId,
    key: `trip:${trip.id}:offer`,
    text: line,
    askedForThisTime: false,
    whole: true,
    buttons: [
      [
        {
          kind: "callback",
          label: tripWords.offerYes,
          value: tripKey(trip.id, "takeOffer"),
        },
        {
          kind: "callback",
          label: tripWords.offerNo,
          value: tripKey(trip.id, "declineOffer"),
        },
      ],
    ],
    // A typed yes is read against this offer: the turn goes on to take it up with `trips-update`.
    offerDraft: {
      source: "help",
      action: "tool",
      tool: "trips-update",
      label: trip.title.slice(0, 60),
      line,
      slots: { trip: trip.id, action: "follow" },
    },
  }).catch((cause: unknown) => {
    logFailure("trip offer", cause);
  });
}
