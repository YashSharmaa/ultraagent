/**
 * How one browser run is held to account outside the model: its budget, how each action is
 * checked, when looking at pixels is allowed, and what makes it stop and hand over. A model can
 * ask for anything. These decide what happens.
 */
import { hostOfAddress, ownSiteOf } from "./domains";
import { linksIn } from "../media/links";
import { loopStopLine, loopVerdict, newLoop } from "./loop";
import type { LoopState, LoopStop } from "./loop";
import { judge } from "./verify";
import type { PageState, Verification, VerifyInput } from "./verify";

/**
 * Refuted actions on the page's own structure before pixels are allowed. One refuted because the
 * page was in the way does not count (`countsTowardsVision` in `verify.ts`).
 */
export const refutedBeforeVision = 2;

/** What one browser run has used and seen. It lives with the worker's session. */
export interface BrowserRun {
  readonly startedAt: number;
  /** Actions done, for what is reported. The budget is in `loop`. */
  readonly steps: number;
  /** Its budget in model calls and time, and whether it is going round in circles (`loop.ts`). */
  readonly loop: LoopState;
  /** The one site this run is on, from its first page. */
  readonly site?: string | undefined;
  readonly refuted: number;
  readonly canvasSeen: boolean;
  /** Commit bindings already pressed once. A second press of the same one never goes. */
  readonly pressed: readonly string[];
  /**
   * Presses that landed or may have, as `landedKey` of the page they left and the ref: the site
   * took a write, or had not finished answering. The same ref on that same page is never pressed
   * again, commit or not (wave 3c L, decision AV2).
   */
  readonly landed: readonly string[];
}

export function newRun(now: number): BrowserRun {
  return {
    startedAt: now,
    steps: 0,
    loop: newLoop(),
    refuted: 0,
    canvasSeen: false,
    pressed: [],
    landed: [],
  };
}

/** A press as `landed` holds it: the page it left, by fingerprint, and the ref pressed there. */
export function landedKey(page: PageState, ref: string) {
  return `${page.fingerprint}|${ref}`;
}

/**
 * Why this run may not go on, if it may not: its calls or time are spent, its page has stopped
 * changing, or its presses do nothing. Replaces the 15-action cap of decision BW4.
 */
export function budgetRefusal(
  run: BrowserRun,
  now: number
): LoopStop | undefined {
  return loopVerdict(run.loop, now - run.startedAt).stop;
}

export function budgetLine(run: BrowserRun, stop: LoopStop) {
  return loopStopLine(stop, run.loop.booking);
}

/**
 * Undefined when this host is on the run's one site, or the run has no site yet. A site is
 * `ownSiteOf`'s (BW41): two tenants of a shared hosting name are two sites.
 */
export function offSite(run: BrowserRun, host: string) {
  return run.site !== undefined && ownSiteOf(host) !== run.site
    ? run.site
    : undefined;
}

/**
 * The sites of the web addresses the person's own message gave, each once, in order (STY1): the
 * job's request as their message wrote it, never a model's words or a page's.
 */
export function sitesTheyGave(request: string): readonly string[] {
  return [
    ...new Set(
      linksIn(request).flatMap((link) => {
        const host = hostOfAddress(link);
        return host === undefined ? [] : [ownSiteOf(host)];
      })
    ),
  ];
}

/**
 * The run's one site where this host is on neither it nor a site their own message gave (STY1):
 * they gave the hotels' own pages and the run opened on the hotel search, ours, so each of theirs is
 * this job's as well. Undefined where it may go there; every gate on the page still holds.
 */
export function awayFrom(
  run: BrowserRun,
  host: string,
  theirs: readonly string[]
) {
  const away = offSite(run, host);
  return away !== undefined && theirs.includes(ownSiteOf(host))
    ? undefined
    : away;
}

