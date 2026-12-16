/**
 * Registry batch 7b, lane B's B2 (the design's 3.3; decisions PRG237 to PRG244), in place of batch
 * 7's cold check's demonstration (`tests/b7cold/code-words-in-framed.test.ts`, which showed the
 * offer's yes, the cancel, the second look and an order's look reaching their workers with every
 * sentence our code wrote inside a framed slot, as if a person or a model had written it). For each
 * of the jobs and routines below, every sentence our code writes is now its own seed's fill: its
 * seed's id is in the message's sources, at the deployed version, and none of its words stands in a
 * framed value. Every framed value placed is `FramedWords`, of a kind its slot takes.
 */
import { describe, expect, it, vi } from "vitest";
import type * as ScheduledJobs from "@db/services/scheduled-agent-jobs";
import type { AccessScope } from "@shared/identity/access-scope";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/** What the triage tool's reminder hands its store, kept for the leftover's case below. */
const handed = vi.hoisted(() => ({
  inputs: new Array<ScheduledJobs.CreateScheduledAgentJob>(),
}));
vi.mock("@db/services/scheduled-agent-jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof ScheduledJobs>()),
  createScheduledAgentJob: async (
    _scope: AccessScope,
    input: ScheduledJobs.CreateScheduledAgentJob
  ) => {
    handed.inputs.push(input);
    return { id: "routine-1" };
  },
}));
vi.mock("@agent/lib/registry/call", async () => {
  const { seedPrompts } = await import("@tests/helpers/prompts");
  return { promptsFor: async () => seedPrompts };
});

const { seedPrompts: prompts } = await import("@tests/helpers/prompts");
const { promptSeeds } = await import("@config/prompts/seeds");
const cases = await import("./job-words-cases");
const {
  framedAsData,
  framedFromModel,
  framedFromPerson,
  framedFromRecord,
  isFramedWords,
} = await import("@core/control-plane/registry/framed");
const { framedSlotsById } =
  await import("@core/control-plane/registry/framed-slots");
const { askedKinds, isSeedPiece, nothingKept, piecesOfKinds, storedOf } =
  await import("@core/control-plane/registry/pieces");
const { slotFromControlPlane } =
  await import("@core/control-plane/registry/slot-text");
const { workerKinds } = await import("@core/orchestration/kinds");
const controlPlane = (await import("@config/control-plane")).default;
const { workerMessage } = await import("@agent/lib/orchestration/control");
const { flightStartOf, ownAsked, startedTold, withMoneyDeskLine } =
  await import("@agent/lib/orchestration/start");
const { moneyDeskPiece } = await import("@agent/lib/money/place");
const { offerJob, openOfferSchema, plannedJob } =
  await import("@core/turn/offer");
const { chainPlanSchema } = await import("@core/errands/plan");
const { cancelJobWords } = await import("@core/money/subscriptions");
const { secondLookTold } = await import("@core/orchestration/second-look");
const { tripWorkbookWords } = await import("@agent/lib/trips/expenses");
const { chainLegWords } = await import("@agent/lib/errands/conductor");
const { keptLegWords } = await import("@tests/helpers/chain-words");
const { restartJobWords } = await import("@agent/lib/errands/restart");
const { browserProgressOf } = await import("@core/orchestration/recovery");
const { leftOfStage } = await import("@core/browser/stage");
const { routineTaskLines } = await import("@core/orchestration/routine");
const {
  bookingReminderTask,
  dueTask,
  orderTrackTask,
  reminderTask,
  replyReminderTask,
  rowReminderTask,
} = await import("@core/orchestration/routine-words");
const { cardReminderWhat } = await import("@agent/lib/messaging/action-cards");
const { reactionReminderOf } = await import("@agent/lib/messaging/shortcuts");
const { scheduledRunMessage } = await import("@agent/lib/schedules/dispatch");
const { routineTaskOf } = await import("@db/services/scheduled-agent-jobs");
const { taskWordsOf } = await import("@db/services/tasks");

type Written = Parameters<typeof storedOf>[0];
type Message = ReturnType<typeof workerMessage>;

/** Whether every source of a message is a deployed seed, at its version and digest. */
function fromDeployedSeeds(message: Message) {
  return message.sources.every((source) => {
    const seed = promptSeeds.find((one) => one.id === source.id);
    return seed?.version === source.version && seed.digest === source.digest;
  });
}

