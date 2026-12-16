/**
 * Errands and offers, pure (decisions ER2 to ER7): the words the door reads, the one errand a name
 * picks, the fixed status lines, the note a turn is told, and the keys a button carries.
 */
import { describe, expect, it } from "vitest";
import { buttonIsValid } from "../../ports/channel";
import { testPlane } from "@tests/helpers/control-plane";
import {
  errandKey,
  handleText,
  inboundRef,
  labelsMatch,
  offerAnswerKey,
  readErrandKey,
  readOfferAnswerKey,
  sharedLabelWords,
  shortOfferId,
} from "../model";
import type { ErrandView } from "../model";
import { whenText } from "../note";
import {
  errandList,
  errandNamed,
  errandStatusLines,
  labelsForParts,
  mightNameAForm,
  namedAPageForm,
  partsAreSeparateAsks,
  readErrandWords,
} from "../words";
import { errandsNote } from "@tests/helpers/turn-notes";

const now = Date.UTC(2026, 10, 9, 12, 0, 0);
const copy = testPlane().copy.errands;

function errand(
  overrides: Partial<ErrandView> & Pick<ErrandView, "handle" | "label">
): ErrandView {
  return {
    id: `errand-${String(overrides.handle)}`,
    kind: "job",
    state: "running",
    createdAt: now - 120_000,
    sourceId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
    ...overrides,
  };
}

describe("the words the door reads about an errand", () => {
  it.each([
    ["cancel #2", { kind: "by_handle", verb: "cancel", handle: 2 }],
    ["Stop #12.", { kind: "by_handle", verb: "cancel", handle: 12 }],
    ["pause job 3", { kind: "by_handle", verb: "pause", handle: 3 }],
    ["#3 pause it", { kind: "by_handle", verb: "pause", handle: 3 }],
    ["#4: resume", { kind: "by_handle", verb: "resume", handle: 4 }],
    [
      "resume number 4 please",
      { kind: "by_handle", verb: "resume", handle: 4 },
    ],
    ["delete #7", { kind: "by_handle", verb: "cancel", handle: 7 }],
    ["keep going", { kind: "keep_going" }],
    ["Carry on!", { kind: "keep_going" }],
    [
      "cancel the Tokyo one",
      { kind: "by_name", verb: "cancel", name: "Tokyo" },
    ],
    ["pause the fare watch", { kind: "by_name", verb: "pause", name: "fare" }],
    ["stop the bag search", { kind: "by_name", verb: "cancel", name: "bag" }],
  ])("reads %s", (said, expected) => {
    expect(readErrandWords(said)).toEqual(expected);
  });

  it.each([
    "cancel that one",
    "stop this job",
    "cancel my dentist appointment on Friday",
    "can you pause for a sec and tell me what 2+2 is",
    "cancel 2",
    "",
  ])("leaves %j to whatever reads words", (said) => {
    expect(readErrandWords(said)).toBeUndefined();
  });

  it("names the one errand whose label holds every word, and nothing when two or none do", () => {
    const open = [
      errand({ handle: 2, label: "Tokyo trip" }),
      errand({ handle: 3, label: "US LLC from India" }),
      errand({ handle: 4, label: "laptop bags" }),
    ];
    expect(errandNamed(open, "Tokyo")?.handle).toBe(2);
    expect(errandNamed(open, "the LLC")?.handle).toBe(3);
    expect(errandNamed(open, "bag")?.handle).toBe(4);
    expect(errandNamed(open, "Paris")).toBeUndefined();
    expect(
      errandNamed(
        [...open, errand({ handle: 5, label: "Tokyo hotels" })],
        "Tokyo"
      )
    ).toBeUndefined();
  });
});