/**
 * Where the browser stands, as the one check at the start of every act and read decides it (BW40):
 * `here` when the page is on the job's own site, a site their yes named (`passSites`), a site a
 * press of the page's own link reached with proof (`followedSites`, BW33), or a site their own
 * message gave (STY1); `nowhere` for a page on no site (a new tab's blank page, the browser's own
 * error page) or a run with no site yet; `away` for anywhere else, however it got there (a
 * timer, a page that replaced itself, a redirect after a press's wait). Anything that is not an
 * address on the web is `away`: positive proof, never a default.
 */
export function standingOf(
  run: Pick<BrowserRun, "site">,
  url: string,
  allowed: readonly string[]
): "here" | "nowhere" | "away" {
  const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(url)?.[1]?.toLowerCase();
  if (url === "" || url === "about:blank" || scheme === "chrome-error") {
    return "nowhere";
  }
  // A blob's address is its maker's origin, inside it.
  const address = scheme === "blob" ? url.slice("blob:".length) : url;
  const inner = /^([a-z][a-z0-9+.-]*):/iu.exec(address)?.[1]?.toLowerCase();
  if (inner !== "http" && inner !== "https") return "away";
  const host = hostOfAddress(address);
  if (host === undefined || host === "") return "away";
  if (run.site === undefined) return "nowhere";
  const site = ownSiteOf(host);
  return site === run.site || allowed.includes(site) ? "here" : "away";
}

export function visionAllowed(run: BrowserRun) {
  return run.canvasSeen || run.refuted >= refutedBeforeVision;
}

export type { PageState, Verification } from "./verify";

/**
 * Whether an action did what it was for, as a word: `judge` in `verify.ts` (wave 3c L) with the
 * page alone, or with what the adapter heard and how the press was delivered when the caller has
 * them. Refuted means nothing happened at all; anything else that is not plainly the expected
 * result is inconclusive, and an inconclusive action is never repeated on its own account.
 */
export function verify(input: VerifyInput): Verification {
  return judge(input).verification;
}

/** Why a run stops and hands over to the person, from what the page itself says. */
export type HandoverReason =
  | "captcha"
  | "two_factor"
  | "blocked"
  | "legal_notice";

export interface Signals {
  readonly captcha: boolean;
  readonly twoFactor: boolean;
  readonly blocked: boolean;
  readonly legalNotice: boolean;
}

/**
 * A challenge, a code, a refusal or a legal notice means stop: nothing here solves one or works
 * round one. A refusal or a notice also holds the site for everyone after, as `human_only`,
 * because going back after a site has said no is the pattern the cases turn on. A check a person
 * can pass goes to them even when the page that holds it came back 401, 403 or 429, as a
 * challenge page does: it asks for a person, it does not say no (decision BR5).
 */
export function handoverFor(signals: Signals):
  | {
      readonly reason: HandoverReason;
      readonly holdSite: boolean;
    }
  | undefined {
  if (signals.legalNotice) return { reason: "legal_notice", holdSite: true };
  if (signals.captcha) return { reason: "captcha", holdSite: false };
  if (signals.blocked) return { reason: "blocked", holdSite: true };
  if (signals.twoFactor) return { reason: "two_factor", holdSite: false };
  return undefined;
}

/**
 * What the person is told about where it stopped. Said as it is, and nothing more. Where the site
 * said no, the page's own address goes with it, without its query, so they can open it themselves
 * (decision BR5, as SH4 does for a store).
 */
export function handoverLine(
  reason: HandoverReason,
  site: string,
  /** The page's address without its query, as `storeLinkOf` makes it. */
  link?: string
) {
  const yours = link === undefined ? "" : ` You can open it yourself: ${link}`;
  switch (reason) {
    case "captcha":
      return `${site} put up a check that a person has to do, so I stopped there.`;
    case "two_factor":
      return `${site} wants a one-time code, so I stopped there.`;
    case "blocked":
      return `${site} refused the browser, so I stopped and won't use it there again.${yours}`;
    case "legal_notice":
      return `${site} showed a legal notice, so I stopped and won't use it there again.${yours}`;
  }
  return `I stopped at ${site}.`;
}

