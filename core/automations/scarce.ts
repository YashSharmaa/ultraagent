/**
 * Scarce things are counted down to, never booked (G4; decision AT11). Tatkal tickets, concert and
 * match presales, visa and passport appointment slots and limited drops are sold out in seconds,
 * and buying them with software is barred or a crime in places we serve (the US BOTS Act; India's
 * Railways Act, section 143, as research reads it for counsel). IRCTC booking is also one of the
 * red lines every wave keeps. So where what an automation reads is one of these, it may watch and
 * ring, and every commit step is refused in code, whatever was asked. Pure.
 */

/** Sites whose stock is scarce by design: ticket sales, Tatkal, appointment slots. */
const scarceHosts = [
  "irctc.co.in",
  "ticketmaster.com",
  "ticketmaster.co.uk",
  "ticketmaster.com.au",
  "ticketek.com.au",
  "livenation.com",
  "axs.com",
  "seatgeek.com",
  "stubhub.com",
  "viagogo.com",
  "insider.in",
  "district.in",
  "vfsglobal.com",
  "ais.usvisa-info.com",
  "usvisa-info.com",
  "usvisascheduling.com",
  "blsinternational.com",
  "tlscontact.com",
  "passportindia.gov.in",
  "immi.homeaffairs.gov.au",
] as const;

/** Words that name a scarce thing, in the languages people write here. */
const scarceWords =
  /\b(?:tatkal|tatkaal|presale|pre-sale|ticket sale|tickets? go on sale|on sale at|sold out in|visa (?:slot|appointment)s?|passport (?:slot|appointment)s?|biometrics? (?:slot|appointment)s?|limited drop|sneaker drop|raffle)\b/iu;

function hostOf(url: string) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/** Whether a page is one whose stock is scarce by design: the site, or a subdomain of it. */
export function isScarceSite(url: string) {
  const host = hostOf(url);
  if (host === undefined) return false;
  return scarceHosts.some(
    (scarce) => host === scarce || host.endsWith(`.${scarce}`)
  );
}

/** Whether a few of their words name something scarce: "tatkal", "the presale", "a visa slot". */
export function namesScarceThing(words: string) {
  return scarceWords.test(words.normalize("NFKC"));
}
