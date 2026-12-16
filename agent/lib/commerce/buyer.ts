/**
 * Who a purchase or a booking is for: the person this turn is about, in their own conversation,
 * and never a worker or a schedule acting with nobody there to ask.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { featureOnIn, ownEntry, railsOpenIn } from "@core/control-plane/decide";
import { turnAttributes } from "@agent/lib/messaging/attributes";

type SessionAuth = SessionContext["session"]["auth"];

export function buyerOf(auth: SessionAuth) {
  const turn = turnAttributes(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  if (!turn || !principal?.startsWith("better-auth:")) return undefined;
  return { turn, userId: principal.slice("better-auth:".length) };
}

/**
 * The plane as this process last read it, overrides and all, or nothing before its first read. A
 * switch is never read from the file in its place: a kill stored in the database would be skipped
 * there (control-plane-10), so before the first read every market is unknown, and unknown is off.
 */
export function planeNow() {
  return productionComposition.source.latest?.plane;
}

/** The market as it is running now, overrides and all; undefined before the plane is read. */
export function marketNow(market: string) {
  const plane = planeNow();
  return plane === undefined ? undefined : ownEntry(plane.markets, market);
}

/**
 * Whether a rail that moves money is open in a market now: its switch on, at a status
 * `pnpm ctl payment-rails on` named (BK13; finding 86).
 */
export function railsOpenHere(market: string) {
  const plane = planeNow();
  return plane !== undefined && railsOpenIn(plane, market);
}

/**
 * Whether a market has a feature on, read the same way the gate reads it: the country's switch off
 * turns it off in its sub-national keys too (finding 105).
 */
export function featureOn(market: string, feature: string) {
  const plane = planeNow();
  return plane !== undefined && featureOnIn(plane, market, feature);
}
