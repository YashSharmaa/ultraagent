/**
 * Deadline phrases as people write them, each with the day it means (ON-DUE-OWED's first proof; the
 * ontology review's I6, step 1). Made up, in English, Hinglish and Hindi, and read by code on their
 * clock in three zones at two instants either side of their midnight. What a phrase means is worked
 * out here from their local day alone, never by `datesIn`, so the reading is checked against it.
 *
 * A phrase that names no one day ("next week", "asap", "mahine ke end tak") means none: the reader
 * must keep no day for it, which is what failing closed is.
 */

/** What a phrase means, from their local today. */
export type Meaning =
  | { readonly days: number }
  | { readonly weekday: number; readonly next?: true | undefined }
  | { readonly month: number; readonly day: number; readonly year?: number }
  | { readonly dayOfMonth: number }
  | { readonly none: true };

type Language = "english" | "hinglish" | "hindi";

export interface DuePhrase {
  readonly words: string;
  readonly means: Meaning;
  readonly language: Language;
}

const sun = 0;
const mon = 1;
const tue = 2;
const wed = 3;
const thu = 4;
const fri = 5;
const sat = 6;

const english = (words: string, means: Meaning): DuePhrase => ({
  words,
  means,
  language: "english",
});
const hinglish = (words: string, means: Meaning): DuePhrase => ({
  words,
  means,
  language: "hinglish",
});
const hindi = (words: string, means: Meaning): DuePhrase => ({
  words,
  means,
  language: "hindi",
});

