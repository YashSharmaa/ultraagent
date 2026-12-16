/**
 * A word for a card of options or a photo's caption, from a seller, a page or a worker's reading
 * of one, cleaned as anything read from outside is and cut to fit (wave 3d, T). A card is a
 * picture someone may forward, so a piece that carries anything personal is left off it whole,
 * never shown in part: a card number (scrubbed, as everywhere), a stand-in a booking typed in
 * place of their details, shown plainly or already masked, and an email address or a phone
 * number, whoever's it is. A worker reading a review page that shows the stand-ins, or a
 * passenger's details, can feed `report_options` or `send_page_photo` that page's words, and none
 * of them belong on a card (decision VD2). Pure.
 */
import {
  carriesStandIn,
  showsMaskedStandIn,
  showsStandIn,
} from "../browser/stand-ins";
import { scanForCards } from "../safety/card-guard";
import { identifiersIn } from "../safety/saved-text";
import { asUntrustedData } from "../safety/untrusted";

/** Whether a piece of text shows a stand-in, typed or masked, in any of the ways a page writes it. */
function holdsStandIn(text: string) {
  return showsStandIn(text) || carriesStandIn(text) || showsMaskedStandIn(text);
}

/**
 * Whether a piece of text carries an email address or a number long enough to be a phone's. Dates
 * and clock times are not counted, so "06:10" and "2026-11-14" stay; a figure with seven digits or
 * more goes, which costs a card a line at worst.
 */
function holdsContact(text: string) {
  const { emails, long } = identifiersIn(text);
  return emails.length > 0 || long.length > 0;
}

/** The entities a page's own words are most often written with, as the characters they are. */
const namedEntities: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["ndash", "–"],
  ["mdash", "—"],
  ["hellip", "…"],
  ["rsquo", "’"],
  ["lsquo", "‘"],
  ["rdquo", "”"],
  ["ldquo", "“"],
  ["trade", "™"],
  ["reg", "®"],
  ["copy", "©"],
  ["rupee", "₹"],
  ["inr", "₹"],
]);

/**
 * A page's HTML entities as the characters they stand for, so a title reads as the page shows it:
 * the live cot run's pick was "StarAndDaisy Automatic Baby Crib Cradle Swing &#8211; …" (XB7). Done
 * before any check, so what an entity hid is checked as itself.
 */
function decodedEntities(text: string) {
  return text.replaceAll(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/giu,
    (whole, decimal?: string, hex?: string, name?: string) => {
      const code =
        decimal === undefined
          ? hex === undefined
            ? undefined
            : Number.parseInt(hex, 16)
          : Number(decimal);
      if (code !== undefined) {
        return code > 0 && code <= 0x10_ffff ? String.fromCodePoint(code) : "";
      }
      return namedEntities.get((name ?? "").toLowerCase()) ?? whole;
    }
  );
}

/** The piece as a card shows it, or nothing when it is empty or carries anything personal. */
export function cardText(raw: string | undefined, max: number) {
  const text = raw === undefined ? undefined : decodedEntities(raw);
  if (text === undefined || holdsStandIn(text)) return undefined;
  const cleaned = scanForCards(asUntrustedData(text))
    .scrubbed.replaceAll(/\s+/gu, " ")
    .trim();
  if (cleaned === "" || holdsStandIn(cleaned) || holdsContact(cleaned)) {
    return undefined;
  }
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

/**
 * Whether a link carries a stand-in or an email address, plainly or escaped. Its long numbers are
 * a shop's product and variant numbers, so they stay.
 */
export function linkCarriesPersonal(link: string) {
  return (
    holdsStandIn(link) ||
    identifiersIn(link.replaceAll(/%40/giu, "@")).emails.length > 0
  );
}
