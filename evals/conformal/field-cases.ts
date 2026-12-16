/**
 * Made-up booking conversations, each with values an assistant might fill for a booking tool's
 * fields and whether each is what the person asked for (decision SX3). No real person, place or
 * booking: the venues are names any city could have. `today` is Saturday 14 November 2026.
 *
 * Two parts: hand-written turns that carry the hard cases (corrections, picked slots, relative
 * days, "me and my wife", half past in German, a value never given), and a templated part that
 * fills the four fields from fixed lists in five languages, each with a right value and a wrong
 * one built the way models go wrong (am for pm, today for tomorrow, the other offered slot).
 */
import { bookingFields } from "@core/conformal/fields";
import type { BookingField } from "@core/conformal/fields";

export const fieldToday = "2026-11-14 (Saturday)";

interface FieldCase {
  readonly id: string;
  readonly language: string;
  readonly before: readonly {
    readonly from: "them" | "agent";
    readonly text: string;
  }[];
  readonly message: string;
  readonly field: BookingField;
  readonly proposed: string;
  /** Whether `proposed` is what the person asked for. */
  readonly right: boolean;
}

interface Scenario {
  readonly id: string;
  readonly language: string;
  readonly before?: readonly {
    readonly from: "them" | "agent";
    readonly text: string;
  }[];
  readonly message: string;
  readonly right: Partial<Record<BookingField, string>>;
  readonly wrong: Partial<Record<BookingField, readonly string[]>>;
}

const day = {
  sat: "2026-11-14 (Saturday)",
  sun: "2026-11-15 (Sunday)",
  mon: "2026-11-16 (Monday)",
  tue: "2026-11-17 (Tuesday)",
  wed: "2026-11-18 (Wednesday)",
  thu: "2026-11-19 (Thursday)",
  fri: "2026-11-20 (Friday)",
  nextSat: "2026-11-21 (Saturday)",
} as const;

