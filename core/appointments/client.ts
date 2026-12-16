/**
 * What goes to a provider about the person, and nothing more (decision APT4). Each provider says
 * which of a client's fields its own booking form requires; only those leave, and a field it does
 * not require never does, even when the person gave it. A health booking carries no free-text
 * note, ever, and its reason is one of the provider's own visit-reason ids, so no symptom or
 * diagnosis is ever written down by us or sent. Fail closed: a health reason that is not on the
 * provider's list is refused, not guessed. Pure.
 */
import type {
  AppointmentCategory,
  AppointmentClient,
  ClientField,
  ClientNeeds,
} from "../ports/booking/appointments";

export type { ClientField, ClientNeeds };

export type ClientPick =
  | { readonly kind: "ready"; readonly client: AppointmentClient }
  /** Ask the person for these, by name, and nothing else. */
  | { readonly kind: "ask"; readonly missing: readonly ClientField[] };

export function clientFor(
  needs: ClientNeeds,
  given: AppointmentClient,
  chosen: readonly ClientField[] = []
): ClientPick {
  const missing = needs.required.filter((field) => given[field] === undefined);
  if (missing.length > 0) return { kind: "ask", missing };
  const send = new Set<ClientField>([
    ...needs.required,
    ...(needs.optional ?? []).filter((field) => chosen.includes(field)),
  ]);
  const client: DraftClient = {
    givenName: given.givenName,
    familyName: given.familyName,
  };
  if (send.has("email") && given.email) client.email = given.email;
  if (send.has("phone") && given.phone) client.phone = given.phone;
  if (send.has("bornOn") && given.bornOn) client.bornOn = given.bornOn;
  if (send.has("sexAtBirth") && given.sexAtBirth)
    client.sexAtBirth = given.sexAtBirth;
  if (send.has("address") && given.address) client.address = given.address;
  if (send.has("insurance") && given.insurance)
    client.insurance = given.insurance;
  if (given.providerClientId) client.providerClientId = given.providerClientId;
  return { kind: "ready", client };
}

/** A client being picked field by field, before it is handed on read-only. */
type DraftClient = {
  -readonly [K in keyof AppointmentClient]: AppointmentClient[K];
};

export type ReasonPick =
  | {
      readonly kind: "ok";
      readonly reasonId?: string | undefined;
      readonly note?: string | undefined;
    }
  | {
      readonly kind: "refused";
      readonly why: "reason_not_listed" | "reason_required";
    };

/**
 * The reason and note that may go with a booking. Health: a listed id or nothing, and never a
 * note. Anything else: their note, bounded, and a reason only if it is listed.
 */
export function reasonFor(
  category: AppointmentCategory,
  listed: readonly string[],
  reasonId: string | undefined,
  note: string | undefined,
  reasonRequired = false
): ReasonPick {
  if (reasonId !== undefined && !listed.includes(reasonId)) {
    return { kind: "refused", why: "reason_not_listed" };
  }
  if (reasonId === undefined && reasonRequired) {
    return { kind: "refused", why: "reason_required" };
  }
  if (category === "health") return { kind: "ok", reasonId };
  const kept = note?.trim().slice(0, 200);
  return { kind: "ok", reasonId, note: kept === "" ? undefined : kept };
}

/** What of the client is kept on our record after it is booked: a name to greet them by. */
export function keptOf(client: AppointmentClient) {
  return { givenName: client.givenName };
}
