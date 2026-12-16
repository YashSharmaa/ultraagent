/**
 * The words under a photo of a product, a hotel or a place (wave 3d, T): its name, its price and
 * where it is sold, or its rating and address, and the link. Built here from what the page's own
 * markup said, never from a model, and every piece cleaned as anything read from outside is. A
 * price is shown only when the page stated it with its currency, so a photo never carries a
 * figure we guessed.
 */
import { carriesStandIn } from "../browser/stand-ins";
import type { PageMedia } from "../ports/page-media";
import { currencyDigits, priceText } from "../turn/disclosure";
import { cardLimits } from "./limits";
import { cardText, linkCarriesPersonal } from "./text";

/** Every piece of a caption is cleaned as a card's is, and left off when it carries anything personal. */
const clean = cardText;

/** The page's price in its own currency, or nothing when it did not say which. */
export function mediaPriceText(price: PageMedia["price"]) {
  if (price?.currency === undefined) return undefined;
  const digits = currencyDigits(price.currency);
  const amountMinor = Math.round(price.amount * 10 ** digits);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return undefined;
  // Whole amounts read as people write them, and any real cents stay.
  const text = priceText({ amountMinor, currency: price.currency }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
  return price.from ? `from ${text}` : text;
}

function ratingText(media: PageMedia) {
  if (media.rating === undefined) return undefined;
  const reviews =
    media.reviews === undefined || media.reviews === 0
      ? ""
      : ` (${media.reviews.toLocaleString("en-US")})`;
  return `★ ${media.rating.toFixed(1)}${reviews}`;
}

/**
 * The longest link shown anywhere (C3): what an offer's pick, a page's source and its facts keep
 * (2,000 characters each), under a channel's button's 2,048. Never cut to fit, only left out.
 */
const shownLinkMost = 2000;

/** A key that names a tracker or a session: the page opens the same without it. */
const sessionKey = /^(?:utm_|fbclid|gclid|ref|tag|aff|session|token|sid)/iu;

/** A word in a key that names a person's own details. Any key holding one goes, whatever its value. */
const personalWords: ReadonlySet<string> = new Set([
  "email",
  "mail",
  "phone",
  "tel",
  "telephone",
  "mobile",
  "msisdn",
  "whatsapp",
  "name",
  "firstname",
  "lastname",
  "fullname",
  "surname",
  "fname",
  "lname",
  "address",
  "street",
  "zip",
  "zipcode",
  "postcode",
  "postalcode",
  "dob",
  "birthdate",
  "birthday",
  "passport",
]);

/** `customer[email]`, `firstName`, `phone_number`: split into words, any of them personal. */
function namesPersonal(key: string) {
  return key
    .replaceAll(/([a-z])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/u)
    .some((word) => personalWords.has(word));
}

/**
 * A value written as a phone number is: "+14155552671", "(415) 555-2671", "415.555.2671". A bare
 * run of digits is a shop's product or variant number and stays, as does a date.
 */
function writtenAsPhone(value: string) {
  const plain = value.trim();
  if (/^\+[\d\s().-]{7,20}$/u.test(plain)) {
    const digits = plain.replaceAll(/\D/gu, "").length;
    return digits >= 8 && digits <= 15;
  }
  return /^\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]\d{3,4}$/u.test(plain);
}

/** A path segment as written, decoded where it can be. */
function safeDecoded(part: string) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * Where the link goes, with nothing that could carry a session, a tracker or a personal value
 * (decision HP11). A link that carries a stand-in anywhere is a booking's session and is dropped
 * whole; a key naming someone's details, or a value written as a phone number, is taken out; and
 * what is left is dropped if it still holds an email address, in its path or anywhere else.
 */