/** A field that holds who someone is. Putting one into a site asks first, per site. */
export type PersonalKind = "name" | "email" | "phone" | "address" | "birthday";

const kindsByField = {
  name: "name",
  "given-name": "name",
  "family-name": "name",
  "additional-name": "name",
  nickname: "name",
  email: "email",
  username: "email",
  tel: "phone",
  "tel-national": "phone",
  "tel-local": "phone",
  "street-address": "address",
  "address-line1": "address",
  "address-line2": "address",
  "postal-code": "address",
  bday: "birthday",
  "bday-day": "birthday",
  "bday-month": "birthday",
  "bday-year": "birthday",
} as const satisfies Readonly<Record<string, PersonalKind>>;

/** Whether a year, a month and a day are a day that exists. */
function dayExists(year: number, month: number, day: number) {
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= (days[month - 1] ?? 0);
}

/** A day as a year, a month (1 to 12) and a day of the month. */
type Day = readonly [year: number, month: number, day: number];

/**
 * A two-digit year as the century it most likely means (BW46): this century up to ten years
 * ahead of today, the last one otherwise, so `27` is 2027 and `90` is 1990.
 */
function fullYear(digits: string, today: number) {
  const written = Number(digits);
  if (digits.length !== 2) return written;
  const ahead = new Date(today).getUTCFullYear() + 10;
  return 2000 + written <= ahead ? 2000 + written : 1900 + written;
}

/**
 * Every day a value written in numbers can be (BW42, BW46): `YYYY-MM-DD`, or the day, the month
 * and the year with one separator between them in either order, as BW29's `formatDay` writes a
 * page's own format (`DD/MM/YYYY`, `MM-DD-YY`, `D.M.YYYY`, `DD MM YYYY`), and only days that
 * exist. Both readings where the day and the month could swap.
 */
function numericDaysOf(text: string, today: number): readonly Day[] {
  const value = text.trim();
  const iso = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/u.exec(value);
  if (iso) {
    const day: Day = [Number(iso[1]), Number(iso[3]), Number(iso[4])];
    return dayExists(...day) ? [day] : [];
  }
  const numeric = /^(\d{1,2})([-/. ])(\d{1,2})\2(\d{2}|\d{4})$/u.exec(value);
  if (!numeric) return [];
  const first = Number(numeric[1]);
  const second = Number(numeric[3]);
  const year = fullYear(numeric[4] ?? "", today);
  const readings: Day[] = [
    [year, second, first],
    [year, first, second],
  ];
  return readings.filter((day) => dayExists(...day));
}

/** The months in English words, as a day written with its month in words names them. */
const monthWords = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

/** A month's number from its English name or its first three letters, or 0. */
function monthOf(word: string) {
  const name = word.toLowerCase().replace(/\.$/u, "");
  const at = monthWords.findIndex((short) => name.startsWith(short));
  return at === -1 ? 0 : at + 1;
}

/**
 * The day a value with its month in English words is (BW46): `12 May 1990`, `12th May, 1990`,
 * `May 12, 1990`, `12-May-1990`. A day of birth is often written so, and no phone holds letters.
 */
function wordDaysOf(text: string): readonly Day[] {
  const value = text.trim();
  const dayFirst =
    /^(\d{1,2})(?:st|nd|rd|th)?[\s.-]+([a-z]{3,9}\.?),?[\s.-]+(\d{4})$/iu.exec(
      value
    );
  const monthFirst =
    /^([a-z]{3,9}\.?)[\s.-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s.-]+(\d{4})$/iu.exec(
      value
    );
  const day: Day | undefined = dayFirst
    ? [Number(dayFirst[3]), monthOf(dayFirst[2] ?? ""), Number(dayFirst[1])]
    : monthFirst
      ? [
          Number(monthFirst[3]),
          monthOf(monthFirst[1] ?? ""),
          Number(monthFirst[2]),
        ]
      : undefined;
  return day !== undefined && dayExists(...day) ? [day] : [];
}

