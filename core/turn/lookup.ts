/**
 * A message that is itself a web search, such as "weather in delhi tomorrow?". Having a model
 * decide to search costs a whole model call, about 1.8 s, to arrive at words the person already
 * wrote. So when triage is sure, and what would leave here holds nothing about them, those
 * words go to search as they are, and the reply is written from the results with tools off. A
 * model reading results that way cannot be talked into anything by them. See decision S3.
 */
import type { SearchHit, SearchQuery } from "../ports/search";
import { weatherFacts } from "../ports/weather";
import type { Weather, WeatherQuery, WeatherUnits } from "../ports/weather";
import { scanForCards } from "../safety/card-guard";
import { asUntrustedData } from "../safety/untrusted";
import { isForwardedBody, ownWordsOfBody } from "./inbound-body";
import { zoneCoversACountry } from "./timezone/phone";
import { joinRegistered } from "../control-plane/registry/join";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";

const maxQueryChars = 120;
const maxSnippetChars = 1500;
const maxAddressChars = 2000;

/** About the person, whatever a classifier made of it: their own words, a number, an address. */
const aboutThem =
  /\b(?:i|i'm|im|i've|ive|me|my|mine|myself|we|our|ours|mera|meri|mere|mujhe|hamara|humara)\b/iu;
const reachesThem = /@|https?:|www\.|\d[\d\s().-]{5,}\d/iu;

/**
 * A question that only goes on from the last one, "and tomorrow?" or "what about Delhi?": its words
 * alone are no search, since what it is about was said before. It goes the usual way, to a model
 * that searches with the conversation in front of it (XB10): searched as it was, "and tomorrow?"
 * read a forecast for another day and the answer refused it.
 */
const goesOnFromBefore =
  /^(?:and|also|ok(?:ay)? and|what about|how about|same for|n|aur)\b/iu;
const mostFollowOnWords = 5;

/** The words to search for, if this burst is one plain question and nothing in it is theirs. */
export function plainSearchQuery(
  rows: readonly {
    readonly body: string;
    readonly attachments?: readonly unknown[];
  }[]
) {
  const [row, ...others] = rows;
  if (!row || others.length > 0 || (row.attachments?.length ?? 0) > 0) {
    return undefined;
  }
  if (isForwardedBody(row.body)) return undefined;
  const words = ownWordsOfBody(row.body).trim();
  const followsOn =
    goesOnFromBefore.test(words) &&
    words.split(/\s+/u).length <= mostFollowOnWords;
  const plain =
    words !== "" &&
    words === row.body.trim() &&
    words.length <= maxQueryChars &&
    !words.includes("\n") &&
    !words.startsWith("[") &&
    !followsOn &&
    !aboutThem.test(words) &&
    !reachesThem.test(words);
  return plain ? words : undefined;
}

/** A day said by its relation to today, which a search reads better as the date it is. */
const relativeDay = /\b(today|tonight|tomorrow)\b/iu;

/**
 * The words to search for, with the date of the day they name beside them in their own zone, so
 * the results are for that day (XB10): "weather in sydney tomorrow" as "weather in sydney tomorrow
 * (Wednesday 11 November)". As they are where nothing names a day, or nobody knows their zone.
 */
export function datedQuery(
  query: string,
  input: { readonly now: number; readonly zone?: string | undefined }
) {
  const named = relativeDay.exec(query)?.[1]?.toLowerCase();
  if (named === undefined || input.zone === undefined) return query;
  const at = named === "tomorrow" ? input.now + 24 * 60 * 60_000 : input.now;
  try {
    const date = new Intl.DateTimeFormat("en-GB", {
      timeZone: input.zone,
      weekday: "long",
      day: "numeric",
      month: "long",
    }).format(at);
    return `${query} (${date})`;
  } catch {
    // A zone this runtime does not know: the words as they are.
    return query;
  }
}

const countryCode = /^[A-Z]{2}$/u;

/**
 * The country a search is asked for (acceptance round 2, step S2; scenario 53, whose "right now"
 * came from a page in another country): their market's, where it serves one country, else none.
 * A market's, never anything of theirs, so a search carries nothing about the person (decision
 * SXS2-S2-7). ISO 3166 alpha-2, upper case.
 */
