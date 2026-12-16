/**
 * What we offered to do next, as data, so a yes runs it in code (decision CC1). A shopping or a
 * flight answer ends on one offer, "Want me to open Babyhug and take number 1 to the step before
 * payment?", and the founder's "yup" to it ran on the chat route with no tools and was told "I
 * can't take it to checkout here". So the offer is kept on the message that said it: what a yes
 * does, and each pick on the card with the page it was read on. A yes, a number, or "the second
 * one" then starts the browser on that page in code, and no model has to work out what was meant.
 *
 * A bare yes is read by a short list in the languages people write here; anything else short is
 * one typed question to the decision layer with the offer in front of it, and a late, failed or
 * unsure answer runs nothing in code: the turn goes on with tools on and the offer in its note.
 * Pure.
 */
import {
  framedFromRecord,
  framedJoined,
} from "../control-plane/registry/framed";
import type { FramedWords } from "../control-plane/registry/framed";
import { seedPiece } from "../control-plane/registry/pieces";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { SlotText } from "../control-plane/registry/slot-text";
import { z } from "zod";
import { siteOf } from "../browser/domains";
import { shownLink } from "../cards/caption";
import { cardText } from "../cards/text";
import { priceText } from "./disclosure";
import type { KeptOptions } from "../orchestration/report";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { codeOnlySlots } from "../errands/model";
import type { OfferView } from "../errands/model";
import type { RegisteredText } from "../ports/registered-text";

/** At most this many picks are kept, as a card holds at most six. */
const mostPicks = 6;

const offerPickSchema = z.object({
  /** Its number on the card they were shown, from 1. */
  number: z.number().int().min(1).max(mostPicks),
  /** As the card shows it, cut to fit. */
  title: z.string().min(1).max(120),
  /** The store, airline or site, as the card names it. */
  site: z.string().min(1).max(80),
  /** The page it was read on, trackers and anything personal taken off (`shownLink`). */
  link: z.url().max(2000),
  /** As the card shows it, "₹12,999". */
  price: z.string().max(40).optional(),
  /** A flight's times and stops, as the card shows them. */
  facts: z.string().max(120).optional(),
});
export const openOfferSchema = z.object({
  /** What a yes does: take a product, or a fare, as far as the step before payment. */
  kind: z.enum(["checkout", "flight"]),
  /** The job it came from, in their words, for the line they read when it starts. */
  label: z.string().min(1).max(60),
  /** The pick a plain yes takes: the card's first, its best. */
  pick: z.number().int().min(1).max(mostPicks),
  picks: z.array(offerPickSchema).min(1).max(mostPicks),
  /** The most they said they would pay, as they wrote it, "₹70k", kept with the offer (PO2). */
  cap: z.string().min(1).max(40).optional(),
});
export type OpenOffer = z.infer<typeof openOfferSchema>;

/** A cap as an offer row's slots keep it, "₹70k" (PO2). */
const keptCapSchema = z.string().min(1).max(40);

function hostSite(link: string) {
  try {
    return siteOf(new URL(link).hostname);
  } catch {
    return undefined;
  }
}

/** What a card can be taken from to the step before payment: a fare, a product or a room. */
const offeredVerticals: ReadonlySet<KeptOptions["vertical"]> = new Set([
  "flight",
  "product",
  "stay",
]);

/**
 * The offer for a card of kept options: each pick with its number, name, seller and the page it
 * was read on. Nothing when no pick has a page to open, since a yes would have nowhere to go.
 */