describe("what the door says", () => {
  it("lists every open errand by its #n, in fixed words, and leaves out what ended (I-07)", () => {
    const lines = errandStatusLines(
      [
        errand({
          handle: 2,
          label: "Tokyo trip",
          progress: { stage: "running", since: now - 120_000, sourcesRead: 4 },
        }),
        errand({
          handle: 3,
          label: "US LLC",
          state: "waiting",
          question: "Which state?",
        }),
        errand({
          handle: 4,
          label: "Sony XM5 under ₹22,000",
          kind: "watch",
          state: "watching",
          lastValue: "₹23,990",
        }),
        errand({
          handle: 5,
          label: "Goa fares",
          kind: "routine",
          state: "scheduled",
          nextAt: now + 3_600_000,
        }),
        errand({
          handle: 6,
          label: "Stretch",
          kind: "reminder",
          state: "scheduled",
          nextAt: now + 24 * 3_600_000,
        }),
        errand({
          handle: 7,
          label: "Fare alert",
          kind: "watch",
          state: "paused",
        }),
        errand({
          handle: 1,
          label: "baby cot",
          state: "done",
          endedAt: now - 1000,
        }),
      ],
      now,
      "Asia/Kolkata",
      copy
    );
    expect(lines).toEqual([
      "#2 Tokyo trip: 2 min in, 4 sources read",
      "#3 US LLC: waiting on you: Which state?",
      "#4 Sony XM5 under ₹22,000: watching, last ₹23,990",
      "#5 Goa fares: next today at 6:30 pm",
      "#6 Stretch: tomorrow at 5:30 pm",
      "#7 Fare alert: paused",
    ]);
  });

  it("says a trip is watched, with its next flight, never that it waits on them (XJ9)", () => {
    const trip = errand({
      handle: 1,
      label: "Trip to Manchester",
      kind: "trip",
      state: "watching",
      detail: "BA1386 Thu 12 Nov, 10:15 am",
      nextAt: now + 3_600_000,
    });
    expect(errandStatusLines([trip], now, "Europe/London", copy)).toEqual([
      "#1 Trip to Manchester: watching, next BA1386 Thu 12 Nov, 10:15 am",
    ]);
    // With no flight still to come, watching; paused, paused.
    expect(
      errandStatusLines(
        [
          { ...trip, detail: undefined },
          { ...trip, handle: 2, state: "paused" },
        ],
        now,
        "Europe/London",
        copy
      )
    ).toEqual([
      "#1 Trip to Manchester: watching",
      "#2 Trip to Manchester: paused",
    ]);
  });

  it("names a list of errands as a person would", () => {
    expect(errandList([{ handle: 3, label: "US LLC" }])).toBe("#3, US LLC");
    expect(
      errandList([
        { handle: 3, label: "US LLC" },
        { handle: 4, label: "bags" },
      ])
    ).toBe("#3, US LLC and #4, bags");
  });

  it("words a time on their own clock", () => {
    expect(whenText(now + 60_000, now, "Asia/Kolkata")).toBe(
      "today at 5:31 pm"
    );
    expect(whenText(now + 3 * 24 * 3_600_000, now, "Asia/Kolkata")).toBe(
      "12 November at 5:30 pm"
    );
  });
});