/**
 * Whether a value reads as a calendar day written in numbers, as a date field takes one (BW42),
 * and only a day that exists.
 */
export function readsAsDay(text: string) {
  return numericDaysOf(text, Date.now()).length > 0;
}

/**
 * How many years before today a day must be to be possibly someone's date of birth (BW46): any day
 * further back than this is gated as one wherever it goes; a day after it, or one ahead, is a
 * check-in, a delivery, a booking.
 */
const birthYearsAgo = 10;

/** Whether any reading of a day is far enough back to be possibly a date of birth (BW46). */
function couldBeBorn(days: readonly Day[], today: number) {
  const now = new Date(today);
  const bound = Date.UTC(
    now.getUTCFullYear() - birthYearsAgo,
    now.getUTCMonth(),
    now.getUTCDate()
  );
  return days.some(
    ([year, month, day]) => Date.UTC(year, month - 1, day) < bound
  );
}

/**
 * Whether a value reads as a phone number (BW42): an optional plus, then digits with nothing but
 * the separators people write in phones (spaces, dots, dashes, brackets), 7 to 15 digits as E.164
 * numbers have, or up to 19 where it starts with an international dialling prefix (`00`, `011`,
 * `0011`) before those 15. Wide on purpose, so anything that could be their phone stays gated
 * (fails closed). A price in numbers with its cents (`12999.00`) is no phone; a calendar day is
 * read before this (`readsAsDay`). A card's number is refused before any of this, by
 * `scanForCards`, in the tool that types.
 */
export function readsAsPhone(text: string) {
  const value = text.trim();
  if (!/^\+?[\d\s().-]+$/u.test(value)) return false;
  if (/^(?:\d+|\d{1,3}(?: \d{3})+)\.\d{2}$/u.test(value)) return false;
  const digits = value.replace(/\D/gu, "");
  const most = /^(?:00|011)/u.test(digits) && !value.startsWith("+") ? 19 : 15;
  return digits.length >= 7 && digits.length <= most;
}

/**
 * What a field, or what is being typed into it, says about who someone is. By the field first: an
 * email, a phone, a name, an address or a date of birth by what the field is or says (the browser's
 * reading names a field whose words ask for a date of birth `bday`, BW42). Then by the value: an
 * email; then a calendar day, by the day as well as the field (BW46), since a field's words, in
 * any language, never show a day is not theirs: a day more than `birthYearsAgo` years before
 * today, in any reading of it, is gated as a date of birth wherever it goes; a later one goes into
 * a field that is a date's (`date`, by what it is or says) as no detail of theirs, and one written
 * in numbers anywhere else is gated as before (BW42); then a phone. Unread, nothing.
 */
export function personalKindOf(
  fieldKind: string | undefined,
  text: string,
  /** Today, as epoch milliseconds: the clock where a caller gives none. */
  today: number = Date.now()
): PersonalKind | undefined {
  const byField: PersonalKind | undefined = Object.entries(kindsByField).find(
    ([field]) => field === fieldKind
  )?.[1];
  if (byField) return byField;
  const value = text.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) return "email";
  const inNumbers = numericDaysOf(value, today);
  const days = inNumbers.length > 0 ? inNumbers : wordDaysOf(value);
  if (days.length > 0) {
    if (couldBeBorn(days, today)) return "birthday";
    return fieldKind === "date" || inNumbers.length === 0
      ? undefined
      : "birthday";
  }
  if (readsAsPhone(value)) return "phone";
  return undefined;
}

const kindWords: Readonly<Record<PersonalKind, string>> = {
  name: "name",
  email: "email",
  phone: "phone number",
  address: "address",
  birthday: "date of birth",
};

/** "your name, email and phone number" */
export function personalKindsInWords(kinds: readonly PersonalKind[]) {
  const words = [...new Set(kinds)].map((kind) => kindWords[kind]);
  if (words.length <= 1) return `your ${words[0] ?? "details"}`;
  return `your ${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}