export function searchCountryOf(
  countries: readonly string[] | undefined
): string | undefined {
  const [only, ...more] = countries ?? [];
  const code = only?.trim().toUpperCase();
  return code !== undefined && more.length === 0 && countryCode.test(code)
    ? code
    : undefined;
}

/** How many results a plain question's search asks for. */
const plainSearchResults = 6;

/**
 * The search a plain question asks, built in one place so a read done ahead of it at triage asks
 * the very request the turn's own lookup then asks, and the turn takes what was read (the speed
 * design's request equality; S2).
 */
export function plainSearchRequest(
  query: string,
  input: {
    readonly now: number;
    readonly zone?: string | undefined;
    /** Their market's one country (`searchCountryOf`), where it serves one. */
    readonly country?: string | undefined;
  }
): SearchQuery {
  const request = {
    text: datedQuery(query, input),
    maxResults: plainSearchResults,
  };
  if (input.country === undefined) return request;
  return { ...request, country: input.country };
}

/**
 * The forecast a weather question asks of our source, as the lookup, the weather tool and a read
 * done ahead each ask it (S2): a place's name and, where their chat holds it, their country, to
 * tell two places of one name apart. Nothing else of the person.
 */
export function forecastRequest(
  place: string,
  country?: string | null
): WeatherQuery {
  const code = country?.trim().toUpperCase();
  return code === undefined || code === ""
    ? { place }
    : { place, country: code };
}

/**
 * An address as a model can be handed it: a real http or https one, with whatever a result
 * tried to hide in it encoded or defused. Anything else is not an address, and a result
 * with no address has nothing to offer.
 */
function listedAddress(raw: string) {
  try {
    const { href, protocol } = new URL(raw);
    if (protocol !== "http:" && protocol !== "https:") return undefined;
    const shown = asUntrustedData(href);
    return shown.length <= maxAddressChars &&
      scanForCards(shown).verdict === "clean"
      ? shown
      : undefined;
  } catch {
    return undefined;
  }
}

/** Search results as a model can be handed them, by a tool or ahead of a turn. */
export function listedResults(hits: readonly SearchHit[]) {
  return hits.flatMap((hit) => {
    const url = listedAddress(hit.url);
    if (url === undefined) return [];
    return [
      {
        url,
        // Scrubbed here as well, or what a result held would sit in the framework's rows.
        title: scanForCards(asUntrustedData(hit.title)).scrubbed,
        snippet: scanForCards(asUntrustedData(hit.snippet)).scrubbed.slice(
          0,
          maxSnippetChars
        ),
        publishedAt: hit.publishedAt,
      },
    ];
  });
}

export type ListedResult = ReturnType<typeof listedResults>[number];

/** What a vendor answered with no address, handled as what any result says is. */
export function listedAnswer(answer: string | undefined) {
  return answer === undefined
    ? undefined
    : scanForCards(asUntrustedData(answer)).scrubbed.slice(0, maxSnippetChars);
}

/**
 * The line a job's search record puts before the search vendor's own answer (CBK15), so code that
 * reads the record's listings stops there: each result is three lines of its own (KX10), and the
 * answer, which can hold any line at all, an address the query asked it to repeat among them, is
 * never one of them.
 */
export const searchAnswerMark = "The search's own answer, not a result:";

/** What was read, as words, for what a save or a fetch may later be held to. */
export function resultsAsRead(
  results: readonly ListedResult[],
  answer?: string
) {
  return [
    // A title and its words on one line each, so no line break in a result's own words starts a
    // line that reads as another result's address (decision KX10).
    ...results.map(({ url, title, snippet }) =>
      [url, title, snippet]
        .map((part) => part.replace(/\s+/gu, " ").trim())
        .join("\n")
    ),
    ...(answer === undefined ? [] : [answer]),
  ].join("\n");
}

/** A question about the weather, in the words people use for one. */
const aboutWeather =
  /\b(?:weather|temperature|temp|forecast|rain(?:ing|y)?|sunny|humid(?:ity)?|windy?|snow(?:ing)?|storm|hot|cold|degrees|mausam|baarish|barish)\b|\u092e\u094c\u0938\u092e|\u092c\u093e\u0930\u093f\u0936/iu;

