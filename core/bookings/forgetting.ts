/**
 * "Forget my bookings" (C2-4, decision CRT4). A booking, an appointment or an order is a record of
 * a yes that may have made a promise or cost a fee, so a forget of words leaves it (TAT3, R2X6).
 * Only the person naming the ledger itself, in their own words in this request, takes it whole:
 * "forget my bookings", "delete my appointments", "forget all my orders". A ledger named by a
 * model alone, or in an earlier message, a forward or a page they read, is never reached here.
 */

/** Which ledgers a forget takes whole. */
export interface LedgersNamed {
  /** Tables, flights, stays and tickets, on the booking ledger. */
  readonly bookings: boolean;
  /** The appointment ledger. */
  readonly appointments: boolean;
  /** Food, grocery and ride orders, which the booking ledger also holds. */
  readonly orders: boolean;
}

type Family = keyof LedgersNamed;

/** Each ledger's nouns, singular and plural. */
const families: ReadonlyMap<string, Family> = new Map([
  ["booking", "bookings"],
  ["bookings", "bookings"],
  ["reservation", "bookings"],
  ["reservations", "bookings"],
  ["appointment", "appointments"],
  ["appointments", "appointments"],
  ["order", "orders"],
  ["orders", "orders"],
]);

const nounOf = (word: string) => families.get(word);

/** A model's term that names a whole ledger: "bookings", "my bookings", "all my appointments". */
function familyOfTerm(term: string): Family | undefined {
  const words = term
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
  const rest = words.filter(
    (word) => !["my", "all", "of", "the", "history", "every"].includes(word)
  );
  if (rest.length !== 1) return undefined;
  const [noun] = rest;
  return noun === undefined ? undefined : nounOf(noun);
}

/** Every ledger noun in what they typed. */
function familiesSaid(ownWords: string) {
  const said = new Set<Family>();
  for (const word of ownWords.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const family = nounOf(word);
    if (family !== undefined) said.add(family);
  }
  return said;
}

/**
 * The ledgers both the forget's terms name whole and their own words in this request say. An
 * appointment is a booking too, so "my bookings" takes both; orders only when they say orders.
 */
export function ledgersNamed(input: {
  readonly about: readonly string[];
  /** What they typed themselves in this request (`ownWordsOfBody` of its messages). */
  readonly ownWords: string;
}): LedgersNamed {
  const asked = new Set(
    input.about.flatMap((term) => {
      const family = familyOfTerm(term);
      return family === undefined ? [] : [family];
    })
  );
  const said = familiesSaid(input.ownWords);
  const named = (family: Family) => asked.has(family) && said.has(family);
  return {
    bookings: named("bookings"),
    appointments: named("appointments") || named("bookings"),
    orders: named("orders"),
  };
}
