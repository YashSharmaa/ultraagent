/**
 * A look-only ask stays out of a booking flow (field round 3, FRS3). "Good spots for a meeting in
 * the city centre" walked the browser into a café's ordering site and its details form, because a
 * real site's default end point was "the last step before payment" for every job. Now a job goes
 * into a booking, an order, a cart or a details form only when the person's own words ask for one,
 * or their yes to our offer covers it (RR4). Anything else ends at the page that answers.
 *
 * Fails closed: the words below only open the way into a booking flow, and never decide a safety
 * verdict. A booking phrased with none of them is refused into the flow, reports what it found,
 * and costs one yes to take further; it never books by mistake.
 */

/**
 * Their own words asking for something to be done on a site: booked, reserved, bought, ordered,
 * paid, signed up for or filled in, or taken as far as a step. A thing named alone ("hotels",
 * "flights", "tickets") is looking, not this: RC3's `asksForSiteWork` counts those, and this does
 * not.
 */
const transactWords =
  /(?<![\p{L}\p{N}])(?:book(?:ing|ed)?|reserv(?:e|ed|ing|ation)|buy|purchase|order(?! of\b)(?:ing)?|place (?:an |the |my )?order|check ?out|pay (?:the |a |my )?(?:deposit|bill|fee|booking)|sign (?:me |us )?up|register|subscribe|apply|enrol(?:l)?|fill (?:in|out)|as far as|last step|step before pay(?:ing|ment)|add (?:it |them |this |that |one )?to (?:my |the )?(?:cart|basket|bag)|get (?:me|us) (?:a table|in|a seat|seats|tickets?|a room|a slot|an appointment)|grab (?:me|us) (?:a table|seats|tickets?)|table for (?:\d+|one|two|three|four|five|six|seven|eight)|hold (?:a|the|me a) (?:table|room|seat|slot))(?![\p{L}\p{N}])/iu;
/** "In order to", "order of", "in order": the word that is no order. */
const notAnOrder = () => /\bin order\b|\border of\b/giu;
/**
 * "A good book", "book cafés", "a book club": the thing to read, which is no booking (F3Y7). "Good
 * book cafes in the city" opened the way into a café's booking form. Only the noun is set aside:
 * "book a table" and "can you book" still ask.
 */
const notABooking = () =>
  /\b(?:a|an|the|good|great|best|nice|new|old|my|your|our|their|this|that|any|some|favou?rite|quiet|e|audio|text|note|phone|face|guest|story|comic|picture|cook)[- ]?books?\b(?! (?:a|an|the|me|us|it|them|this|that|for|tickets?|seats?|rooms?|tables?|flights?|now)\b)|\bbooks?[- ]?(?:shops?|stores?|clubs?|cafes?|caf\u00e9s?|fairs?|lovers?|readings?|launch(?:es)?|signings?)\b/giu;

export function asksToTransact(request: string) {
  return transactWords.test(
    request.replaceAll(notAnOrder(), " ").replaceAll(notABooking(), " ")
  );
}

/**
 * A press that steps into a booking, an order or a details form: "Book a table", "Reserve",
 * "Add to cart" ("Add to Shopping Cart" too, CO-6), "Order now", "Check out", "Continue to details".
 * Read from the button's own name.
 */
const intoBookingPress =
  /(?<![\p{L}\p{N}])(?:reservar|r\u00e9server|reservieren|buchen|jetzt buchen|prenota(?:re)?|reserva(?:r|ci\u00f3n|\u00e7\u00e3o)?|r\u00e9servation|\u092c\u0941\u0915 \u0915\u0930\u0947\u0902|\u0906\u0930\u0915\u094d\u0937\u0923|book(?:ing)?|reserv(?:e|ation)|add to (?:shopping )?(?:cart|bag|basket)|buy(?: it)? now|buy|order (?:now|online|ahead|here|for pickup|for delivery)|place (?:an |your )?order|start (?:an |your )?order|check ?out|checkout|continue to (?:details|checkout|payment|booking|order)|proceed to (?:details|checkout|payment|booking)|request to book|get tickets|enquire|sign up|register|confirm (?:booking|details|reservation))(?![\p{L}\p{N}])/iu;

export function pressStepsIntoBooking(name: string) {
  return intoBookingPress.test(name);
}

/**
 * An address whose path is a booking, an order, a cart, a checkout or a details step, at the start
 * of a part of its path or after a hyphen in one ("/en/table-booking", F3Y7).
 */
const intoBookingPath =
  /\/(?:book|booking|bookings|reserve|reservations?|checkout|checkouts|cart|basket|order|orders|order-online|payment|details|guest-details)(?:[/?#.-]|$)|(?<=\/[^/]*)[-_](?:booking|bookings|reserve|reservations?|checkout|cart|basket)(?:[/?#._-]|$)|\/(?:book-a-table|reservar|reservieren|buchen|prenota(?:zione)?)(?:[/?#._-]|$)/iu;

export function addressStepsIntoBooking(address: string) {
  try {
    const url = new URL(address);
    return intoBookingPath.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * A link's or a form's own destination, as a page reports it (a path and a query, untrusted):
 * a link named "7:00 PM" or "Tables" whose address is a booking step goes in as surely as one
 * named "Book a table" (F3Y7).
 */
export function destinationStepsIntoBooking(goesTo: string | undefined) {
  if (goesTo === undefined || goesTo === "") return false;
  if (/^[a-z][a-z\d+.-]*:/iu.test(goesTo))
    return addressStepsIntoBooking(goesTo);
  const pathOnly = goesTo.split(/[?#]/u)[0] ?? "";
  return intoBookingPath.test(
    pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`
  );
}

/** What the worker is told when a look-only job reaches for a booking flow. Model-facing. */
export const lookOnlyRefusal =
  "This job is to find, not book: they did not ask to book, order or fill anything in. Nothing was pressed or typed. Stop here and report what you found from the pages you read; they can ask to take one further.";