describe("the note a turn is told", () => {
  const open = [
    errand({
      handle: 2,
      label: "Tokyo trip",
      progress: { stage: "running", since: now - 60_000, sourcesRead: 2 },
    }),
    errand({
      handle: 4,
      label: "fares",
      kind: "watch",
      state: "watching",
      lastValue: "₹45,000",
    }),
  ];
  const finished = errand({
    handle: 1,
    label: "baby cot",
    state: "done",
    endedAt: now - 3 * 3_600_000,
    picks: [
      {
        number: 1,
        title: "Comfy Baby Crib",
        site: "babies.example",
        link: "https://babies.example/comfy",
        price: "₹8,999",
      },
      {
        number: 2,
        title: "Wooden Cot",
        site: "cots.example",
        link: "https://cots.example/wooden",
      },
    ],
  });

  it("names each errand by its #n, with what finished jobs kept, inside its size", () => {
    const note = errandsNote({ errands: [...open, finished], now });
    expect(note).toContain(
      "#2 Tokyo trip: job, running, 60s in, 2 sources read [id 3f2a9c1e]."
    );
    expect(note).toContain("#4 fares: watch, watching, last ₹45,000.");
    expect(note).toContain("#1 baby cot: done, 3 h ago.");
    expect(note).toContain("https://cots.example/wooden");
    expect(note).toContain("errand_control with its #n");
    expect(note?.length ?? 0).toBeLessThan(2200);
  });

  // RMV1, RMV2 (GX35-2): a new time for a reminder or a routine is the schedule's own change, by the
  // id its line carries, so no list call comes first; a pause is errand_control's, which changes no
  // time. A watch has no schedule to change, so its line carries none.
  it("gives a reminder's and a routine's line its schedule id, and says which tool moves one", () => {
    const reminderId = "8fd60906-2b1c-4e0a-9d3f-55aa11bb22cc";
    const routineId = "0c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5";
    const note =
      errandsNote({
        errands: [
          errand({
            handle: 7,
            label: "Time to water the plants.",
            kind: "reminder",
            state: "scheduled",
            sourceId: reminderId,
            nextAt: now + 3 * 3_600_000,
          }),
          errand({
            handle: 8,
            label: "morning brief",
            kind: "routine",
            state: "scheduled",
            sourceId: routineId,
            nextAt: now + 15 * 3_600_000,
          }),
          ...open,
        ],
        now,
        zone: "Asia/Kolkata",
      }) ?? "";
    expect(note).toContain(
      `#7 Time to water the plants.: reminder, next today at 8:30 pm [id ${reminderId}].`
    );
    expect(note).toContain(
      `#8 morning brief: routine, next tomorrow at 8:30 am [id ${routineId}].`
    );
    expect(note).toContain("#4 fares: watch, watching, last ₹45,000.");
    expect(note).toContain(
      "A reminder's new time or words, or a routine's new time or instructions: schedules-update with the id on its line."
    );
    expect(note).toContain(
      "errand_control with its #n; it never changes a time or words."
    );
  });

  it("keeps the #n for tools and their own words, and has a model name a job by what it is (PW1)", () => {
    const note = errandsNote({ errands: [...open, finished], now }) ?? "";
    // A person read "the coworking search, #4" and "The trip plan, #6": a job's number in a
    // sentence to a person is ours, not theirs.
    expect(note).toContain(
      "Talking to them, name one by what it is, never its #n."
    );
    expect(note).not.toMatch(/Name one by its #n when you talk/u);
    expect(note).toContain('"cancel #2"');
  });

  it("says which errand a reply was about, and that a status asked a moment ago is owed", () => {
    const note = errandsNote({
      errands: open,
      now,
      about: open[0],
      statusAsked: true,
    });
    expect(note).toContain("This message is about #2 Tokyo trip");
    expect(note).toContain(
      "start your reply with where each open errand stands"
    );
  });

  it("is nothing when nothing is carried and nothing finished lately", () => {
    expect(errandsNote({ errands: [], now })).toBeUndefined();
    expect(
      errandsNote({
        errands: [
          errand({
            handle: 1,
            label: "old",
            state: "done",
            endedAt: now - 72 * 3_600_000,
          }),
        ],
        now,
      })
    ).toBeUndefined();
  });

  it("stays inside its size however much is carried", () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      errand({
        handle: index + 1,
        label: `errand number ${String(index + 1)} with a long label that goes on`,
      })
    );
    const note = errandsNote({ errands: many, now }) ?? "";
    expect(note.length).toBeLessThanOrEqual(2100);
    expect(note).toContain("And 20 more open.");
    expect(note).toContain("Never say a job is done");
  });

  // The fourth cold check (TF25): after a press the note still said "It can be picked up again.",
  // which invites the chat model to offer a restart in its own words.
  it("invites no restart of a job a press was made on, and still does of one without", () => {
    const failed = (afterPress?: true) =>
      errand({
        handle: 3,
        label: "Trail Kettle",
        state: "failed",
        endedAt: now - 60_000,
        mayKeepGoing: true,
        afterPress,
      });
    const pressed = errandsNote({ errands: [failed(true)], now }) ?? "";
    expect(pressed).not.toContain("It can be picked up again.");
    expect(pressed).toContain(
      "Something that commits them was pressed on it, so never offer to do it again."
    );
    const plain = errandsNote({ errands: [failed()], now }) ?? "";
    expect(plain).toContain("It can be picked up again.");
    expect(plain).not.toContain("never offer to do it again");
  });
});

const yes = (id: string) => [{ id, value: true, probability: 0.9 }];