export function offerFromKept(
  kept: KeptOptions,
  label: string,
  /** The cap they named in the job's own words, "₹70k", for a yes's stage line (PO2). */
  cap?: string
): OpenOffer | undefined {
  const kind = kept.vertical === "flight" ? "flight" : "checkout";
  if (!offeredVerticals.has(kept.vertical)) return undefined;
  const picks = kept.offers.slice(0, mostPicks).flatMap((offer, index) => {
    const link = offer.link === undefined ? undefined : shownLink(offer.link);
    const title = cardText(offer.title, 120);
    const site =
      cardText(offer.supplier, 80) ?? (link ? hostSite(link) : undefined);
    if (!link || !title || !site) return [];
    const times = [offer.startsAt, offer.endsAt]
      .flatMap((iso) => /T(\d{2}:\d{2})/u.exec(iso ?? "")?.[1] ?? [])
      .join("–");
    const stops =
      offer.stops === undefined
        ? undefined
        : offer.stops === 0
          ? "nonstop"
          : `${String(offer.stops)} stop${offer.stops === 1 ? "" : "s"}`;
    const facts = [times, stops].filter(Boolean).join(", ");
    return [
      {
        number: index + 1,
        title,
        site,
        link,
        // As the card shows it: real cents kept, ".00" dropped (CT1).
        price: offer.price
          ? priceText(offer.price).replace(/[.,]00(?=\D*$)/u, "")
          : undefined,
        facts: facts === "" ? undefined : facts,
      },
    ];
  });
  const first = picks[0];
  if (!first) return undefined;
  const offer: OpenOffer = {
    kind,
    label: cardText(label, 60) ?? "that",
    pick: first.number,
    picks,
  };
  if (cap !== undefined && cap !== "") offer.cap = cap.slice(0, 40);
  return offer;
}

/** The pick a number names, if the card had one by that number. */
function pickOf(offer: OpenOffer, number: number) {
  return offer.picks.find((pick) => pick.number === number);
}

/**
 * How an answer leads with a pick's number: "2. …", "2) …", "Pick 5, …", "Option 3: …", "#4 …",
 * "Number 2 …", "No. 2 …", or "I'd go with 3 …" at the head of its first sentence (XD11).
 */