export function shownLink(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    // A page that carries a stand-in is a session nobody else should open.
    if (carriesStandIn(parsed.href)) return undefined;
    parsed.hash = "";
    parsed.username = "";
    parsed.password = "";
    // A path that names a phone number with its country code is someone's line, and is not shown
    // at all (QZ8).
    if (
      parsed.pathname.split("/").some((part) => {
        // Only the international form: a table's "12411-0001" is a path's own id.
        const decoded = safeDecoded(part).trim();
        return decoded.startsWith("+") && writtenAsPhone(decoded);
      })
    ) {
      return undefined;
    }
    const entries = Array.from(parsed.searchParams.entries());
    for (const [key, value] of entries) {
      if (sessionKey.test(key) || namesPersonal(key) || writtenAsPhone(value)) {
        parsed.searchParams.delete(key);
      }
    }
    const text = parsed.href;
    // Someone's address left anywhere in it, plainly or escaped, and it is not shown at all.
    if (linkCarriesPersonal(text)) return undefined;
    // Never cut (C3): a link cut short opens another page, as the acceptance run's flight link, cut
    // to its path, opened an empty search. One longer than a kept link or a button holds is not
    // shown at all. A milestone's link and a flight pick's go as buttons, whatever their length
    // (SXS2-P3-3, SXR2I-2).
    return text.length <= shownLinkMost ? text : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where a source an answer rests on is shown, in every form that lists one: the made page, the
 * document and its PDF, and the chat's sources line (decisions PCM7, PCM19). Its own address as
 * `shownLink` shows it; where that shows none (a session, a stand-in or someone's details in it),
 * its site's front page stands for it, so every site the answer rests on is listed and no form
 * carries an address another hides (HP11). Undefined for an address no form may show at all.
 */
export function sourceAddressOf(
  url: string
): { readonly url: string; readonly front: boolean } | undefined {
  const shown = shownLink(url);
  if (shown !== undefined) return { url: shown, front: false };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return undefined;
    }
    const front = shownLink(`${parsed.protocol}//${parsed.host}/`);
    return front === undefined ? undefined : { url: front, front: true };
  } catch {
    return undefined;
  }
}

export interface PhotoFacts {
  readonly name?: string | undefined;
  readonly price?: string | undefined;
  readonly store?: string | undefined;
  readonly rating?: string | undefined;
  readonly address?: string | undefined;
  readonly stock?: string | undefined;
  readonly link?: string | undefined;
}

/** What the caption says, field by field, for the model to know what they already see. */
/** A shop's title often runs on after a bar with words for search engines, never for people. */
function plainName(name: string | undefined) {
  const head = name?.split(/\s+[|｜]\s+/u)[0];
  return head !== undefined && head.length >= 6 ? head : name;
}

export function photoFacts(media: PageMedia): PhotoFacts {
  return {
    name: clean(plainName(media.name), 140),
    price: media.kind === "product" ? mediaPriceText(media.price) : undefined,
    store: clean(media.store, 60),
    rating: ratingText(media),
    address: media.kind === "product" ? undefined : clean(media.address, 140),
    stock: media.inStock === false ? "out of stock" : undefined,
    link: shownLink(media.url),
  };
}

/**
 * Name on the first line; then price and store, or rating and address; then the link. A hotel's
 * price depends on dates, so its page's figure is left out and a search says it. A link that would
 * not fit goes whole or not at all, never cut (C3's cold check): it rides beside the photo as its
 * button (CD5), and a worker's photo keeps these words as its title, which goes under it with the
 * result less only a whole link's line (`captionOf` in `agent/lib/documents/results.ts`).
 */
export function photoCaption(facts: PhotoFacts): string {
  const second = [facts.price, facts.store, facts.stock].filter(
    (part): part is string => part !== undefined
  );
  const third = [facts.rating, facts.address].filter(
    (part): part is string => part !== undefined
  );
  const words = (link: string | undefined) =>
    [
      facts.name,
      second.length > 0 ? second.join(" · ") : undefined,
      third.length > 0 ? third.join(" · ") : undefined,
      link,
    ]
      .filter((line): line is string => line !== undefined && line !== "")
      .join("\n");
  const whole = words(facts.link);
  const caption =
    whole.length <= cardLimits.maxCaptionChars ? whole : words(undefined);
  return caption.length <= cardLimits.maxCaptionChars
    ? caption
    : caption.slice(0, cardLimits.maxCaptionChars);
}

/** Whether a page says enough about one thing to be worth a photo. */
export function worthAPhoto(media: PageMedia | undefined): media is PageMedia {
  return (
    media !== undefined &&
    media.kind !== "page" &&
    media.images.length > 0 &&
    media.name !== undefined
  );
}

/**
 * The pictures a page that is about no one product, hotel or place declares as its own (decision
 * PPR2): an article's, a post's or a profile's, in the order a link preview takes them (its
 * `og:image` and the like first). Only what its own tags declare, never the largest `<img>` in its
 * body, which can be an advert's or another story's (CBK28), and none from a page that lists many
 * things, whose declared picture is the listing's. Empty where it declares none or names nothing.
 */
export function ownPicturesOf(media: PageMedia | undefined): readonly string[] {
  if (media?.kind !== "page") return [];
  if (media.about === "many" || media.name === undefined) return [];
  return media.previewImages ?? [];
}
