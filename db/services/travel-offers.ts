/**
 * The offer store behind travel from chat (round 3b, W5; decision WTP1), on `travel_offers`. Each
 * row's body is sealed under the deployment's key and bound to its id, so a partner's handle in an
 * offer or a quote is never kept in the clear, and a row copied under another id does not open.
 */
import { createHmac } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { TravelOffer } from "@core/ports/travel-partner";
import type {
  TravelOfferStore,
  TripAsk,
  TripHome,
} from "@core/travel-partners/offers";
import { askUntil, offerUntil } from "@core/travel-partners/offers";
import { travelOffers } from "../schema/travel-offers";
import { openDetail, sealDetail } from "./audit/keys";
import type { AuditDatabase } from "./audit/ledger";

function bodyKey(secretEncryptionKey: string) {
  return createHmac("sha256", Buffer.from(secretEncryptionKey, "base64"))
    .update("travel-offer-body-v1")
    .digest();
}

const offerId = (conversationId: string, id: string) =>
  `offer:${conversationId}:${id}`;
const askId = (conversationId: string, callId: string) =>
  `ask:${conversationId}:${callId}`;
const tripId = (bookingId: string) => `trip:${bookingId}`;

export class DbTravelOffers<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> implements TravelOfferStore {
  readonly #db: AuditDatabase<TQuery, TSchema>;
  readonly #key: Buffer;

  constructor(
    database: AuditDatabase<TQuery, TSchema>,
    secretEncryptionKey: string
  ) {
    this.#db = database;
    this.#key = bodyKey(secretEncryptionKey);
  }

  async #put(row: {
    readonly id: string;
    readonly userId: string;
    readonly kind: "offer" | "ask" | "trip";
    readonly conversationId: string;
    readonly body: unknown;
    readonly until: number;
  }) {
    const values = {
      userId: row.userId,
      kind: row.kind,
      conversationId: row.conversationId,
      sealedBody: sealDetail(this.#key, row.id, JSON.stringify(row.body)),
      expiresAt: new Date(row.until),
    };
    await this.#db
      .insert(travelOffers)
      .values({ id: row.id, ...values })
      .onConflictDoUpdate({ target: travelOffers.id, set: values });
  }

  /** A row this store sealed under this id, read back as what was written there. */
  async #get<T>(id: string, now: number): Promise<T | undefined> {
    const [row] = await this.#db
      .select()
      .from(travelOffers)
      .where(
        and(eq(travelOffers.id, id), gt(travelOffers.expiresAt, new Date(now)))
      )
      .limit(1);
    if (row === undefined) return undefined;
    // SAFETY: our own sealed row, bound to its id: it opens only as what was written under it,
    // and each id's kind is written by one method with one type.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Our own sealed row.
    return JSON.parse(openDetail(this.#key, row.id, row.sealedBody)) as T;
  }

  async keepOffers(input: {
    readonly conversationId: string;
    readonly ownerRef: string;
    readonly offers: readonly TravelOffer[];
    readonly now: number;
  }) {
    await Promise.all(
      input.offers.map((offer) =>
        this.#put({
          id: offerId(input.conversationId, offer.id),
          userId: input.ownerRef,
          kind: "offer",
          conversationId: input.conversationId,
          body: offer,
          until: offerUntil(offer, input.now),
        })
      )
    );
  }

  async offer(conversationId: string, id: string, now: number) {
    return this.#get<TravelOffer>(offerId(conversationId, id), now);
  }

  async keepAsk(input: {
    readonly conversationId: string;
    readonly ownerRef: string;
    readonly callId: string;
    readonly ask: TripAsk;
  }) {
    await this.#put({
      id: askId(input.conversationId, input.callId),
      userId: input.ownerRef,
      kind: "ask",
      conversationId: input.conversationId,
      body: input.ask,
      until: askUntil(input.ask),
    });
  }

  async ask(conversationId: string, callId: string, now: number) {
    return this.#get<TripAsk>(askId(conversationId, callId), now);
  }

  async keepTrip(input: {
    readonly bookingId: string;
    readonly ownerRef: string;
    readonly home: TripHome;
    readonly until: number;
  }) {
    await this.#put({
      id: tripId(input.bookingId),
      userId: input.ownerRef,
      kind: "trip",
      conversationId: input.home.conversationId,
      body: input.home,
      until: input.until,
    });
  }

  async trip(bookingId: string) {
    return this.#get<TripHome>(tripId(bookingId), Date.now());
  }

  async forget(ownerRef: string) {
    await this.#db
      .delete(travelOffers)
      .where(eq(travelOffers.userId, ownerRef));
  }

  async sweep(now: number) {
    const gone = await this.#db
      .delete(travelOffers)
      .where(lte(travelOffers.expiresAt, new Date(now)))
      .returning({ id: travelOffers.id });
    return gone.length;
  }
}