const leadsWith =
  /^\s*(?:(\d)[.)]|(?:(?:my |top |best )?(?:pick|option|choice|number|no\.?)\s*#?\s*|#\s*|(?:i'?d|i would) (?:go with|pick|take)\s+(?:number\s+|#\s*)?)(\d)(?!\d))/iu;

/**
 * The number of a pick on the card that words lead with ("2. …", "#2 …", "Pick 2, …"), where the
 * card has one by that number; nothing where they lead with none. A plan's part names its pick so in
 * a claim (decision SXS2-P3b-7), as a flight job's answer does.
 */
export function leadNumberIn(
  offer: OpenOffer,
  words: string
): number | undefined {
  const lead = leadsWith.exec(words);
  const number =
    lead === null ? undefined : Number(lead[1] ?? lead[2] ?? Number.NaN);
  return number !== undefined && pickOf(offer, number) !== undefined
    ? number
    : undefined;
}

/**
 * The offer as the words before it lead: a plain yes takes the pick the answer names first, so
 * "2. ... best rated" is not followed by "take number 1" (live run of 2026-11-09), nor "Pick 5, Air
 * India: …" by number 1 (flight2, 2026-11-10). Failing a lead, the first pick the first sentence
 * names by its title. The card's first when the words name none the card has.
 */
export function ledBy(offer: OpenOffer, why: string): OpenOffer {
  const number = leadNumberIn(offer, why);
  if (number !== undefined) return { ...offer, pick: number };
  const first = why.split(/(?<=[.!?])\s+|\n/u)[0] ?? "";
  const named = offer.picks.filter((pick) => namedIn(first, pick));
  return named.length === 1 && named[0] !== undefined
    ? { ...offer, pick: named[0].number }
    : offer;
}

/** Words that say a pick cannot be had: "is out of stock", "sold out", "unavailable". */
const cannotBeHad =
  /\b(?:out of stock|sold out|unavailable|not available|no longer available|not in stock|currently unavailable)\b/iu;

/** A pick's own words, enough to find it named in a sentence: its title's first three. */
function namedIn(sentence: string, pick: OpenOffer["picks"][number]) {
  const words = pick.title
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((word) => word.length > 2)
    .slice(0, 3);
  const said = sentence.toLowerCase();
  return words.length > 0 && words.every((word) => said.includes(word));
}

/**
 * The offer with every pick the answer itself says cannot be had taken off it, by its own words in
 * a sentence that says so, and a plain yes moved to the first one left: the live cot run said a
 * StarAndDaisy cradle was out of stock and then offered to open StarAndDaisy and take it (XB7).
 * Nothing at all when no pick is left. The card's numbers stay as they were.
 */
export function availableIn(
  offer: OpenOffer,
  said: readonly string[]
): OpenOffer | undefined {
  const sentences = said
    .flatMap((text) => text.split(/(?<=[.!?])\s+|\n/u))
    .filter((sentence) => cannotBeHad.test(sentence));
  if (sentences.length === 0) return offer;
  const picks = offer.picks.filter(
    (pick) => !sentences.some((sentence) => namedIn(sentence, pick))
  );
  const first = picks[0];
  if (!first) return undefined;
  return {
    ...offer,
    picks,
    pick: picks.some(({ number }) => number === offer.pick)
      ? offer.pick
      : first.number,
  };
}

// A yes, read by code ------------------------------------------------------------------------

/**
 * A bare yes in the languages people write here, after `plainWords`: the floor, read before any
 * model. A no, "not now", a question or anything longer goes to the decision layer or nowhere. The
 * list only ever says yes, so what it misses is asked, never guessed.
 */
const bareYes: ReadonlySet<string> = new Set([
  // English
  "yes",
  "y",
  "yeah",
  "yea",
  "yah",
  "ya",
  "yep",
  "yup",
  "yupp",
  "yepp",
  "yess",
  "yeahh",
  "okk",
  "suree",
  "yes please",
  "yes pls",
  "yes plz",
  "yeah please",
  "sure",
  "sure thing",
  "sure go ahead",
  "ok",
  "okay",
  "okie",
  "okey",
  "k",
  "kk",
  "alright",
  "all right",
  "do it",
  "do that",
  "do it please",
  "please do",
  "pls do",
  "plz do",
  "go ahead",
  "go on",
  "go for it",
  "go",
  "lets do it",
  "let's do it",
  "lets go",
  "let's go",
  "sounds good",
  "sounds great",
  "absolutely",
  "definitely",
  "of course",
  "why not",
  "yes do it",
  "yes go ahead",
  "yup do it",
  "yup go ahead",
  "yeah do it",
  "yeah go ahead",
  "ok do it",
  "ok go ahead",
  "okay do it",
  "okay go ahead",
  "sure do it",
  "proceed",
  "carry on",
  "take it",
  "perfect do it",
  "great do it",
  "👍",
  "👌",
  "✅",
  // Hindi, in Latin letters and in Devanagari
  "haan",
  "haa",
  "ha",
  "han",
  "haanji",
  "haan ji",
  "ji",
  "ji haan",
  "jee",
  "theek hai",
  "thik hai",
  "thik h",
  "kar do",
  "kardo",
  "karo",
  "chalo",
  "chalega",
  "bilkul",
  "zaroor",
  "jaroor",
  "haan kar do",
  "haan karo",
  "हाँ",
  "हां",
  "हा",
  "जी",
  "जी हाँ",
  "जी हां",
  "ठीक है",
  "कर दो",
  "करो",
  "चलो",
  "बिल्कुल",
  "ज़रूर",
  "जरूर",
  "हाँ कर दो",
  // Spanish, Portuguese, French, Italian, German, Dutch
  "sí",
  "si",
  "claro",
  "dale",
  "vale",
  "adelante",
  "hazlo",
  "de acuerdo",
  "sim",
  "pode",
  "pode ser",
  "bora",
  "beleza",
  "oui",
  "ouais",
  "d'accord",
  "vas-y",
  "vas y",
  "allez-y",
  "bien sûr",
  "certo",
  "va bene",
  "fallo",
  "ja",
  "jawohl",
  "klar",
  "gerne",
  "mach das",
  "mach es",
  "jazeker",
  "doe maar",
  "prima",
  // Indonesian and Malay, Filipino
  "iya",
  "boleh",
  "oke",
  "silakan",
  "oo",
  "sige",
  "opo",
  // Arabic, Hebrew, Turkish, Russian, Ukrainian, Polish
  "نعم",
  "ايوه",
  "أيوه",
  "تمام",
  "حسنا",
  "طيب",
  "يلا",
  "اكيد",
  "أكيد",
  "כן",
  "בטח",
  "סבבה",
  "evet",
  "tamam",
  "olur",
  "да",
  "давай",
  "конечно",
  "хорошо",
  "ага",
  "так",
  "tak",
  "jasne",
  // East and South East Asia
  "はい",
  "うん",
  "お願いします",
  "いいよ",
  "네",
  "응",
  "예",
  "좋아",
  "좋아요",
  "是",
  "是的",
  "好",
  "好的",
  "行",
  "可以",
  "嗯",
  "có",
  "vâng",
  "được",
  "ใช่",
  "ได้",
  "โอเค",
  // Bengali, Tamil, Telugu, Marathi, Gujarati, Punjabi, Urdu, Kannada, Malayalam
  "হ্যাঁ",
  "ঠিক আছে",
  "ஆம்",
  "சரி",
  "అవును",
  "సరే",
  "हो",
  "होय",
  "હા",
  "ਹਾਂ",
  "جی",
  "ہاں",
  "جی ہاں",
  "ٹھیک ہے",
  "ಹೌದು",
  "ಸರಿ",
  "അതെ",
  "ശരി",
]);

/** "Yesss!!", "yup 👍" and "OK." are each a yes, said for longer or with a mark on it. */
function plainWords(text: string) {
  return text
    .toLowerCase()
    .normalize("NFC")
    .replaceAll(/[.,!?¿¡~…।]+/gu, " ")
    .replaceAll(/([a-z])\1{2,}/giu, "$1")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/** Made per call: it is global. */
const emoji = () =>
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D|\uFE0F/gu;

/** Whether this is a yes and nothing else, by the list. */
export function isBareYes(text: string) {
  const plain = plainWords(text);
  if (bareYes.has(plain)) return true;
  // An emoji beside a word of yes is still that word: "yup 👍", "👍 do it".
  const words = plain.replaceAll(emoji(), " ").replaceAll(/\s+/gu, " ").trim();
  return words !== "" && words !== plain && bareYes.has(words);
}

const ordinals: ReadonlyMap<string, number> = new Map([
  ["first", 1],
  ["1st", 1],
  ["second", 2],
  ["2nd", 2],
  ["third", 3],
  ["3rd", 3],
  ["fourth", 4],
  ["4th", 4],
  ["fifth", 5],
  ["5th", 5],
  ["sixth", 6],
  ["6th", 6],
]);

/** What can go around a number without changing which one is meant. Made per call: it is global. */
const aroundAPick = () =>
  /\b(?:yes|yeah|yep|yup|ok|okay|sure|haan|please|pls|plz|go with|go for|take|let'?s do|do|the|one|option|number|no|pick|choice|wala|vala|waala|get me|give me|get|i'?ll take|i want|i'?d like|buy|order|book)\b|#|:|-/giu;

/**
 * A pick named by its number on the card: "2", "#2", "option 2", "take 3", "yes the second one",
 * "2nd". Only a number the card has. Nothing for words that say more than which one.
 */
export function pickNamed(text: string, offer: OpenOffer): number | undefined {
  const plain = plainWords(text).replaceAll(emoji(), " ");
  const rest = plain.replaceAll(aroundAPick(), " ").replaceAll(/\s+/gu, " ");
  const trimmed = rest.trim();
  const number = /^[1-6]$/u.test(trimmed)
    ? Number(trimmed)
    : ordinals.get(trimmed);
  return number !== undefined && pickOf(offer, number) ? number : undefined;
}

/** What a reply to an offer comes to. */
export type OfferReply =
  /** Run the offer with this pick. */
  | { readonly kind: "run"; readonly pick: number }
  /** A yes with a change: the turn goes on with tools on and the offer in its note. */
  | { readonly kind: "change" }
  /** Not about the offer, or nobody could say. */
  | { readonly kind: "other" };

/** What the list alone can settle, before anyone is asked. */
export function readOfferReply(
  text: string,
  offer: OpenOffer
): OfferReply | undefined {
  const named = pickNamed(text, offer);
  if (named !== undefined) return { kind: "run", pick: named };
  if (isBareYes(text)) return { kind: "run", pick: offer.pick };
  return undefined;
}

/** Longer than this is a message of its own, and is not read as an answer to the offer at all. */
export const offerReplyMostWords = 14;

// The question, for anything the list cannot settle ---------------------------------------------

export const offerQuestionIds = {
  accepts: "takes_up_offer",
  which: "which_option",
} as const;
const offerCacheKeyBase = "offer-reply-v1";
/** The take-up question's seeds (decision PRG70), and the pick question's (PRG80). */
const offerArtifact = "question/offer.accepts";
const offerWhichArtifact = "question/offer.which";
const generalOfferArtifact = "question/offer.general-accepts";

/** The offer reading's cache key, the code's own while its seed serves. */
export function offerCacheKey(prompts: RegistryView, card: boolean) {
  return card
    ? prompts.cacheKeyOf(offerCacheKeyBase, [offerArtifact])
    : prompts.cacheKeyOf(`${offerCacheKeyBase}-general`, [
        generalOfferArtifact,
      ]);
}
const offerThresholds = {
  runFrom: 0.7,
  changeFrom: 0.6,
  whichFrom: 0.6,
} as const;

/** Built per call, as every bundle is. */
export function offerQuestions(
  prompts: RegistryView,
  offer: OpenOffer
): readonly DecideQuestion[] {
  return [
    asDecideQuestion(prompts.question(offerArtifact)),
    // Each pick's title and site are a page's words, framed by the seed (PRG82); its number is the
    // option's value, ahead of "not said".
    asDecideQuestion(
      prompts.question(
        offerWhichArtifact,
        {},
        offer.picks.map((pick) => ({
          value: String(pick.number),
          values: { title: pick.title, site: pick.site },
        }))
      )
    ),
  ];
}

/** What the question is asked over: the offer as they read it, and their reply. */
export function offerState(input: {
  readonly offerLine: string;
  readonly offer: OpenOffer;
  readonly reply: string;
}) {
  return {
    offer: [
      input.offerLine,
      ...input.offer.picks.map(
        (pick) =>
          `${String(pick.number)}. ${pick.title} · ${[pick.price, pick.facts, pick.site].filter(Boolean).join(" · ")}`
      ),
    ].join("\n"),
    latest_message: input.reply.slice(0, 600),
  };
}

function chanceOf(answer: DecideAnswer | undefined, value: string) {
  if (!answer || answer.refused === true || answer.value !== value) return 0;
  return answer.options?.[value] ?? answer.probability ?? 0;
}

/** A clear answer runs the offer; a clear change goes on with the note; anything else is other. */
export function offerReplyOf(
  answers: readonly DecideAnswer[],
  offer: OpenOffer
): OfferReply {
  const accepts = answers.find(({ id }) => id === offerQuestionIds.accepts);
  const which = answers.find(({ id }) => id === offerQuestionIds.which);
  if (chanceOf(accepts, "accepts") >= offerThresholds.runFrom) {
    return { kind: "run", pick: offer.pick };
  }
  if (chanceOf(accepts, "picks_another") >= offerThresholds.runFrom) {
    const named = z.string().safeParse(which?.value);
    const number = named.success ? Number(named.data) : Number.NaN;
    const sure =
      named.success &&
      chanceOf(which, named.data) >= offerThresholds.whichFrom &&
      pickOf(offer, number) !== undefined;
    return sure ? { kind: "run", pick: number } : { kind: "change" };
  }
  return chanceOf(accepts, "accepts_with_a_change") >=
    offerThresholds.changeFrom
    ? { kind: "change" }
    : { kind: "other" };
}

// What a yes starts --------------------------------------------------------------------------------

/** A short name for a pick, for the line they read: its title cut at a word, at most this long. */
const itemChars = 48;

function shortTitle(title: string) {
  if (title.length <= itemChars) return title;
  const cut = title.slice(0, itemChars);
  const space = cut.lastIndexOf(" ");
  return `${(space > 20 ? cut.slice(0, space) : cut).replace(/[\s,;:·-]+$/u, "")}…`;
}

/**
 * The job a yes starts, from the offer and the pick: every sentence a seed's (registry batch 7b,
 * decision PRG239), what they asked their yes in our words, and the pick's title, page, site and
 * what the card showed of it framed as the record's, as the offer's card kept them, read here.
 */
export function offerJob(offer: OpenOffer, number: number) {
  const pick = pickOf(offer, number) ?? offer.picks[0];
  if (!pick) return undefined;
  // A flight is named with its times and stops, which tell two fares of one airline apart, and
  // its browser opens the search it was read on first: "On it: opening google.com to take IndiGo
  // (15:30–16:50, nonstop) ...", never "opening IndiGo to take IndiGo" (the acceptance run's 19,
  // SXS2-P3-4). A store's pick opens on the store's own site, its name as the card says it.
  const flight = offer.kind === "flight";
  const item = shortTitle(
    flight && pick.facts !== undefined
      ? `${pick.title} (${pick.facts})`
      : pick.title
  );
  const opensOn = flight ? (hostSite(pick.link) ?? pick.site) : pick.site;
  const link = framedFromRecord(pick.link);
  const title = framedFromRecord(pick.title);
  const site = framedFromRecord(pick.site);
  const [first, ...rest] = [pick.price, pick.facts].flatMap((part) =>
    part === undefined || part === "" ? [] : [framedFromRecord(part)]
  );
  const shown =
    first === undefined ? undefined : framedJoined([first, ...rest], ", ");
  const opening =
    offer.kind === "flight"
      ? shown === undefined
        ? seedPiece("message/offer-yes.flight.open-unshown", {
            link,
            number: pick.number,
            title,
          })
        : seedPiece("message/offer-yes.flight.open", {
            link,
            number: pick.number,
            title,
            shown,
          })
      : shown === undefined
        ? seedPiece("message/offer-yes.checkout.open-unshown", {
            link,
            title,
            site,
            number: pick.number,
          })
        : seedPiece("message/offer-yes.checkout.open", {
            link,
            title,
            shown,
            site,
            number: pick.number,
          });
  return {
    pick,
    item,
    /** The site its browser opens first, as the line they read says it. */
    site: opensOn,
    // Its own name, as the line they read and its result say it.
    label: item.slice(0, 60),
    // What the judge reads as what they asked: their yes to taking this one to checkout.
    asked: [
      { seed: seedPiece("message/offer-yes.asked", { title, site }) },
    ] as const,
    told: [
      { seed: opening },
      {
        seed: seedPiece(
          offer.kind === "flight"
            ? "message/offer-yes.flight.rest"
            : "message/offer-yes.checkout.rest"
        ),
        joined: "\n",
      },
    ] as const,
    // The person said yes to opening this page, which code read off a card's kept rows.
    vouchedHosts: [new URL(pick.link).hostname],
  };
}

/**
 * The job a yes to a chain's checkout or fare starts where what its step reads from found no page
 * of its own (the cold check on batch 7b's fixes): the page the plan names, by its address and its
 * site, and the step's own name for the thing, each the model's words as the chain's rows keep them,
 * on the seeds a card's pick starts on with nothing shown, since nothing found is shown. The words
 * are a card's (`offerJob`) where its pick has no price or facts, word for word.
 */
export function plannedJob(input: {
  readonly kind: OpenOffer["kind"];
  readonly title: FramedWords<"model">;
  readonly link: FramedWords<"model">;
  readonly site: FramedWords<"model">;
}) {
  const { kind, link, title, site } = input;
  const item = shortTitle(title.words);
  return {
    item,
    label: item.slice(0, 60),
    asked: [
      { seed: seedPiece("message/offer-yes.asked", { title, site }) },
    ] as const,
    told: [
      {
        seed:
          kind === "flight"
            ? seedPiece("message/offer-yes.flight.open-unshown", {
                link,
                number: 1,
                title,
              })
            : seedPiece("message/offer-yes.checkout.open-unshown", {
                link,
                title,
                site,
                number: 1,
              }),
      },
      {
        seed: seedPiece(
          kind === "flight"
            ? "message/offer-yes.flight.rest"
            : "message/offer-yes.checkout.rest"
        ),
        joined: "\n",
      },
    ] as const,
    // The person said yes to the plan that names this page, as its grant holds it.
    vouchedHosts: [new URL(link.words).hostname],
  };
}

/**
 * What a code-made offer names as its tool when a yes is to words the reply itself writes, such as
 * a drafted note (OM-3): no tool sends anything. No tool in `config/tools.ts` has this name, and
 * `offer_next` takes only those, so no model can name it.
 */
export const writtenInReply = "write_in_reply";

/**
 * What a turn is told about an open offer it did not run in code: a yes with a change, a number with
 * more words, or a question about it (CC1). It carries each pick's page, so the model can start the
 * browser on the right one, and it says that "can't" is never the answer to our own offer.
 */
/** An offer from any source, as a row or a view reads it. */
type AnyOffer = Pick<OfferView, "action" | "label" | "line"> & {
  readonly tool?: string | null | undefined;
  readonly slots?: OfferView["slots"];
  readonly picks?: OfferView["picks"];
  readonly pick?: number | null | undefined;
};

/**
 * `tool` is the offer's tool by its name, as slot text its caller made where the store's record of
 * the offer was read, of a tool's name and nothing else (`offeredToolOf`, the registry release's
 * fix, decision PRG214), handed on whole; none where the record names no tool's name, which the
 * note then says without one.
 */
export function offerNote(
  prompts: RegistryView,
  given: OpenOffer | AnyOffer,
  reply: OfferReply["kind"],
  tool?: SlotText
): RegisteredText | undefined {
  if ("action" in given) {
    const card = cardOfferOf(given);
    return card
      ? offerNote(prompts, card, reply)
      : actionNote(prompts, given, reply, tool);
  }
  const offer = given;
  const picks = offer.picks
    .map((pick) =>
      asUntrustedData(
        `${String(pick.number)}. ${[pick.title, pick.price, pick.facts, pick.site].filter(Boolean).join(" · ")} · ${pick.link}`
      )
    )
    .join("\n");
  // A flight goes to the step before payment on the airline's or a travel site's page; anything
  // else opens the store. Either way the browser starts on that pick's page and never pays.
  if (reply === "other") {
    return prompts.text(
      offer.kind === "flight"
        ? "note/offer.card.flight"
        : "note/offer.card.checkout",
      { pick: offer.pick, picks }
    );
  }
  return prompts.text(
    offer.kind === "flight"
      ? "note/offer.card.flight-taken"
      : "note/offer.card.checkout-taken",
    { picks }
  );
}

// Offers from any source (decision ER6) ------------------------------------------------------------

/** An offer row with picks, as the card's offer CC1 reads: a yes or a number takes one. */
export function cardOfferOf(
  offer: Pick<AnyOffer, "action" | "label" | "pick" | "picks" | "slots">
): OpenOffer | undefined {
  if (offer.action !== "checkout" && offer.action !== "flight")
    return undefined;
  const parsed = openOfferSchema.safeParse({
    kind: offer.action,
    label: offer.label.slice(0, 60) || "that",
    pick: offer.pick ?? offer.picks?.[0]?.number ?? 1,
    picks: offer.picks ?? [],
    // The cap went into the row's slots with the card (PO2).
    cap: keptCapSchema.safeParse(offer.slots?.cap).data,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * The question for an offer with no picks: a restart, keep going, or a tool a model offered. Only
 * whether the reply takes it up, takes it up with a change, or does something else.
 */
export function generalOfferQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return [asDecideQuestion(prompts.question(generalOfferArtifact))];
}

export function generalOfferState(input: {
  readonly line: string;
  readonly reply: string;
}) {
  return {
    offer: input.line.slice(0, 600),
    latest_message: input.reply.slice(0, 600),
  };
}

/** The values a model is shown: every bound one but those only our code reads (SXSY2-15). */
function shownSlots(slots: AnyOffer["slots"]) {
  return Object.fromEntries(
    Object.entries(slots ?? {}).filter(([key]) => !codeOnlySlots.has(key))
  );
}

/** What a turn is told about an offer with no picks that code did not run, or could not. */
function actionNote(
  prompts: RegistryView,
  offer: AnyOffer,
  reply: OfferReply["kind"],
  tool: SlotText | undefined
): RegisteredText | undefined {
  // A link is run in code alone, and a model has no tool for it (IMO5): what a turn is told about
  // one code did not take up is the registry's note, read where the turn starts (`linkNoteFor`,
  // IMO12), and never another tool's words.
  if (offer.action === "link") return undefined;
  const said = asUntrustedData(offer.line);
  // A draft written in the reply itself, which no tool sends (OM-3): the yes is to the words.
  if (offer.action === "tool" && offer.tool === writtenInReply) {
    const values = asUntrustedData(JSON.stringify(shownSlots(offer.slots)));
    return prompts.text(
      reply === "other"
        ? "note/offer.draft"
        : reply === "change"
          ? "note/offer.draft-change"
          : "note/offer.draft-run",
      { said, values }
    );
  }
  if (offer.action === "tool") {
    const values = asUntrustedData(JSON.stringify(shownSlots(offer.slots)));
    if (tool === undefined) {
      return prompts.text(
        reply === "run"
          ? "note/offer.tool-run-unnamed"
          : reply === "change"
            ? "note/offer.tool-change-unnamed"
            : "note/offer.tool-unnamed",
        { said, values }
      );
    }
    return prompts.text(
      reply === "run"
        ? "note/offer.tool-run"
        : reply === "change"
          ? "note/offer.tool-change"
          : "note/offer.tool",
      { said, values, tool }
    );
  }
  const label = asUntrustedData(offer.label);
  return reply === "other"
    ? prompts.text("note/offer.pick-up", { label, said })
    : prompts.text("note/offer.pick-up-taken", { label });
}