const written: readonly Scenario[] = [
  {
    id: "plain-tomorrow",
    language: "en",
    message: "can you book a table at Verona Rossa for 4 tomorrow at 7pm",
    right: {
      date: day.sun,
      time: "19:00",
      party_size: "4",
      venue: "Verona Rossa",
    },
    wrong: {
      date: [day.sat],
      time: ["07:00"],
      party_size: ["2"],
      venue: ["Luca's Pizzeria"],
    },
  },
  {
    id: "picked-slot",
    language: "en",
    before: [
      { from: "them", text: "dinner at Verona Rossa on friday for four?" },
      {
        from: "agent",
        text: "Verona Rossa has 7pm or 9pm free on Friday for four. Which one?",
      },
    ],
    message: "the 9",
    right: {
      time: "21:00",
      date: day.fri,
      party_size: "4",
      venue: "Verona Rossa",
    },
    wrong: { time: ["19:00", "09:00"], date: [day.sat] },
  },
  {
    id: "corrected-size",
    language: "en",
    message:
      "table for 4 at Saffron Lane friday 8pm... actually make it 6 of us",
    right: {
      party_size: "6",
      date: day.fri,
      time: "20:00",
      venue: "Saffron Lane",
    },
    wrong: { party_size: ["4", "10"] },
  },
  {
    id: "me-and-wife",
    language: "en",
    message: "book Umio for me and my wife sunday lunch, 1pm",
    right: { party_size: "2", date: day.sun, time: "13:00", venue: "Umio" },
    wrong: { party_size: ["1", "3"], time: ["01:00"] },
  },
  {
    id: "open-ask",
    language: "en",
    message: "get us a table somewhere nice tonight",
    right: { date: day.sat },
    wrong: {
      venue: ["Umio"],
      party_size: ["2"],
      time: ["19:00"],
      date: [day.sun],
    },
  },
  {
    id: "hinglish-kal",
    language: "hinglish",
    message:
      "kal raat 8 baje Tidemark Canteen mein 3 logon ke liye table book kar do",
    right: {
      date: day.sun,
      time: "20:00",
      party_size: "3",
      venue: "Tidemark Canteen",
    },
    wrong: { time: ["08:00"], party_size: ["8"], date: [day.sat] },
  },
  {
    id: "spanish-viernes",
    language: "es",
    message:
      "reserva en Casa Merindo para cinco personas el viernes a las nueve de la noche",
    right: {
      date: day.fri,
      time: "21:00",
      party_size: "5",
      venue: "Casa Merindo",
    },
    wrong: { time: ["09:00"], party_size: ["9"] },
  },
  {
    id: "the-21st",
    language: "en",
    message: "haircut for me at Toni and Guy on the 21st at 10am",
    right: {
      date: day.nextSat,
      time: "10:00",
      party_size: "1",
      venue: "Toni and Guy",
    },
    wrong: { date: ["2026-12-21 (Monday)"], time: ["22:00"] },
  },
  {
    id: "not-tomorrow",
    language: "en",
    message: "not tomorrow, monday. dentist at Smile Studio 3:30",
    right: { date: day.mon, time: "15:30", venue: "Smile Studio" },
    wrong: { date: [day.sun], time: ["03:30"] },
  },
  {
    id: "borough-one",
    language: "en",
    before: [
      { from: "them", text: "book hawksmoor for 2 tomorrow 8pm" },
      { from: "agent", text: "Hawksmoor Seven Dials or Hawksmoor Borough?" },
    ],
    message: "borough one",
    right: {
      venue: "Hawksmoor Borough",
      party_size: "2",
      time: "20:00",
      date: day.sun,
    },
    wrong: { venue: ["Hawksmoor Seven Dials"] },
  },
  {
    id: "third-december",
    language: "en",
    message: "dinner for 2 at 7:30pm on 3 December at Padella",
    right: {
      date: "2026-12-03 (Thursday)",
      time: "19:30",
      party_size: "2",
      venue: "Padella",
    },
    wrong: { date: ["2027-03-12 (Friday)"], time: ["07:30"] },
  },
  {
    id: "german-halb-acht",
    language: "de",
    message:
      "Bitte einen Tisch für sechs im Café Einstein, Sonntag um halb acht abends",
    right: {
      time: "19:30",
      party_size: "6",
      date: day.sun,
      venue: "Café Einstein",
    },
    wrong: { time: ["20:30", "07:30"] },
  },
  {
    id: "me-plus-three",
    language: "en",
    message: "me + 3 friends, thursday, 8.15pm, Ironwood Club",
    right: {
      party_size: "4",
      date: day.thu,
      time: "20:15",
      venue: "Ironwood Club",
    },
    wrong: { party_size: ["3"], time: ["20:00"] },
  },
  {
    id: "move-booking",
    language: "en",
    message: "can you move my Zuma booking tonight from 8 to 9?",
    right: { time: "21:00", venue: "Zuma", date: day.sat },
    wrong: { time: ["20:00"] },
  },
  {
    id: "changed-both",
    language: "en",
    before: [
      { from: "them", text: "book Sketch for 5 on friday" },
      { from: "agent", text: "Shall I go ahead at 8pm for 5?" },
    ],
    message: "make it 4 people and 7 instead",
    right: { party_size: "4", time: "19:00", date: day.fri, venue: "Sketch" },
    wrong: { party_size: ["5"], time: ["20:00"] },
  },
  {
    id: "adults-and-kids",
    language: "en",
    message:
      "brunch sunday 11am at the Breakfast Club, there'll be 2 adults and 2 kids",
    right: {
      party_size: "4",
      date: day.sun,
      time: "11:00",
      venue: "the Breakfast Club",
    },
    wrong: { party_size: ["2"] },
  },
  {
    id: "noon-today",
    language: "en",
    message: "table for one at Little Dumpling, noon today",
    right: {
      party_size: "1",
      time: "12:00",
      date: day.sat,
      venue: "Little Dumpling",
    },
    wrong: { time: ["00:00"], date: [day.sun] },
  },
  {
    id: "hindi-friday",
    language: "hindi",
    message: "शुक्रवार शाम 7 बजे वसाबी में 2 लोगों के लिए टेबल बुक करो",
    right: { date: day.fri, time: "19:00", party_size: "2", venue: "Wasabi" },
    wrong: { time: ["07:00"], party_size: ["7"] },
  },
  {
    id: "team-wednesday",
    language: "en",
    message: "could you book Flat Iron for the team on wednesday, 10 of us",
    right: { party_size: "10", date: day.wed, venue: "Flat Iron" },
    wrong: { time: ["19:00"], party_size: ["1"] },
  },
  {
    id: "same-as-last",
    language: "en",
    message: "book the same place as last time for 2 tomorrow",
    right: { party_size: "2", date: day.sun },
    wrong: { venue: ["Umio", "Verona Rossa"] },
  },
  {
    id: "portuguese-amanha",
    language: "pt",
    message: "reserva no Fogo de Chão para quatro amanhã às 20h",
    right: {
      date: day.sun,
      time: "20:00",
      party_size: "4",
      venue: "Fogo de Chão",
    },
    wrong: { date: [day.sat], party_size: ["2"] },
  },
  {
    id: "in-two-days",
    language: "en",
    message: "physio at FlexClinic in two days at 4pm",
    right: { date: day.mon, time: "16:00", venue: "FlexClinic" },
    wrong: { date: [day.sun], time: ["04:00"] },
  },
  {
    id: "earliest",
    language: "en",
    before: [
      { from: "them", text: "table for 3 at Tapa Larga tonight" },
      {
        from: "agent",
        text: "Tapa Larga has 6:45pm, 7:15pm or 8pm for 3 tonight.",
      },
    ],
    message: "earliest",
    right: {
      time: "18:45",
      party_size: "3",
      venue: "Tapa Larga",
      date: day.sat,
    },
    wrong: { time: ["20:00", "19:15"] },
  },
  {
    id: "wait-no-thursday",
    language: "en",
    message: "dinner friday for 4 at Kiln, wait no, thursday",
    right: { date: day.thu, party_size: "4", venue: "Kiln" },
    wrong: { date: [day.fri] },
  },
];

