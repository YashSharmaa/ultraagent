/**
 * What a turn's memory recalls, case by case (the cold check on batch 7b, decision PRG256): the
 * profile memory's document over every kind of line and moment, the personal info profile with and
 * without what they kept out, and the open work's index. `golden/memory-recall.before.json` holds
 * what fbadfa2f's own code made of each, recorded before any of its words moved into seeds, and
 * `memory-recall-golden.test.ts` holds today's words to it, byte for byte.
 */
import type { KeepOutCategory } from "@core/safety/keep-out";

const header = "<!-- eve-memory-file-v1 lastAllocatedIndex=40 -->";

/** 09:30 on Friday 13 November in Mumbai. */
const thursdayMorning = Date.parse("2026-11-13T04:00:00Z");
const mumbai = "Asia/Kolkata";

/** One profile memory document, and the clock a turn reads its moments with, if any. */
export interface RecallCase {
  readonly id: string;
  readonly document: string;
  readonly moments?:
    | {
        readonly now: number;
        readonly zone: string;
        readonly wishOnly: boolean;
      }
    | undefined;
}

export const recallCases: readonly RecallCase[] = [
  { id: "empty", document: `${header}\n` },
  {
    id: "every-kind",
    document: [
      header,
      "0: Meera is my accountant",
      "1: Priya eats fish now [was 2026-11-06: Priya is vegetarian]",
      "2: [rule] [relies 0] any invoice over $5,000 goes to my accountant first",
      "3: [inferred] seems to like short answers",
      "4: staying in lisbon [until 2026-12-01]",
      "5: allergic to peanuts",
      "6: [rule] [relies 0,4] book \"quiet\" rooms; never the 'top' floor [until 2027-01-01] [was 2026-01-01: book any room] [was 2026-05-01: book high floors]",
      "",
    ].join("\n"),
  },
  {
    id: "said-only-unicode",
    document: [
      header,
      "7: ಬೆಂಗಳೂರು 🏠 flat under ₹40,000 — नमस्ते",
      "8: likes {{braces}} and $& and <tags>",
      "",
    ].join("\n"),
  },
  {
    id: "moments-ahead",
    document: [
      header,
      "1: likes figs",
      "12: [moment 2026-11-13T10:00 interview] job interview at Northwind [until 2026-11-15]",
      "14: [moment 2026-11-14 other_event asked] check-in [until 2026-11-16]",
      "15: [moment 2026-11-20 party asked done] Maya's birthday party [until 2026-11-22]",
      "",
    ].join("\n"),
    moments: { now: thursdayMorning, zone: mumbai, wishOnly: false },
  },
  {
    id: "moments-after",
    document: [
      header,
      "1: likes figs",
      "12: [moment 2026-11-13T10:00 interview asked] job interview at Northwind [until 2026-11-15]",
      "14: [moment 2026-11-13 other_event asked] check-in [until 2026-11-16]",
      "",
    ].join("\n"),
    moments: {
      now: Date.parse("2026-11-14T12:00:00Z"),
      zone: mumbai,
      wishOnly: false,
    },
  },
  {
    id: "moments-after-wish",
    document: [
      header,
      "1: [rule] no emoji please",
      "12: [moment 2026-11-13T10:00 interview asked] job interview at Northwind [until 2026-11-15]",
      "14: [moment 2026-11-13 other_event asked] check-in [until 2026-11-16]",
      "",
    ].join("\n"),
    moments: {
      now: Date.parse("2026-11-14T12:00:00Z"),
      zone: mumbai,
      wishOnly: true,
    },
  },
  {
    id: "moments-none-near",
    document: [
      header,
      "20: [moment 2027-03-01 party] Asha's wedding [until 2027-03-03]",
      "",
    ].join("\n"),
    moments: { now: thursdayMorning, zone: mumbai, wishOnly: false },
  },
  {
    id: "moments-unread",
    document: [
      header,
      "1: likes figs",
      "12: [moment 2026-11-13T10:00 interview] job interview at Northwind [until 2026-11-15]",
      "",
    ].join("\n"),
  },
];

/** A personal info profile the recall shows, and what they kept out of it, by kind and days left. */
export interface ProfileCase {
  readonly id: string;
  readonly profile: Readonly<Record<string, string | null>> | undefined;
  readonly kept: readonly {
    readonly category: KeepOutCategory;
    readonly daysLeft: number | undefined;
  }[];
}

export const profileCases: readonly ProfileCase[] = [
  {
    id: "profile-only",
    profile: { name: "Asha Rao", city: "Bengaluru", phone: "+91 98450 00000" },
    kept: [],
  },
  {
    id: "profile-and-kept",
    profile: { name: 'Asha "Ash" Rao', city: "Bengaluru" },
    kept: [
      { category: "phone", daysLeft: undefined },
      { category: "home_address", daysLeft: 1 },
      { category: "passport", daysLeft: 3 },
    ],
  },
  {
    id: "kept-only",
    profile: undefined,
    kept: [
      { category: "dob", daysLeft: undefined },
      { category: "card", daysLeft: undefined },
      { category: "booking_pin", daysLeft: 2 },
      { category: "alt_email", daysLeft: 1 },
    ],
  },
];

/** An open-work index the recall shows: none, some, and more than it shows. */
export const workCases: readonly {
  readonly id: string;
  readonly index: {
    readonly items: readonly Readonly<Record<string, string>>[];
    readonly hasMore: boolean;
  };
}[] = [
  { id: "work-none", index: { items: [], hasMore: false } },
  {
    id: "work-some",
    index: {
      items: [
        {
          id: "ws-1",
          title: "Invoice for Northwind",
          objective: 'Get the "final" invoice paid',
          nextStep: "Chase on Monday",
        },
        {
          id: "ws-2",
          title: "ಬೆಂಗಳೂರು flat",
          objective: "Find a flat",
          nextStep: "",
        },
      ],
      hasMore: true,
    },
  },
];
