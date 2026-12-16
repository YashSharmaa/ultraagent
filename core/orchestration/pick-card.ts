/**
 * The card under a pick is the pick's (decision PCM1). A hotel ask once named two hotels by link
 * and asked which to book: the words picked one hotel while the one photo the job had kept, the
 * card above them, was the other hotel's, with its title, its site and its "Open on
 * kaihotels.example" button. A job's own photo rode under its words as the first one kept, whatever
 * option the words picked (`shownPicture`, CBK3).
 *
 * Now, where the answer names a pick among options, a photo goes with it only where our code ties it
 * to that pick twice over: its page is a page, or on the site of a page, that the facts under the
 * pick cite, and its own words (the name the page's markup gives) name the pick. The address ties
 * the picture and its link to the facts the pick rests on, the name ties it to the words, and every
 * other option's photo is held, kept in its file and never sent. Where no photo ties, or two pages
 * on one site tie only by the site, none goes: a reply with no card, never one with the wrong one. Read by code from the report,
 * its evidence and the kept photos' own records, never from a model's words about the photo. Pure.
 */
import { hostOfAddress, siteOf } from "../browser/domains";
import type { SettledLead } from "./pick";
import type { EvidenceItem, WorkerClaim, WorkerReport } from "./report";

/** Letters and digits, case and width folded: what a name is made of, its marks aside. */
function wordsIn(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/**
 * Whether these words name the option: every word of its name, as the words of a card or a photo's
 * record give it, so "Kai Lumiera Resort & Spa, Goa" never names "Goa Tidewell Resort & Spa", whose
 * "tidewell" it lacks, however many words they share. A name with no word in it names nothing.
 */
export function namesOption(choice: string, words: string) {
  const asked = wordsIn(choice);
  if (asked.length === 0) return false;
  const given = new Set(wordsIn(words));
  return asked.every((word) => given.has(word));
}

/** A page's host and path, folded, whatever its tracking, its fragment or its last slash. */
function pageKeyOf(url: string) {
  try {
    const parsed = new URL(url);
    return `${parsed.host.replace(/^www\./u, "")}${parsed.pathname.replace(/\/$/u, "")}`.toLowerCase();
  } catch {
    return undefined;
  }
}

function siteKeyOf(url: string) {
  const host = hostOfAddress(url);
  return host === undefined ? undefined : siteOf(host);
}

/**
 * The option the job's answer picks, as code settled it: the pick, or a ranking's first option
 * (OWN4). Undefined where the answer names none: no pick, one that did not settle, or a ranking led
 * by a row of their records.
 */
export function pickedChoiceOf(lead: SettledLead | undefined) {
  if (lead === undefined) return undefined;
  const { pick } = lead;
  if (pick !== undefined && pick !== "unsettled") return pick.choice;
  return lead.ranking?.items[0]?.option;
}

/**
 * The claims a worker's report rests its pick on, by place: the pick's own, or, where its answer is
 * a ranking, the claims under the item that names the settled option (any item whose name names it,
 * first first). None where the report gave neither.
 */
function pickPlacesOf(report: WorkerReport, choice: string) {
  if (report.pick !== undefined && namesOption(choice, report.pick.choice)) {
    return report.pick.rests_on;
  }
  const item = report.ranking?.items.find(
    (one) => one.option !== undefined && namesOption(choice, one.option)
  );
  return item?.rests_on ?? [];
}

/**
 * The addresses the facts under a worker's pick were read at (PCM1): each claim it rests on, each
 * evidence item that claim cites, each item's own address. Only what the record holds: a claim's
 * words and a model's links are never read for one.
 */
export function pickPagesOf(
  report: WorkerReport,
  evidence: readonly EvidenceItem[],
  choice: string
): readonly string[] {
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const pages = pickPlacesOf(report, choice).flatMap((place) => {
    const claim = report.claims[place];
    if (claim === undefined) return [];
    return claim.evidence.flatMap((id) => {
      const url = byId.get(id)?.url;
      return url === undefined ? [] : [url];
    });
  });
  return [...new Set(pages)];
}

/**
 * Every option a worker's report names, as its own fields hold them: its pick, its comparison's
 * rows (the option's name is a row's first cell), its ranking's options and the one it set aside.
 * Read from the report's fields, never its claims' words.
 */
export function optionsNamedBy(report: WorkerReport): readonly string[] {
  return [
    ...(report.pick === undefined ? [] : [report.pick.choice]),
    ...optionsListedBy(report),
  ];
}

/** The options a report puts side by side: its comparison's rows, its ranking's and its skip. */
function optionsListedBy(report: WorkerReport): readonly string[] {
  const ranking = report.ranking;
  return [
    ...(report.compared?.rows.flatMap(({ cells }) => cells.slice(0, 1)) ?? []),
    ...(ranking?.items.flatMap(({ option }) =>
      option === undefined ? [] : [option]
    ) ?? []),
    ...(ranking?.skip === undefined ? [] : [ranking.skip.option]),
  ];
}

/**
 * The listed options a report rests its pick on alone (PCM21): a compared row whose own claim its
 * pick rests on, or a ranked option one of whose claims it does, where no other listed option of
 * that report stands on that claim. A claim comparing two options is neither's. None where the
 * report's own pick is not this one.
 */
function restedOnAlone(report: WorkerReport, choice: string) {
  const pick = report.pick;
  if (pick === undefined || !namesOption(choice, pick.choice)) return [];
  const rests = new Set(pick.rests_on);
  const stands = [
    ...(report.compared?.rows.flatMap(({ cells, claim }) =>
      cells[0] === undefined ? [] : [{ option: cells[0], claims: [claim] }]
    ) ?? []),
    ...(report.ranking?.items.flatMap(({ option, rests_on }) =>
      option === undefined ? [] : [{ option, claims: rests_on }]
    ) ?? []),
  ];
  return stands.flatMap(({ option, claims }) =>
    claims.some(
      (claim) =>
        rests.has(claim) &&
        !stands.some(
          (other) =>
            !sameName(other.option, option) && other.claims.includes(claim)
        )
    )
      ? [option]
      : []
  );
}

/** The same name, every word of each in the other: "Cabin Pro" and "cabin pro", never "Cabin Pro Max". */
function sameName(one: string, other: string) {
  return namesOption(one, other) && namesOption(other, one);
}

/**
 * The options that are not the pick (PCM1, PCM12, PCM21): every option the reports name but the
 * pick's own. Which listed option is the pick is decided first: one written as the pick's choice
 * is, and where none is, the one option the pick's words name, when exactly one does and its report
 * rests the pick on it alone (`restedOnAlone`), is the pick written in full ("Goa Tidewell" picks
 * the row "Goa Tidewell Resort & Spa" its pick rests on). By name alone that is also "Cabin Pro"
 * naming the row "Cabin Pro Max" where the Cabin Pro has no row of its own, so the record decides:
 * an option the pick does not rest on alone, or two the pick's words name ("Cabin Pro" among
 * "Cabin Pro Max" and "Cabin Pro Lite"), stay rivals. An option whose every word is in the pick's
 * own name is never a rival: it tells nothing apart from the pick.
 */
export function rivalsOf(
  choice: string,
  reports: readonly WorkerReport[]
): readonly string[] {
  const listed = reports.flatMap(optionsListedBy);
  const written = listed.filter((option) => sameName(option, choice));
  const named = [
    ...new Map(
      listed
        .filter((option) => namesOption(choice, option))
        .map((option) => [wordsIn(option).join(" "), option])
    ).values(),
  ];
  const restedOn = reports.flatMap((report) => restedOnAlone(report, choice));
  const own =
    written.length > 0
      ? written
      : named.length === 1 &&
          named.every((option) =>
            restedOn.some((rested) => sameName(rested, option))
          )
        ? named
        : [];
  const options = [
    ...listed,
    ...reports.flatMap((report) =>
      report.pick === undefined ? [] : [report.pick.choice]
    ),
  ];
  return [
    ...new Set(
      options.filter(
        (option) =>
          !own.some((mine) => sameName(mine, option)) &&
          !namesOption(option, choice)
      )
    ),
  ];
}

/** The claims a report rests one option on, by place: its pick's, its row's, its ranked item's. */
function placesOfOption(report: WorkerReport, option: string) {
  return [
    ...(report.pick?.choice === option ? report.pick.rests_on : []),
    ...(report.compared?.rows.flatMap(({ cells, claim }) =>
      cells[0] === option ? [claim] : []
    ) ?? []),
    ...(report.ranking?.items.flatMap((item) =>
      item.option === option ? item.rests_on : []
    ) ?? []),
    ...(report.ranking?.skip?.option === option
      ? report.ranking.skip.rests_on
      : []),
  ];
}

/** The addresses the evidence under these claims was read at, each once. */
function pagesUnder(
  report: WorkerReport,
  evidence: readonly EvidenceItem[],
  places: readonly number[]
) {
  const byId = new Map(evidence.map((item) => [item.id, item]));
  return places.flatMap((place) =>
    (report.claims[place]?.evidence ?? []).flatMap((id) => {
      const url = byId.get(id)?.url;
      return url === undefined ? [] : [url];
    })
  );
}

/**
 * What ties a photo or a link to the pick (PCM1, PCM13), as code read it from the job's reports and
 * their evidence: the pick, the pages the facts under it were read at, the other options, and the
 * pages the facts under any of those were read at.
 */
export interface PickTie {
  readonly choice: string;
  readonly pages: readonly string[];
  /** The other options (`rivalsOf`). */
  readonly others?: readonly string[] | undefined;
  /** The pages the facts under another option were read at. */
  readonly rivalPages?: readonly string[] | undefined;
}

/** The facts code settled under the pick, as said: the pick's, or the first ranked option's. */
function settledFactsOf(lead: SettledLead | undefined) {
  const pick = lead?.pick;
  if (pick !== undefined && pick !== "unsettled") return pick.facts;
  return lead?.ranking?.items[0]?.facts ?? [];
}

/**
 * The tie of a job's answer to its pick (PCM1): from the lead code settled and each worker's report,
 * the claims its judge kept and its evidence. The pages under the pick are those its report rests
 * the pick on and those the facts code settled under it were read at. "none" where a report put options to choose between and no pick settled, so
 * nothing can be tied to one; undefined where the answer is no choice at all. Pure: read off the
 * record, never a model's words. Evidence purged after its hour reads as none: nothing ties.
 */
export function pickTieOfJob(input: {
  readonly lead: SettledLead | undefined;
  readonly workers: readonly {
    readonly report: WorkerReport | null;
    readonly evidence: readonly EvidenceItem[];
    /** The claims its judge kept, whose words the settled facts are. */
    readonly kept?: readonly WorkerClaim[] | undefined;
  }[];
}): PickTie | "none" | undefined {
  const reports = input.workers.flatMap(({ report }) =>
    report === null ? [] : [report]
  );
  const choice = pickedChoiceOf(input.lead);
  // A report that put options to choose between, whose pick did not settle (or two parts that
  // picked their own): the answer is still a choice, and nothing can be tied to one.
  if (choice === undefined) {
    return reports.some(reportChooses) ? "none" : undefined;
  }
  const others = rivalsOf(choice, reports);
  const settled = new Set(settledFactsOf(input.lead));
  const pages = input.workers.flatMap(({ report, evidence, kept }) => {
    const byId = new Map(evidence.map((item) => [item.id, item]));
    return [
      ...(report === null ? [] : pickPagesOf(report, evidence, choice)),
      ...(kept ?? [])
        .filter((claim) => settled.has(claim.text))
        .flatMap((claim) =>
          claim.evidence.flatMap((id) => byId.get(id)?.url ?? [])
        ),
    ];
  });
  const rivalPages = input.workers.flatMap(({ report, evidence }) =>
    report === null
      ? []
      : others.flatMap((other) =>
          pagesUnder(report, evidence, placesOfOption(report, other))
        )
  );
  return {
    choice,
    pages: [...new Set(pages)],
    others,
    rivalPages: [...new Set(rivalPages)],
  };
}

/** Whether these words name the pick and none of the other options its own name does not hold. */
function namesPickAlone(tie: PickTie, words: string) {
  if (!namesOption(tie.choice, words)) return false;
  return !(tie.others ?? []).some(
    (other) => !namesOption(other, tie.choice) && namesOption(other, words)
  );
}

/**
 * Whether a page is the pick's, by the one tie a photo under the pick and a link's preview both use
 * (PCM1, PCM13): its address is a page the facts under the pick were read at, and, where it has
 * words of its own (a photo's record), they name the pick and no other option; where it has none
 * (an address to preview), it is no page the facts under another option were read at. A page a
 * claim comparing the two cites for both is neither's.
 */
export function tiedToPick(tie: PickTie, page: string, words?: string) {
  const key = pageKeyOf(page);
  if (key === undefined) return false;
  if (!tie.pages.some((one) => pageKeyOf(one) === key)) return false;
  if (words !== undefined) return namesPickAlone(tie, words);
  return !(tie.rivalPages ?? []).some((one) => pageKeyOf(one) === key);
}

/**
 * Whether a worker's report puts options to choose between, a pick or a ranked option, so its
 * answer is a choice even where none settled (PCM1): then a photo goes only with a settled pick.
 */
export function reportChooses(report: WorkerReport) {
  return (
    report.pick !== undefined ||
    (report.ranking?.items.some(({ option }) => option !== undefined) ?? false)
  );
}

/** A photo the job kept, as its record holds it: its id, the page it is of, and what it shows. */
export interface KeptPhoto {
  readonly id: string;
  /** The page it was read from, as kept beside it (its first source). */
  readonly page: string | undefined;
  /** What it shows, as its record's title keeps it: the page's own name first. */
  readonly words: string;
}

/** The ids of photos of distinct pages, the first of each page: a photo of one page twice is one. */
function onePerPage(
  tied: readonly { readonly id: string; readonly key: string }[]
) {
  const seen = new Set<string>();
  return tied.flatMap(({ id, key }) => {
    if (seen.has(key)) return [];
    seen.add(key);
    return [id];
  });
}

/** The addresses a job's words may preview, exactly as listed, and its main topic's own (CBK12). */
export interface PickPreview {
  readonly listed: readonly string[];
  readonly main: string | undefined;
}

/**
 * The preview a chooser may show where the job's answer names a pick or chooses (decision PCM13):
 * only an address tied to the pick by the tie its photo uses (`tiedToPick`), and none where no
 * pick settled; the main topic's own only where it is one of them. With nothing tied, nothing is
 * listed, so no chooser can fall back to the first link the words show: a hotel ask once
 * held the other hotel's photo under "My pick: Goa Tidewell", and a preview of that hotel's page
 * would have shown it again. An answer that chooses nothing keeps its addresses as they are. Pure.
 */
export function previewOfPick(
  tie: PickTie | "none" | undefined,
  preview: PickPreview
): PickPreview {
  if (tie === undefined) return preview;
  if (tie === "none") return { listed: [], main: undefined };
  const listed = preview.listed.filter((address) => tiedToPick(tie, address));
  return {
    listed,
    main:
      preview.main !== undefined && listed.includes(preview.main)
        ? preview.main
        : listed[0],
  };
}

/**
 * The photos that are the pick's (PCM1), none where none can be tied: each names the pick and no
 * other option, and its page is a page the facts under the pick were read at (`tiedToPick`); or,
 * where no photo's page is one, it is on the site of one, and then only where that leaves one page
 * (two pages on one site are two options as likely as one). A photo of the same page twice is one.
 */
export function pickedPhotosOf(
  input: PickTie & { readonly photos: readonly KeptPhoto[] }
): readonly string[] {
  const siteKeys = new Set(
    input.pages.flatMap((page) => siteKeyOf(page) ?? [])
  );
  const named = input.photos.flatMap((photo) => {
    if (photo.page === undefined) return [];
    if (!namesPickAlone(input, photo.words)) return [];
    const key = pageKeyOf(photo.page);
    return key === undefined
      ? []
      : [
          {
            id: photo.id,
            key,
            site: siteKeyOf(photo.page),
            byPage: tiedToPick(input, photo.page, photo.words),
          },
        ];
  });
  const byPage = named.filter((photo) => photo.byPage);
  if (byPage.length > 0) return onePerPage(byPage);
  const bySite = onePerPage(
    named.filter(
      ({ site }) => site !== undefined && site !== "" && siteKeys.has(site)
    )
  );
  return bySite.length === 1 ? bySite : [];
}