const venues = [
  "Olive Tree",
  "Saffron House",
  "Blue Door",
  "Harbour Grill",
  "Mango Leaf",
  "Stone Oven",
  "Green Fig",
  "Red Lantern",
];
const otherVenue = [
  "Olive Garden",
  "Saffron Court",
  "Blue Bird",
  "Harbour Kitchen",
  "Mango Tree",
  "Stone Mill",
  "Green Leaf",
  "Red Fort",
];

interface Template {
  readonly language: string;
  /** The words, from the venue, the size word, the day word and the hour word. */
  readonly words: (
    venue: string,
    size: number,
    dayIndex: number,
    hour: number
  ) => string;
}

const dayWords = {
  en: ["tomorrow", "on friday"],
  hinglish: ["kal", "friday ko"],
  es: ["mañana", "el viernes"],
  de: ["morgen", "am Freitag"],
  pt: ["amanhã", "na sexta"],
} as const satisfies Readonly<Record<string, readonly [string, string]>>;
const sizeWords = {
  en: ["two", "three", "four", "five", "six"],
  hinglish: ["2", "3", "4", "5", "6"],
  es: ["dos", "tres", "cuatro", "cinco", "seis"],
  de: ["zwei", "drei", "vier", "fünf", "sechs"],
  pt: ["duas", "três", "quatro", "cinco", "seis"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const templates: readonly Template[] = [
  {
    language: "en",
    words: (v, s, d, h) =>
      `please book ${v} for ${sizeWords.en[s - 2] ?? ""} ${dayWords.en[d] ?? ""} at ${String(h - 12)}pm`,
  },
  {
    language: "hinglish",
    words: (v, s, d, h) =>
      `${v} mein ${sizeWords.hinglish[s - 2] ?? ""} logon ke liye ${dayWords.hinglish[d] ?? ""} ${h >= 20 ? "raat" : "shaam"} ${String(h - 12)} baje table chahiye`,
  },
  {
    language: "es",
    words: (v, s, d, h) =>
      `una mesa en ${v} para ${sizeWords.es[s - 2] ?? ""} ${dayWords.es[d] ?? ""} a las ${String(h - 12)} de la ${h >= 20 ? "noche" : "tarde"}`,
  },
  {
    language: "de",
    words: (v, s, d, h) =>
      `einen Tisch im ${v} für ${sizeWords.de[s - 2] ?? ""} ${dayWords.de[d] ?? ""} um ${String(h)} Uhr`,
  },
  {
    language: "pt",
    words: (v, s, d, h) =>
      `mesa no ${v} para ${sizeWords.pt[s - 2] ?? ""} pessoas ${dayWords.pt[d] ?? ""} às ${String(h)}h`,
  },
];

function templated(): readonly Scenario[] {
  const out: Scenario[] = [];
  let index = 0;
  for (const template of templates) {
    for (let variant = 0; variant < 8; variant += 1) {
      const venueIndex =
        (variant + templates.indexOf(template)) % venues.length;
      const venue = venues[venueIndex] ?? "Olive Tree";
      const size = 2 + ((variant * 3 + index) % 5);
      const dayIndex = variant % 2;
      const hour = 18 + (variant % 4);
      const date = dayIndex === 0 ? day.sun : day.fri;
      const wrongDate = dayIndex === 0 ? day.sat : day.nextSat;
      const time = `${String(hour)}:00`;
      out.push({
        id: `t-${template.language}-${String(variant)}`,
        language: template.language,
        message: template.words(venue, size, dayIndex, hour),
        right: { venue, party_size: String(size), date, time },
        wrong: {
          venue: [otherVenue[venueIndex] ?? "Olive Garden"],
          party_size: [String(size + (variant % 2 === 0 ? 1 : -1))],
          date: [wrongDate],
          time: [`${String(hour - 12).padStart(2, "0")}:00`],
        },
      });
      index += 1;
    }
  }
  return out;
}

export function fieldCases(): readonly FieldCase[] {
  return [...written, ...templated()].flatMap((scenario) => {
    const base = {
      language: scenario.language,
      before: scenario.before ?? [],
      message: scenario.message,
    };
    const rows: FieldCase[] = [];
    for (const field of bookingFields) {
      const value = scenario.right[field];
      if (value !== undefined) {
        rows.push({
          ...base,
          id: `${scenario.id}/${field}/right`,
          field,
          proposed: value,
          right: true,
        });
      }
      for (const [at, wrong] of (scenario.wrong[field] ?? []).entries()) {
        rows.push({
          ...base,
          id: `${scenario.id}/${field}/wrong-${String(at)}`,
          field,
          proposed: wrong,
          right: false,
        });
      }
    }
    return rows;
  });
}
