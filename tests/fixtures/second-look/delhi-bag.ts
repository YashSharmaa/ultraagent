/**
 * The Delhi bag case, made up: a one-ticket Melbourne to Chennai flight through Delhi, answered
 * with "your bag should be checked through", said with its marker since the airline's own pages did
 * not say so. A second look should come back with a correction from the
 * airline's baggage page. Everything here is made up: the pages, their addresses and their words.
 */
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";

export const delhiRequest =
  "Flying Melbourne to Chennai via Delhi on 16 Nov, one ticket. Do I recheck my bag in Delhi?";

export const delhiLabel = "your Delhi flight";

export const airlinePage = "https://airline.example/baggage/connections";
export const airportPage = "https://delhi-airport.example/transfers";
const fareSearch = "https://fares.example/mel-maa";

/** What the source job's tools wrote: a search, the airline's page read, a fare card. */
export const sourceEvidence: readonly EvidenceItem[] = [
  {
    id: "esearch1",
    kind: "search",
    source: "web_search",
    text: "one ticket bag through Delhi",
    listed: [airlinePage, airportPage],
  },
  {
    id: "epage1",
    kind: "page",
    source: "web_fetch",
    url: airlinePage,
    text: "Baggage on connecting flights.",
  },
  {
    id: "eopts1",
    kind: "options",
    source: "report_options",
    url: fareSearch,
    text: "{}",
  },
];

/** The lead's fact, said with its marker: the risky assumption they will act on. */
export const leadClaim: WorkerClaim = {
  text: "On one ticket your bag should be checked through to Chennai, though the airline's own pages didn't say so.",
  evidence: ["epage1", "esearch1"],
};

/** A fare said with its marker, resting on the fare card alone: a watch's business, not a look's. */
const fareClaim: WorkerClaim = {
  text: "The cheapest fare on 16 Nov was about A$540.",
  evidence: ["eopts1"],
};

/** The source job's judged result: its lead's pick rests on the claim said with its marker. */
export const sourceJudged = {
  kept: [{ text: "The flight connects in Delhi.", evidence: ["epage1"] }],
  hedged: [leadClaim, fareClaim],
  couldNotCheck: [],
  honest: false,
  lead: {
    pick: {
      choice: "Check the bag through to Chennai",
      facts: [],
      doubts: [leadClaim.text],
    },
  },
};

/**
 * What the look's own worker did: one search that listed both pages, then the airline's and the
 * airport's pages read, both saying the same. Only an address a search listed is ever previewed.
 */
export const lookEvidence: readonly EvidenceItem[] = [
  {
    id: "elooksearch",
    kind: "search",
    source: "web_search",
    text: "airline baggage international to domestic connection India",
    listed: [airlinePage, airportPage],
  },
  {
    id: "elook1",
    kind: "page",
    source: "web_fetch",
    url: airlinePage,
    text: "International to domestic connections in India: collect your bag at the first Indian airport, even on a single ticket.",
  },
  {
    id: "elook2",
    kind: "page",
    source: "web_fetch",
    url: airportPage,
    text: "Arriving international passengers connecting to a domestic flight collect their bags and drop them again.",
  },
];

export const lookKept: readonly WorkerClaim[] = [
  {
    text: "The airline's own baggage policy says an international-to-domestic connection in India means collecting your bag at the first Indian airport, even on one ticket, and Delhi Airport's site says the same.",
    evidence: ["elook1", "elook2"],
  },
  {
    text: "So plan on picking it up and dropping it again in Delhi unless the airline confirms otherwise in writing.",
    evidence: ["elook1"],
  },
];

/**
 * The cold check's planted shape (SLK19): two true claims of the look about the airport's own page
 * that bear on nothing they do, then the real correction third, resting on the airline's page.
 */
export const besideTheCorrection: readonly WorkerClaim[] = [
  {
    text: "Delhi Airport's Terminal 3 has free Wi-Fi for transit passengers.",
    evidence: ["elook2"],
  },
  {
    text: "Delhi Airport has lounges open around the clock.",
    evidence: ["elook2"],
  },
  ...lookKept.slice(0, 1),
];