export const duePhrases: readonly DuePhrase[] = [
  // English: today, tomorrow and the day after.
  english("today", { days: 0 }),
  english("by today", { days: 0 }),
  english("tonight", { days: 0 }),
  english("by tonight", { days: 0 }),
  english("tomorrow", { days: 1 }),
  english("by tomorrow", { days: 1 }),
  english("tomorrow morning", { days: 1 }),
  english("by tomorrow evening", { days: 1 }),
  english("tmrw", { days: 1 }),
  english("day after tomorrow", { days: 2 }),
  english("by the day after tomorrow", { days: 2 }),
  // English: a weekday, the coming one, today included; "next" is a week on when it is today.
  english("Monday", { weekday: mon }),
  english("by Monday", { weekday: mon }),
  english("on Monday", { weekday: mon }),
  english("by Mon", { weekday: mon }),
  english("Tuesday", { weekday: tue }),
  english("by Tuesday", { weekday: tue }),
  english("Wednesday", { weekday: wed }),
  english("by Wednesday", { weekday: wed }),
  english("Thursday", { weekday: thu }),
  english("by Thursday", { weekday: thu }),
  english("Friday", { weekday: fri }),
  english("by Friday", { weekday: fri }),
  english("this Friday", { weekday: fri }),
  english("by Fri", { weekday: fri }),
  english("Saturday", { weekday: sat }),
  english("by Saturday", { weekday: sat }),
  english("Sunday", { weekday: sun }),
  english("by Sunday", { weekday: sun }),
  english("next Monday", { weekday: mon, next: true }),
  english("next Friday", { weekday: fri, next: true }),
  // English: a date, the next time it comes round.
  english("5 Dec", { month: 12, day: 5 }),
  english("by 5 Dec", { month: 12, day: 5 }),
  english("5th December", { month: 12, day: 5 }),
  english("December 5", { month: 12, day: 5 }),
  english("by Dec 5th", { month: 12, day: 5 }),
  english("30 Nov", { month: 11, day: 30 }),
  english("by 30th Nov", { month: 11, day: 30 }),
  english("Nov 30", { month: 11, day: 30 }),
  english("28 Nov", { month: 11, day: 28 }),
  english("1 Dec", { month: 12, day: 1 }),
  english("15 January", { month: 1, day: 15 }),
  english("Jan 15", { month: 1, day: 15 }),
  english("15 Jan 2027", { month: 1, day: 15, year: 2027 }),
  english("31 December", { month: 12, day: 31 }),
  english("by the 25th", { dayOfMonth: 25 }),
  english("the 30th", { dayOfMonth: 30 }),
  english("on the 28th", { dayOfMonth: 28 }),
  english("by 1st", { dayOfMonth: 1 }),
  english("due the 5th", { dayOfMonth: 5 }),
  english("25/11", { month: 11, day: 25 }),
  english("30/11", { month: 11, day: 30 }),
  english("5/12", { month: 12, day: 5 }),
  english("05/12/2026", { month: 12, day: 5, year: 2026 }),
  english("Friday 27th", { month: 11, day: 27 }),
  english("Fri 27 Nov", { month: 11, day: 27 }),
  // Hinglish.
  hinglish("aaj", { days: 0 }),
  hinglish("aaj tak", { days: 0 }),
  hinglish("aaj raat tak", { days: 0 }),
  hinglish("kal", { days: 1 }),
  hinglish("kal tak", { days: 1 }),
  hinglish("kal subah tak", { days: 1 }),
  hinglish("kal shaam tak", { days: 1 }),
  hinglish("parso", { days: 2 }),
  hinglish("parso tak", { days: 2 }),
  hinglish("parson tak", { days: 2 }),
  hinglish("somvar tak", { weekday: mon }),
  hinglish("somwar ko", { weekday: mon }),
  hinglish("mangalvar tak", { weekday: tue }),
  hinglish("budhvar", { weekday: wed }),
  hinglish("guruvar tak", { weekday: thu }),
  hinglish("shukravar tak", { weekday: fri }),
  hinglish("shukrawar ko", { weekday: fri }),
  hinglish("shanivar tak", { weekday: sat }),
  hinglish("ravivar", { weekday: sun }),
  hinglish("itwar tak", { weekday: sun }),
  hinglish("agle somvar", { weekday: mon, next: true }),
  hinglish("agle shukravar tak", { weekday: fri, next: true }),
  hinglish("25 tarikh tak", { dayOfMonth: 25 }),
  hinglish("30 tarikh", { dayOfMonth: 30 }),
  hinglish("5 tareekh tak", { dayOfMonth: 5 }),
  hinglish("ek tarikh tak", { dayOfMonth: 1 }),
  hinglish("pandrah tarikh tak", { dayOfMonth: 15 }),
  hinglish("5 December tak", { month: 12, day: 5 }),
  hinglish("december 5 tak", { month: 12, day: 5 }),
  hinglish("30 Nov tak", { month: 11, day: 30 }),
  // Hindi.
  hindi("आज", { days: 0 }),
  hindi("आज तक", { days: 0 }),
  hindi("आज रात तक", { days: 0 }),
  hindi("कल", { days: 1 }),
  hindi("कल तक", { days: 1 }),
  hindi("कल सुबह तक", { days: 1 }),
  hindi("परसों", { days: 2 }),
  hindi("परसों तक", { days: 2 }),
  hindi("सोमवार", { weekday: mon }),
  hindi("सोमवार तक", { weekday: mon }),
  hindi("मंगलवार तक", { weekday: tue }),
  hindi("बुधवार", { weekday: wed }),
  hindi("गुरुवार तक", { weekday: thu }),
  hindi("शुक्रवार तक", { weekday: fri }),
  hindi("शनिवार", { weekday: sat }),
  hindi("रविवार तक", { weekday: sun }),
  hindi("इतवार", { weekday: sun }),
  hindi("अगले सोमवार", { weekday: mon, next: true }),
  hindi("25 तारीख तक", { dayOfMonth: 25 }),
  hindi("३० तारीख", { dayOfMonth: 30 }),
  hindi("पंद्रह तारीख तक", { dayOfMonth: 15 }),
  hindi("5 दिसंबर", { month: 12, day: 5 }),
  hindi("५ दिसंबर तक", { month: 12, day: 5 }),
  hindi("दिसंबर 5", { month: 12, day: 5 }),
  hindi("30 नवंबर तक", { month: 11, day: 30 }),
  hindi("15 जनवरी", { month: 1, day: 15 }),
  hindi("छब्बीस जनवरी तक", { month: 1, day: 26 }),
  // No one day: the reader must keep none.
  english("end of the month", { none: true }),
  english("next week", { none: true }),
  english("in 3 days", { none: true }),
  english("asap", { none: true }),
  english("soon", { none: true }),
  english("within a week", { none: true }),
  hinglish("agle hafte", { none: true }),
  hinglish("mahine ke end tak", { none: true }),
  hinglish("jaldi", { none: true }),
  hindi("अगले हफ़्ते", { none: true }),
];

/** Three zones and their local midnight's two sides (23:30 on Wednesday 18 November, 00:30 after). */
export const dueZones = [
  "America/Los_Angeles",
  "Asia/Kolkata",
  "Australia/Sydney",
] as const;

export const localInstants = [
  { year: 2026, month: 11, day: 18, minutes: 23 * 60 + 30 },
  { year: 2026, month: 11, day: 19, minutes: 30 },
] as const;