/**
 * Every framed value the pieces place, each checked against its slot: a piece's own words of the
 * kinds its field takes, and a seed piece's framed slots of the kinds its seed names. What fails a
 * check is named in `wrong`.
 */
function framedOf(pieces: Written, fieldKinds: readonly string[]) {
  const words: string[] = [];
  const wrong: string[] = [];
  for (const piece of pieces) {
    if ("framed" in piece) {
      if (
        !isFramedWords(piece.framed) ||
        !fieldKinds.includes(piece.framed.kind)
      ) {
        wrong.push(`a piece of ${piece.framed.kind}`);
      }
      words.push(piece.framed.words);
      continue;
    }
    if (!isSeedPiece(piece.seed)) wrong.push("a seed piece made elsewhere");
    const slots: Readonly<Record<string, readonly string[]>> =
      Object.entries(framedSlotsById).find(
        ([id]) => id === piece.seed.id
      )?.[1] ?? {};
    for (const [slot, kinds] of Object.entries(slots)) {
      const value = piece.seed.values[slot];
      if (!isFramedWords(value) || !kinds.includes(value.kind)) {
        wrong.push(`${piece.seed.id} ${slot}`);
        continue;
      }
      words.push(value.words);
    }
  }
  return { words, wrong };
}

/** The job's first worker message, from its row as the store keeps it and reads it back. */
function firstMessage(
  kind: keyof typeof workerKinds,
  asked: Written,
  told: Written
) {
  const words = taskWordsOf({
    asked: storedOf(asked),
    told: storedOf(told),
    changes: nothingKept(),
  });
  if (words === undefined)
    throw new Error("The row's words did not read back.");
  return workerMessage(
    prompts,
    {
      ...words,
      kind,
      budgetMicros: workerKinds[kind].budgetMicros,
      spentMicros: 0,
      stepLimit: workerKinds[kind].stepLimit,
      stepsUsed: 0,
    },
    cases.stepMarginMicros
  );
}

/** What a clean case reports: every seed in place, every sentence its seed's, nothing framed wrong. */
const clean = {
  fromSeeds: true,
  missingSeeds: [],
  unplaced: [],
  inFramed: [],
  wrong: [],
};

/**
 * One job's case: the seeds its code sentences must come from, and those sentences, each of which
 * must be in the message and in none of its framed values.
 */
function sentencesOf(input: {
  readonly kind: keyof typeof workerKinds;
  readonly asked: Written;
  readonly told: Written;
  readonly seeds: readonly string[];
  readonly sentences: readonly string[];
}) {
  const message = firstMessage(input.kind, input.asked, input.told);
  const ids = new Set(message.sources.map((source) => source.id));
  const asked = framedOf(input.asked, ["person", "model"]);
  const told = framedOf(input.told, ["person", "model"]);
  const framed = [...asked.words, ...told.words];
  return {
    fromSeeds: fromDeployedSeeds(message),
    missingSeeds: input.seeds.filter((id) => !ids.has(id)),
    unplaced: input.sentences.filter((one) => !message.text.includes(one)),
    inFramed: input.sentences.filter((one) =>
      framed.some((words) => words.includes(one))
    ),
    wrong: [...asked.wrong, ...told.wrong],
  };
}

/** A chain's step, read through the plan's own schema, as the conductor reads it. */
function stepOf(spec: (typeof cases.legCases)[number]["spec"]) {
  const [step] = chainPlanSchema.parse({
    label: "A case",
    steps: [spec],
  }).steps;
  if (step?.kind !== "job" && step?.kind !== "make") {
    throw new Error("A leg is a job's or a make's.");
  }
  return step;
}

/** A routine's run message, from its task as its row keeps it and reads it back. */
function runOf(task: Written[number]) {
  const read = routineTaskOf({ task: storedOf([task]) });
  const [kept] =
    read === undefined ? [] : (piecesOfKinds([read], askedKinds) ?? []);
  if (kept === undefined) throw new Error("No task read back.");
  return scheduledRunMessage(
    prompts,
    routineTaskLines(prompts, { task: kept, state: null, remembers: true }),
    cases.scheduledFor
  );
}