describe("two asks in one, and the form they named", () => {
  it("reads the decision layer's clear yes only", () => {
    expect(partsAreSeparateAsks(yes("parts_are_separate_asks"))).toBe(true);
    expect(
      partsAreSeparateAsks([
        { id: "parts_are_separate_asks", value: true, probability: 0.6 },
      ])
    ).toBe(false);
    expect(namedAPageForm(yes("asks_for_a_page_or_file"))).toBe(true);
    expect(namedAPageForm([])).toBe(false);
  });

  it("asks about the form only where their words could name one", () => {
    expect(mightNameAForm("compare three air purifiers, make it a page")).toBe(
      true
    );
    expect(mightNameAForm("find me a baby cot")).toBe(false);
  });

  it("labels each part from the job's own label where it splits, else from the part", () => {
    expect(
      labelsForParts("Tokyo trip and US LLC", ["plan Tokyo", "find LLC"])
    ).toEqual(["Tokyo trip", "US LLC"]);
    expect(
      labelsForParts("two things", [
        "Plan a 4-day Tokyo trip for 2 in March under $4,000 with vegetarian food",
        "Find the cheapest way to set up a US LLC from India",
      ])
    ).toEqual([
      "4-day Tokyo trip for 2 in March under…",
      "cheapest way to set up a US LLC from…",
    ]);
  });
});

describe("the keys a button carries", () => {
  it("round-trips an errand's actions and stays within a callback's bytes", () => {
    for (const action of [
      "show",
      "pause",
      "resume",
      "cancel",
      "keep_going",
    ] as const) {
      const key = errandKey(123, action);
      expect(readErrandKey(key)).toEqual({ handle: 123, action });
      expect(buttonIsValid({ kind: "callback", label: "Go", value: key })).toBe(
        true
      );
    }
    expect(readErrandKey("e:0:p")).toBeUndefined();
    expect(readErrandKey("e:2:x")).toBeUndefined();
    expect(readErrandKey("t:2:p")).toBeUndefined();
  });

  it("round-trips an offer's yes and no by its short id", () => {
    const id = "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab";
    expect(shortOfferId(id)).toBe("3f2a9c1e");
    expect(readOfferAnswerKey(offerAnswerKey(id, "y"))).toEqual({
      offer: "3f2a9c1e",
      answer: "y",
    });
    expect(readOfferAnswerKey(offerAnswerKey(id, "n"))).toEqual({
      offer: "3f2a9c1e",
      answer: "n",
    });
    expect(readOfferAnswerKey("f:zzzz:y")).toBeUndefined();
  });

  it("writes a handle and an inbound link the one way", () => {
    expect(handleText(7)).toBe("#7");
    expect(inboundRef("telegram", "42")).toBe("in:telegram:42");
  });
});

describe("a loose end read after a turn, against the job it is about (XB5)", () => {
  it.each([
    // The pairs the wave's live runs made into two errands.
    ["Delhi to Sydney Friday flight", "Delhi Sydney Friday flight"],
    ["Compare savings account rates", "Savings account rates"],
    [
      "Indian business accounts for US billing",
      "Business accounts for US billing",
    ],
    ["Tokyo trip in March", "March Tokyo trip"],
    ["Setting up a US LLC from India", "US LLC from India"],
    ["Compare SBI, HDFC and ICICI savings rates", "Savings rates"],
  ])("reads %j and %j as one matter", (job, loop) => {
    expect(labelsMatch(job, loop)).toBe(true);
    expect(labelsMatch(loop, job)).toBe(true);
  });

  it.each([
    ["Delhi to Sydney Friday flight", "Delhi to Goa Friday flight"],
    ["Compare savings account rates", "Send the invoice"],
    ["Business accounts for US billing", "US visa appointment"],
    ["Tokyo trip in March", "Tokyo"],
    ["Find a cot", "Find a lamp"],
  ])("keeps %j and %j apart", (job, loop) => {
    expect(labelsMatch(job, loop)).toBe(false);
  });

  it("counts the words two labels share, for a loose end read on the turn that started a job", () => {
    // The live board's pair: no label holds all the other's words, and two are shared.
    expect(
      labelsMatch(
        "Compare SBI, HDFC and ICICI savings rates",
        "Savings rate comparison"
      )
    ).toBe(true);
    expect(
      sharedLabelWords(
        "Compare SBI, HDFC and ICICI savings rates",
        "Savings rate comparison"
      )
    ).toBe(2);
    expect(sharedLabelWords("Tokyo trip in March", "Send the invoice")).toBe(0);
  });
});