export function asksAboutWeather(query: string) {
  return aboutWeather.test(query);
}

/**
 * Words that may name a place, as pre-filters only (EVA11): what they catch is never used as a place,
 * it only stands the fast path down. A phrase after "in", "at", "for" or "of" ("in Sydney", "at
 * work", "for this week"); words before "weather" or "mausam" ("Goa weather", "aaj ka mausam");
 * Hinglish that goes with a place ("mein", "me", "ka", "ke", "ki", "ja raha", "jaana"); a trip
 * ("going to", "heading to", "travelling to", "flying to", "off to", but not "it's going to"); and a
 * capital letter after the first word ("rain Mumbai today?").
 */
const placeAfter =
  /\b(?:in|at|for|of)\s+[\p{L}][\p{L}\s.'-]{1,40}?(?=\s+(?:today|tonight|tomorrow|now|right now|this\s+\w+|next\s+\w+|kal|aaj|mein|me)\b|[?.!,]|$)/iu;
const placeBefore =
  /^[\p{L}][\p{L}\s.'-]{1,40}?\s+(?:weather|temperature|forecast|mausam)\b/iu;
const placeMarker =
  /(?<![\p{L}])(?:mein|me|ka|ke|ki|jaa?\s+rah[aie]|jaa?na|(?<!(?<![\p{L}])(?:it|it's|its|it’s)\s+)going\s+to|heading\s+to|travell?ing\s+to|flying\s+to|off\s+to)(?![\p{L}])/iu;
const capitalAfterFirst = /\s\p{Lu}/u;
/**
 * The words a plain weather question about here and now is made of, in English and Hinglish
 * (EVA14). A word not among them may be a place said with no preposition, marker or capital
 * ("mumbai rain today?", "weather near bondi"), so the fast lookup, which answers by itself, stands
 * down on it: its proof that no place was named is that every word is one of these, never only that
 * no pattern caught one.
 */
const plainWeatherWords: ReadonlySet<string> = new Set(
  [
    // What is asked about.
    "weather temperature temp forecast rain raining rainy sunny humid humidity wind windy snow",
    "snowing storm stormy hot cold warm cool degrees umbrella",
    // When.
    "today tonight tomorrow now right this morning afternoon evening night later week weekend day",
    // The words around it.
    "will it its it's is be going gonna to the a an what whats what's how hows how's does do",
    "look looks like any chance should i need get outside out still yet very so too much please pls",
    // Hinglish, and as Devanagari writes it.
    "aaj kal abhi subah raat mausam kaisa kaisi hai hoga hogi rahega rahegi kya barish baarish",
    "garmi thand dhoop",
    "आज कल मौसम कैसा है होगा होगी क्या बारिश",
  ]
    .join(" ")
    .split(" ")
);

/**
 * Whether every word of a weather question is one `plainWeatherWords` knows, or a number: the fast
 * lookup's own proof, beside `weatherPlaceOf`, that it may answer for their zone's city by itself
 * (EVA14). The read done ahead needs no such proof: what it reads is taken only by the weather
 * tool's own call of the very same request, with the place the model read. Pure.
 */
export function plainWeatherQuestion(query: string) {
  return (query.match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? []).every(
    (word) =>
      /^\p{N}+$/u.test(word) ||
      plainWeatherWords.has(word.toLowerCase().replaceAll("’", "'"))
  );
}

/**
 * Whether a weather question may name a place, by any of the pre-filters above (EVA11). True is no
 * proof that it does ("weather in the morning?" stands down too); false is no proof of a place they
 * meant either, only that none of these shapes is in it. Pure.
 */
function mayNamePlace(query: string) {
  const words = query.trim();
  return (
    placeAfter.test(words) ||
    placeBefore.test(words) ||
    placeMarker.test(words) ||
    capitalAfterFirst.test(words)
  );
}

/**
 * The place the fast weather lookup, and the read done ahead of it, may answer for by themselves
 * (F16, KH6, EVA11): the city of their own time zone ("Australia/Sydney" is Sydney, "Asia/Singapore"
 * Singapore), and only where their words carry nothing that may name a place (`mayNamePlace`).
 * Nothing else: our own reading of their words is never sent as a place, since it took "aaj ka",
 * "the office" and "what's the" for places and the geocoder answered for whatever matched first
 * (BU-9's cold checks). Nothing where they may name one, where no zone is known, or where the zone
 * is a whole country's one time (`zoneCoversACountry`: Asia/Kolkata is all of India, and its city
 * answered Goa with Kolkata's forecast, EVA4), and the turn goes the usual way: the model reads the
 * message and gives the `weather` tool the place they named, or none. Pure; nothing of the person
 * goes beyond a zone's city.
 */
export function weatherPlaceOf(query: string, zone?: string) {
  if (mayNamePlace(query) || zoneCoversACountry(zone)) return undefined;
  const city = zone?.includes("/") ? zone.split("/").at(-1) : undefined;
  return city === undefined || /^(?:UTC|GMT|Etc)/u.test(zone ?? "")
    ? undefined
    : city.replaceAll("_", " ");
}

/**
 * For a turn's context: the results between the note's own markers, which the text cannot close,
 * since its tags stopped being tags above. A weather question takes the weather note: what a weather
 * answer holds (decision WV5), current, feels-like, wind and
 * gusts, the day's high and low and a source card, with the link bare on its own line; and where
 * the figures came from our weather source (F16), numbers a forecast vendor gave, written out in
 * code ahead of the web's results, the answer takes them as they are, air quality included.
 * Results no screen read (`unchecked`, SBD9) are said to be, in the safety seed that says a late
 * read's words (`system/not-screened`), just ahead of the markers.
 */
export function lookupContext(
  prompts: RegistryView,
  results: readonly ListedResult[],
  answer?: string,
  query = "",
  /** Our weather source's figures for a weather question (F16), ahead of the web's results. */
  weather?: Weather,
  inTheirUnits: {
    /** Their units, which our source's figures are written in (S2). Metric where left out. */
    readonly units?: WeatherUnits | undefined;
    /**
     * The registry's line saying which units to answer a weather question in, the one exception to
     * keeping a number exactly as given (`note/weather.units`, S2): after the weather note, since a
     * web result can give its figures in other units (scenario 53).
     */
    readonly line?: RegisteredText | undefined;
  } = {},
  /** Whether no screen read the results: the content screen off here, or its gate refused. */
  unchecked = false
) {
  const weatherAsked = asksAboutWeather(query);
  const fromSource =
    weather !== undefined && weatherAsked ? weather : undefined;
  const body = [
    ...(fromSource === undefined
      ? []
      : [asUntrustedData(weatherFacts(fromSource, inTheirUnits.units))]),
    ...results.map(({ url, title, snippet }) => `${title}\n${url}\n${snippet}`),
    ...(answer === undefined ? [] : [answer]),
  ].join("\n\n");
  // The lookup's note, then which units to answer a weather question in where there is a line for
  // them (S2), then the results between the markers: each a seed's, a line apart (PRG297).
  return joinRegistered(
    [
      prompts.text(
        !weatherAsked
          ? "note/lookup.results"
          : fromSource === undefined
            ? "note/lookup.weather"
            : "note/lookup.weather-source"
      ),
      ...(weatherAsked && inTheirUnits.line !== undefined
        ? [inTheirUnits.line]
        : []),
      ...(unchecked ? [prompts.text("system/not-screened")] : []),
      prompts.text("note/lookup.frame", { results: body }),
    ],
    "\n"
  );
}

/**
 * How long a turn can run with nothing to show before `copy.stillWorking` goes (GAP-31, decision
 * FI12). "One sec." was the first bubble on 35% of messages, where typing and then the answer
 * reads better. So it goes only when a reply really waits: on a route with tools, after 6 s, and
 * only while a slow tool is running (a search, a page, a browser, a file, never writing a reminder
 * down); work has its reaction and its own first line, so 9 s; a quick lookup, typing and then the
 * answer (decision MS9). Anything with nothing to show by `stillWorkingStallMs` is a stall, and
 * hears it then, so a vendor hang is never silence.
 */
export const stillWorkingStallMs = 12_000;

export function stillWorkingAfterMs(turn: {
  readonly route: string;
  readonly quickLookup: boolean;
}) {
  if (turn.quickLookup) return 15_000;
  if (turn.route === "work") return 9000;
  return turn.route === "tools" ? 6000 : stillWorkingStallMs;
}