/** One routine's case, as `sentencesOf` reports a job's. */
function routineOf(task: Written[number], seed: string, sentence: string) {
  const run = runOf(task);
  const ids = new Set(run.sources.map((source) => source.id));
  const framed = framedOf([task], []);
  return {
    fromSeeds: fromDeployedSeeds(run),
    missingSeeds: [seed, "message/routine.task.lead"].filter(
      (id) => !ids.has(id)
    ),
    unplaced: run.text.includes(sentence) ? [] : [sentence],
    inFramed: framed.words.some((words) => words.includes(sentence))
      ? [sentence]
      : [],
    wrong: framed.wrong,
  };
}

describe("code's own words in a job are its seeds' fills (B2)", () => {
  it("the yes to a store's checkout and to a flight", () => {
    const [checkout, flight] = cases.offerCases;
    const store = offerJob(
      openOfferSchema.parse(checkout.offer),
      checkout.number
    );
    const fare = offerJob(openOfferSchema.parse(flight.offer), flight.number);
    if (!store || !fare) throw new Error("No job for the offer.");
    expect(
      sentencesOf({
        kind: "browser",
        asked: store.asked,
        told: store.told,
        seeds: [
          "message/offer-yes.asked",
          "message/offer-yes.checkout.open",
          "message/offer-yes.checkout.rest",
        ],
        sentences: [
          "as far as the step before payment, to checkout, and show me that page. Don't pay.",
          "Take it as far as the step before payment, as a guest:",
          "Never pay, never enter a card, and never press what places the order.",
        ],
      })
    ).toEqual(clean);
    expect(
      sentencesOf({
        kind: "flight",
        asked: fare.asked,
        told: fare.told,
        seeds: [
          "message/offer-yes.asked",
          "message/offer-yes.flight.open",
          "message/offer-yes.flight.rest",
        ],
        sentences: [
          "the flight results they were shown as a card.",
          "Choose it, then a booking option:",
          "never press what books it.",
        ],
      })
    ).toEqual(clean);
  });

  // The cold check on batch 7b's fixes: a chain's checkout or fare where its watch found no page
  // of its own starts on the plan's page, by the model's words as the chain's rows keep them.
  it("the yes to a chain's checkout and fare on the plan's own page, by the model's words", () => {
    const words = {
      title: framedFromModel("the lamp"),
      link: framedFromModel("https://www.shop.example/lamp"),
      site: framedFromModel("shop.example"),
    };
    const store = plannedJob({ kind: "checkout", ...words });
    const fare = plannedJob({ kind: "flight", ...words });
    expect(
      sentencesOf({
        kind: "browser",
        asked: store.asked,
        told: store.told,
        seeds: [
          "message/offer-yes.asked",
          "message/offer-yes.checkout.open-unshown",
          "message/offer-yes.checkout.rest",
        ],
        sentences: [
          "as far as the step before payment, to checkout, and show me that page. Don't pay.",
          "Take it as far as the step before payment, as a guest:",
          "Never pay, never enter a card, and never press what places the order.",
        ],
      })
    ).toEqual(clean);
    expect(
      sentencesOf({
        kind: "flight",
        asked: fare.asked,
        told: fare.told,
        seeds: [
          "message/offer-yes.asked",
          "message/offer-yes.flight.open-unshown",
          "message/offer-yes.flight.rest",
        ],
        sentences: [
          "the flight results they were shown as a card.",
          "Choose it, then a booking option:",
          "never press what books it.",
        ],
      })
    ).toEqual(clean);
    // The words are a card's with nothing shown, word for word, with the plan's in its slots.
    const message = firstMessage("browser", store.asked, store.told);
    expect(message.text).toContain(
      "Open https://www.shop.example/lamp: the page of the lamp on shop.example, number 1 on the card they were shown."
    );
  });

  it("a subscription's cancel and a second look", () => {
    const cancel = cancelJobWords({
      title: framedFromRecord("Netflix"),
      site: framedFromRecord("netflix.com"),
    });
    expect(
      sentencesOf({
        kind: "browser",
        asked: cancel.asked,
        told: cancel.told,
        seeds: ["message/cancel.asked", "message/cancel.told"],
        sentences: [
          "Cancel my Netflix subscription on netflix.com.",
          "find its own page for the membership or plan",
          "Never change the plan, buy anything, take a retention offer",
        ],
      })
    ).toEqual(clean);
    expect(
      sentencesOf({
        kind: "research",
        asked: [
          {
            framed: framedFromPerson("When does the visa office open?"),
            read: "turn",
          },
        ],
        told: secondLookTold(framedAsData(framedFromRecord('[{"id":"p1"}]'))),
        seeds: ["message/second-look.told"],
        sentences: [
          "A second look at an answer already given.",
          "Say what the page says, never whether an earlier answer was right or wrong.",
        ],
      })
    ).toEqual(clean);
  });

  it("a trip's workbook and a chain's legs", () => {
    const [trip] = cases.tripCases;
    const workbook = tripWorkbookWords({
      title: framedFromRecord(trip.trip.title),
      startsAt: trip.trip.startsAt,
      endsAt: trip.trip.endsAt,
      pictures: trip.pictures.map((picture) => ({
        title: framedFromRecord(picture.title),
        id: picture.id,
      })),
      currency: "AUD",
    });
    expect(
      sentencesOf({
        kind: "code",
        asked: workbook.asked,
        told: workbook.told,
        seeds: [
          "message/trip-workbook.asked",
          "message/trip-workbook.open",
          "message/trip-workbook.picture",
          "message/trip-workbook.script-head",
          "message/trip-workbook.script",
          "message/trip-workbook.check",
          "message/trip-workbook.no-gst",
        ],
        sentences: [
          "into an expenses workbook.",
          "bring each one in with bring_file by its version id.",
          "python ~/.agents/skills/expense/scripts/receipts.py",
          "Never type a figure into a cell yourself",
          "Leave out its GST line",
        ],
      })
    ).toEqual(clean);
    const stretch = cases.legCases[1];
    const read = keptLegWords(
      chainPlanSchema.parse({
        label: stretch.planLabel,
        steps: [stretch.spec],
      }),
      1,
      null
    );
    const leg = chainLegWords({
      spec: stepOf(stretch.spec),
      stepLabel: read.stepLabel,
      worker: "browser",
      leg: stretch.leg,
      carry: framedFromRecord(stretch.carry),
      found: stretch.sources.map((data) => framedFromRecord(data)),
      request: read.request,
      planLabel: read.planLabel,
      assignment: read.told,
    });
    expect(
      sentencesOf({
        kind: "browser",
        asked: leg.asked,
        told: leg.told,
        seeds: [
          "message/chain-leg.step",
          "message/chain-leg.stretch",
          "message/chain-leg.found",
          "message/chain-leg.hand-back-options",
        ],
        sentences: [
          "This is stretch 2 of up to 3.",
          "What an earlier step found, as data:",
          "Hand back what you find with report_options",
        ],
      })
    ).toEqual(clean);
  });

  it("a restart where the last try may have pressed, and every stage's left", () => {
    const restart = restartJobWords({
      asked: [
        { framed: framedFromPerson("Book a cab for 6 am."), read: "turn" },
      ],
      told: [
        {
          framed: framedFromModel("Book a cab to the airport."),
          read: "start_task",
        },
      ],
      progress: browserProgressOf(cases.committedEvidence),
      toldThem: framedFromRecord("Found the cab page."),
      words: framedFromPerson("try again"),
    });
    expect(
      sentencesOf({
        kind: "browser",
        asked: restart.asked,
        told: restart.told,
        seeds: [
          "message/job.resume.browser",
          "message/job.resume.pressed-at",
          "message/job.resume.stage",
          "message/job.resume.stage-left",
          "message/stage.left.review-button",
          "message/job.resume.pick-up",
          "message/errand.restart.told",
          "message/errand.restart.carry-on",
        ],
        sentences: [
          "which needs their yes; nothing booked",
          "Carry on from there: check what is still open and finish it",
        ],
      })
    ).toEqual(clean);
    // Each stage's left, as its record keeps it, reads back as the seed that words it the same.
    const stages = [
      "search",
      "cart",
      "details",
      "review",
      "confirmed",
      "unconfirmed",
    ] as const;
    expect(
      stages.map((stage) =>
        leftOfStage({
          stage,
          what_is_left: prompts.text(`message/stage.left.${stage}`).text,
        })
      )
    ).toEqual(stages.map((stage) => ({ seed: `message/stage.left.${stage}` })));
    expect(
      leftOfStage({
        stage: "review",
        what_is_left:
          'only the final step, "Place order", which needs their yes; nothing booked',
      })
    ).toEqual({ button: "Place order" });
    expect(
      leftOfStage({ stage: "cart", what_is_left: "words of an older version" })
    ).toBeUndefined();
  });

  it("start_task's shopping, flight and money desk lines", () => {
    const asked = ownAsked({
      request: "I want a cot and a mattress.",
      words: framedFromPerson("I want a cot and a mattress."),
      vouchedHosts: [],
    }).pieces;
    const search = controlPlane.browser.flightSearch;
    const names =
      search === undefined
        ? undefined
        : { name: slotFromControlPlane(search.name), fallbacks: [] };
    expect(
      sentencesOf({
        kind: "shopping",
        asked,
        told: startedTold({
          kind: "shopping",
          assignment: framedFromModel("Find a cot."),
          parts: [framedFromModel("a cot"), framedFromModel("a mattress")],
        }),
        seeds: ["message/job.shopping.cover", "message/job.shopping.part"],
        sentences: ["Cover each of these, and compare them all in one card:"],
      })
    ).toEqual(clean);
    expect(
      sentencesOf({
        kind: "flight",
        asked,
        told: startedTold({
          kind: "flight",
          assignment: framedFromModel("Find flights to Goa."),
          flight: flightStartOf(names, search, "Flights to Goa"),
          listings: true,
        }),
        seeds: [
          "message/job.flight.how",
          "message/job.flight.open",
          "message/job.flight.closest",
          "message/job.flight.listed",
          "message/job.flight.step-two",
          "message/job.flight.step-three",
        ],
        sentences: [
          "How a flight search goes:",
          "1. Give run_browser one assignment: open Google Flights",
          "so they always get a card.",
          "3. Then finish_task: one claim naming your pick",
        ],
      })
    ).toEqual(clean);
    expect(
      sentencesOf({
        kind: "code",
        asked,
        told: withMoneyDeskLine(
          startedTold({
            kind: "code",
            assignment: framedFromModel("List the subscriptions."),
          }),
          moneyDeskPiece()
        ),
        seeds: ["message/job.money-desk"],
        sentences: ["Their money desk is on:"],
      })
    ).toEqual(clean);
  });
});

