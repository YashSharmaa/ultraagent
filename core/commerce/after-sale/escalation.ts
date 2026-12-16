/**
 * Earned escalation's lookups (er-r56, decisions ES7 to ES9; plan round 6; esc, EX2; esc-windows,
 * ESW4 to ESW8), over the data config holds (`EscalationBook`, `config/trips.ts`), beside the
 * stores' own ladders (`stores.ts`). A party is an organisation only by its own registrable domain
 * and only on an errand of that organisation's market; a ladder is its sector's and market's or
 * none (deny by default), and an organisation climbs only the steps that are for it; a watch's
 * place on it is the steps whose mail went or which they lodged; an address a step mails is read
 * by code from that organisation's own page and taken only on its own domain, never written here
 * or by a model. Pure.
 */
import type {
  EscalationBook,
  EscalationLadder,
  EscalationOrganisation,
  EscalationRung,
} from "../../control-plane/escalation";

/**
 * The organisation a registrable domain belongs to on an errand of this market (ESW4): on its own
 * domain, and only where the organisation's row is for that market, so an Australian's Booking.com
 * errand is Booking.com's Australian row and never India's. None for any other domain or market.
 */
export function organisationOfDomain(
  book: EscalationBook,
  domain: string | undefined,
  market: string
) {
  if (domain === undefined) return undefined;
  const lower = domain.toLowerCase();
  return book.organisations.find(
    (each) => each.market === market && each.domains.includes(lower)
  );
}

/**
 * The sector a registrable domain stands in, whatever the market (ESW4): whose word counts between
 * two parties (`governs`) rests on what each is, an airline or a booking site, which no market
 * changes. None where no organisation has the domain, or where rows disagree.
 */
export function sectorOfDomain(
  book: EscalationBook,
  domain: string | undefined
) {
  if (domain === undefined) return undefined;
  const lower = domain.toLowerCase();
  const sectors = new Set(
    book.organisations
      .filter((each) => each.domains.includes(lower))
      .map(({ sector }) => sector)
  );
  return sectors.size === 1 ? [...sectors][0] : undefined;
}

/** The ladder for an organisation's sector and market; none where no rows are (deny by default). */
export function ladderOf(
  book: EscalationBook,
  organisation: EscalationOrganisation
) {
  return book.ladders.find(
    (each) =>
      each.sector === organisation.sector && each.market === organisation.market
  );
}

/** Whether a step is for this organisation (ESW5): every one, only a scheme's members, or all but some. */
function isFor(rung: EscalationRung, organisation: EscalationOrganisation) {
  const { applies } = rung;
  if (applies === undefined) return true;
  return "only" in applies
    ? applies.only.includes(organisation.id)
    : !applies.except.includes(organisation.id);
}

/**
 * An organisation's own ladder (ESW5): its sector's and market's, with only the steps that are for
 * it, in order. A watch's place is read against this one, so the ACA is a step for Qantas and
 * never for an airline it does not take, and ATIA one for Webjet and never for Expedia.
 */
export function ownLadder(
  book: EscalationBook,
  organisation: EscalationOrganisation
): EscalationLadder | undefined {
  const ladder = ladderOf(book, organisation);
  return ladder === undefined
    ? undefined
    : {
        ...ladder,
        rungs: ladder.rungs.filter((rung) => isFor(rung, organisation)),
      };
}

/**
 * Who a portal step is and its address for the person's state or territory, or the step's own where
 * their state is unknown or has no page of its own (ESW8). A mail step is its own.
 */
export function rungPage(rung: EscalationRung, region: string | undefined) {
  const own =
    rung.kind === "portal" && region !== undefined
      ? rung.regions?.find((each) => each.region === region)
      : undefined;
  return {
    who: own?.who ?? rung.who,
    url: own?.url ?? (rung.kind === "portal" ? rung.url : undefined),
  };
}

/** A rung's "who", with the organisation's name in it, as their state's own page names it (ESW8). */
export function rungWho(
  rung: EscalationRung,
  organisation: EscalationOrganisation,
  region?: string
) {
  return rungPage(rung, region).who.replaceAll("{{name}}", organisation.name);
}

/**
 * The step after the ones whose mail went or which they lodged (esc, EX2; ESW6), with its place on
 * the ladder: the ladder's own steps in order, so what went must be its first steps, one for one.
 * None once the ladder is used up, and none where what went is not its own first steps in order (a
 * ladder whose rows changed under a watch): a place that cannot be proven offers nothing.
 */
export function rungAfter(
  ladder: EscalationLadder,
  sent: readonly { readonly rung: string }[]
): { readonly rung: EscalationRung; readonly index: number } | undefined {
  if (!sent.every((each, index) => ladder.rungs[index]?.id === each.rung)) {
    return undefined;
  }
  const rung = ladder.rungs[sent.length];
  return rung === undefined ? undefined : { rung, index: sent.length };
}

const emailPattern = () =>
  /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+/giu;

/**
 * The address a mail step goes to, read from the organisation's own page's text, by code: only an
 * address on one of its own domains, and the one written nearest a word of the step's ("nodal",
 * "appellate") within `reach` characters. None where the page names none: the step is then not
 * offered, and no address is ever guessed or taken from anything but that page.
 */
export function addressOnOwnPage(input: {
  readonly text: string;
  readonly organisation: EscalationOrganisation;
  readonly near: readonly string[];
  readonly reach?: number | undefined;
}) {
  const reach = input.reach ?? 300;
  const lower = input.text.toLowerCase();
  let best: { readonly address: string; readonly distance: number } | undefined;
  for (const match of lower.matchAll(emailPattern())) {
    const address = match[0];
    const domain = address.split("@")[1] ?? "";
    const own = input.organisation.domains.some(
      (each) => domain === each || domain.endsWith(`.${each}`)
    );
    if (!own) continue;
    const at = match.index;
    for (const word of input.near) {
      const target = word.toLowerCase();
      // The nearest mention of the word before or after the address.
      const before = lower.lastIndexOf(target, at);
      const after = lower.indexOf(target, at + address.length);
      const distances = [
        before === -1 ? Infinity : at - before,
        after === -1 ? Infinity : after - (at + address.length),
      ];
      const distance = Math.min(...distances);
      if (
        distance <= reach &&
        (best === undefined || distance < best.distance)
      ) {
        best = { address, distance };
      }
    }
  }
  return best?.address;
}