describe("code's own words in a routine are its seeds' fills (B2)", () => {
  it("the order follow-up and each reminder routine", () => {
    const routines = [
      [
        orderTrackTask("ord_7Hk2"),
        "message/routine-words.order-track",
        "If update is null, end with report_outcome no_update and say nothing.",
      ],
      [
        replyReminderTask(
          framedFromRecord("Priya"),
          framedFromRecord("Contract")
        ),
        "message/routine-words.reply-reminder",
        "Remind them to reply to",
      ],
      [
        reminderTask(cardReminderWhat({ title: "Call the bank.", label: "x" })),
        "message/routine-words.reminder",
        "Remind them:",
      ],
      [
        reminderTask(framedFromPerson("call mum")),
        "message/routine-words.reminder",
        "Remind them:",
      ],
      [
        reactionReminderOf("The dentist moved to 4 pm").task,
        "message/routine-words.reaction-reminder",
        "Remind them of what they reacted to:",
      ],
      [
        reactionReminderOf("").task,
        "message/routine-words.reaction-reminder-unnamed",
        "Remind them of what they reacted to: a message",
      ],
      [
        bookingReminderTask("bk_42:day-before"),
        "message/routine-words.booking-reminder",
        "booking-reminder bk_42:day-before",
      ],
      [
        dueTask(framedFromRecord("Rent"), "2026-12-01"),
        "message/routine-words.due",
        ": due 2026-12-01.",
      ],
    ] as const;
    expect(
      routines.map(([task, seed, sentence]) => routineOf(task, seed, sentence))
    ).toEqual(routines.map(() => clean));
  });

  it("an inbox card row's reminder, from the triage tool or a tap, is a seed's piece (SXS3-15; the merge, PRG297)", () => {
    // The triage tool's named leftover (PRG244) went with the merge: both callers hand
    // `rowReminderTask` the card's record of whom and what about.
    const who = framedFromRecord("Priya Sharma");
    const subject = framedFromRecord("Contract for Q1");
    expect(
      rowReminderTask({ who, subject, reply: true, count: 1 }).seed.id
    ).toBe("message/routine-words.reply-reminder");
    expect(
      rowReminderTask({ who, subject, reply: false, count: 1 }).seed.id
    ).toBe("message/routine-words.check-reminder");
    expect(
      rowReminderTask({ who, subject, reply: false, count: 3 }).seed.id
    ).toBe("message/routine-words.check-many-reminder");
  });
});
