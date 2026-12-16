/**
 * Every message a job's words or a routine's task make since registry batch 7b (decisions PRG237
 * to PRG244), built by the code that builds them over `job-words-cases.ts` and a few more, so the
 * walk reads each message seed the job's words use: each job's first worker message as the store
 * reads its row back, each routine's run message and report, and the resume notes, a stage's left
 * at every stage, the flight search with none named and with sites to try next, the pieces of a
 * job's words in every order, and a row's words from before the cutover. Since the registry
 * release's merge with v0.33.20 (PRG297) it also reads the words v0.33.20's rounds added, each a
 * message seed's: a worker's clock, a planned comparison's brief for each option, a plan's parts
 * kept going and told their other parts, a browser job's table listing, and a reminder to check a
 * row of the inbox card.
 */
import { tableListingsFor } from "@core/browser/domains";
import {
  framedAsData,
  framedFromModel,
  framedFromPerson,
  framedFromRecord,
  framedJoined,
} from "@core/control-plane/registry/framed";
import {
  slotFromClock,
  slotFromControlPlane,
  slotFromStore,
} from "@core/control-plane/registry/slot-text";
import { joinRegistered } from "@core/control-plane/registry/join";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { seedPiece, storedOf } from "@core/control-plane/registry/pieces";
import type { RegisteredText } from "@core/ports/registered-text";
import { remindWords } from "@core/living/inbox";
import { flightTold } from "@core/orchestration/job-kind";
import { workerKinds } from "@core/orchestration/kinds";
import { browserProgressOf, resumeNote } from "@core/orchestration/recovery";
import { routineTaskLines } from "@core/orchestration/routine";
import {
  bookingReminderTask,
  dueTask,
  orderTrackTask,
  reminderTask,
  reactionReminderTask,
  replyReminderTask,
  rowReminderTask,
} from "@core/orchestration/routine-words";
import { cancelJobWords } from "@core/money/subscriptions";
import { secondLookTold } from "@core/orchestration/second-look";
import type { ResearchGrid } from "@core/research/grid/plan";
import { nowLine, roughDate } from "@core/turn/timezone/clock";
import { offerJob, openOfferSchema } from "@core/turn/offer";
import { plantedWords } from "@tests/helpers/kept-words";
import * as cases from "./job-words-cases";

type Written = Parameters<typeof storedOf>[0];

/** A stage's record, as the browser keeps one, at a stage with what is left there. */
const stageRecord = (stage: string, left: string) => ({
  id: `stage-${stage}`,
  kind: "stage" as const,
  source: "browser_snapshot",
  text: JSON.stringify({
    stage,
    merchant: "shop.example",
    total: null,
    currency: null,
    what_is_left: left,
  }),
});

/** What `leftAt` writes at each stage, and a review's with its button, and an older version's. */
const stageLefts = [
  [
    "search",
    "choosing an option, their details and the final step; nothing booked",
  ],
  ["cart", "the checkout, their details and the final step; nothing bought"],
  [
    "details",
    "their details, then the review page and the final step; nothing booked",
  ],
  ["review", "only the final step, which needs their yes; nothing booked"],
  [
    "review",
    'only the final step, "Book now", which needs their yes; nothing booked',
  ],
  ["confirmed", "nothing; the site confirmed it"],
  [
    "unconfirmed",
    "checking on the site whether it went through, before anything is tried again",
  ],
  ["cart", "the checkout and the final step"],
] as const;

/** Their words, as a job keeps them. */
function theirs(words: string) {
  return [{ framed: framedFromPerson(words), read: "turn" }] as const;
}

/** A model's words, as a job keeps them. */
function model(words: string) {
  return [{ framed: framedFromModel(words), read: "start_task" }] as const;
}

export async function jobWordMessages(
  prompts: RegistryView
): Promise<readonly RegisteredText[]> {
  const { workerMessage } = await import("@agent/lib/orchestration/control");
  const { taskWordsOf } = await import("@db/services/tasks");
  const { routineTaskOf } = await import("@db/services/scheduled-agent-jobs");
  const { scheduledRunMessage } = await import("@agent/lib/schedules/dispatch");
  const { scheduledReportPrompt } = await import("@agent/lib/schedules/report");
  const { tripWorkbookWords } = await import("@agent/lib/trips/expenses");
  const { partsCarryingOn, restartJobWords } =
    await import("@agent/lib/errands/restart");
  const { startedTold, withMoneyDeskLine, followingUp, ownAsked } =
    await import("@agent/lib/orchestration/start");
  const { moneyDeskPiece } = await import("@agent/lib/money/place");
  const { chainLegWords } = await import("@agent/lib/errands/conductor");
  const { keptLegWords } = await import("@tests/helpers/chain-words");
  const { chainPlanSchema } = await import("@core/errands/plan");
  const { askedKinds, piecesOfKinds, piecesOfStored } =
    await import("@core/control-plane/registry/pieces");

  /** A job's first worker message, from its row as the store keeps it and reads it back. */
  const first = (
    asked: readonly Parameters<typeof storedOf>[0][number][],
    told: readonly Parameters<typeof storedOf>[0][number][],
    changes: readonly Parameters<typeof storedOf>[0][number][] = []
  ) => {
    const words = taskWordsOf({
      asked: storedOf(asked),
      told: storedOf(told),
      changes: storedOf(changes),
    });
    if (words === undefined) throw new Error("A row did not read back.");
    return workerMessage(
      prompts,
      {
        ...words,
        kind: "browser",
        budgetMicros: workerKinds.browser.budgetMicros,
        spentMicros: 0,
        stepLimit: workerKinds.browser.stepLimit,
        stepsUsed: 0,
      },
      cases.stepMarginMicros
    );
  };
  /**
   * A worker's first message of its own kind, from its row as the store keeps it and reads it back,
   * with what `startWorker` hands beside it: a plan's part's note, and their clock and needs.
   */
  const firstAs = (
    kind: "research" | "browser",
    asked: readonly Parameters<typeof storedOf>[0][number][],
    told: readonly Parameters<typeof storedOf>[0][number][],
    siblings?: RegisteredText,
    person?: {
      readonly clock?: RegisteredText | undefined;
      readonly needs?: RegisteredText | undefined;
      readonly accounts?: RegisteredText | undefined;
      readonly brief?: RegisteredText | undefined;
      readonly analysis?: RegisteredText | undefined;
      readonly plan?: RegisteredText | undefined;
      readonly kept?: RegisteredText | undefined;
    }
  ) => {
    const words = taskWordsOf({
      asked: storedOf(asked),
      told: storedOf(told),
      changes: storedOf([]),
    });
    if (words === undefined) throw new Error("A row did not read back.");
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
      cases.stepMarginMicros,
      undefined,
      siblings,
      person
    );
  };
  const messages: RegisteredText[] = [];

  // The offer's yes, with what the card showed of a pick and with nothing shown.
  for (const given of cases.offerCases) {
    for (const shown of [true, false]) {
      const offer = openOfferSchema.parse(given.offer);
      const made = offerJob(
        shown
          ? offer
          : {
              ...offer,
              picks: offer.picks.map(({ number, title, site, link }) => ({
                number,
                title,
                site,
                link,
              })),
            },
        given.number
      );
      if (made) messages.push(first(made.asked, made.told));
    }
  }
  // A cancel, a second look and a trip's workbook in a market that files GST and one that does not.
  const cancel = cancelJobWords({
    title: framedFromRecord("Netflix"),
    site: framedFromRecord("netflix.com"),
  });
  messages.push(
    first(cancel.asked, cancel.told),
    first(
      theirs("When does the visa office open?"),
      secondLookTold(framedAsData(framedFromRecord('[{"id":"p1"}]')))
    )
  );
  for (const given of cases.tripCases) {
    const made = tripWorkbookWords({
      title: framedFromRecord(given.trip.title),
      startsAt: given.trip.startsAt,
      endsAt: given.trip.endsAt,
      pictures: given.pictures.map((picture) => ({
        title: framedFromRecord(picture.title),
        id: picture.id,
      })),
      currency: given.currency,
    });
    messages.push(first(made.asked, made.told));
  }
  // Every chain leg, worded from its row's words as the store reads them back (R2).
  for (const given of cases.legCases) {
    const [step] = chainPlanSchema.parse({
      label: "A case",
      steps: [given.spec],
    }).steps;
    if (step?.kind !== "job" && step?.kind !== "make") continue;
    const read = keptLegWords(
      chainPlanSchema.parse({ label: given.planLabel, steps: [given.spec] }),
      1,
      given.chainRequest
    );
    const made = chainLegWords({
      spec: step,
      stepLabel: read.stepLabel,
      worker: given.spec.kind === "job" ? given.spec.worker : "research",
      leg: given.leg,
      carry: given.carry === null ? null : framedFromRecord(given.carry),
      found: given.sources.map((data) => framedFromRecord(data)),
      request: read.request,
      planLabel: read.planLabel,
      assignment: read.told,
    });
    messages.push(first(made.asked, made.told));
  }
  // start_task's lines: a shopping fold, a flight with no search named, one with sites to try
  // next, a code job's money desk, a follow-up and a change.
  const flightNames = {
    name: slotFromControlPlane("Google Flights"),
    address: "https://www.google.com/travel/flights",
    fallbacks: [
      {
        name: slotFromControlPlane("A second search"),
        address: "https://second.example/flights",
      },
      {
        name: slotFromControlPlane("A third search"),
        address: "https://third.example/flights",
      },
    ],
  };
  messages.push(
    first(
      theirs("A cot and a mattress."),
      startedTold({
        kind: "shopping",
        assignment: framedFromModel("Find a cot."),
        parts: [framedFromModel("a cot"), framedFromModel("a mattress")],
      })
    ),
    first(
      theirs("Flights to Goa."),
      flightTold(model("Find flights to Goa."), undefined, { listings: true })
    ),
    first(
      theirs("Flights to Goa."),
      flightTold(model("Find flights to Goa."), flightNames)
    ),
    first(
      theirs("What am I paying for?"),
      withMoneyDeskLine(model("List the subscriptions."), moneyDeskPiece())
    )
  );
  const followed = followingUp(
    ownAsked({
      request: "Make it North Goa.",
      words: framedFromPerson("Make it North Goa."),
      vouchedHosts: [],
    }),
    {
      request: "A hotel in Goa.",
      vouchedHosts: [],
      asked: theirs("A hotel in Goa."),
    }
  );
  messages.push(
    first(followed.pieces, model("Find hotels in North Goa."), [
      { framed: framedFromPerson("only near the beach") },
    ])
  );
  // A code job's own lines after the model's words (PRG303): what it continues, with our mark, the
  // earlier file it is about, or word that it is gone or could not be looked for, and the handle a
  // locked file's password is sealed under, each a seed's piece in its own place.
  const { earlierFileGoneLine, earlierFileUnsureLine } =
    await import("@agent/lib/compute/workspace/earlier");
  messages.push(
    first(theirs("Add October to the chart."), [
      ...model("Add October to the chart."),
      {
        seed: seedPiece("message/job.code-continues", {
          task: "00000000-0000-4000-8000-0000000000a7",
          handle: 3,
          label: framedFromRecord("Card fees by month"),
        }),
        joined: "\n\n",
      },
      {
        seed: seedPiece("message/job.earlier-file", {
          ref: `ws_${"0".repeat(32)}`,
          kind: "a PDF",
        }),
        joined: "\n\n",
      },
      {
        seed: seedPiece("message/job.sealed-password", {
          handle: slotFromStore("sealed-v1.aaaa.bbbb.cccc"),
        }),
        joined: "\n\n",
      },
    ]),
    first(theirs("Total that statement."), [
      ...model("Total the statement they sent earlier."),
      earlierFileGoneLine(),
    ]),
    first(theirs("Total that statement."), [
      ...model("Total the statement they sent earlier."),
      earlierFileUnsureLine(),
    ])
  );
  // Their standing needs, each a seed's line by its tag, their saved words framed (PRG307).
  const { standingNeedsWords } =
    await import("@agent/lib/orchestration/control");
  const needs = standingNeedsWords(
    prompts,
    [
      {
        kind: "family_day",
        day: "2026-12-14",
        words: "sister Meera's birthday",
      } as const,
      { kind: "health", words: "has a severe peanut allergy" } as const,
      { kind: "need", need: "diet", words: "is vegetarian" } as const,
    ].map((line) => ({ line, words: framedFromRecord(line.words) }))
  );
  if (needs === undefined) throw new Error("No needs were worded.");
  const forDinner = taskWordsOf({
    asked: storedOf(theirs("Dinner tomorrow.")),
    told: storedOf(model("Find a place for dinner tomorrow.")),
    changes: storedOf([]),
  });
  if (forDinner === undefined) throw new Error("A row did not read back.");
  messages.push(
    workerMessage(
      prompts,
      {
        ...forDinner,
        kind: "research",
        budgetMicros: workerKinds.research.budgetMicros,
        spentMicros: 0,
        stepLimit: workerKinds.research.stepLimit,
        stepsUsed: 0,
      },
      cases.stepMarginMicros,
      undefined,
      undefined,
      { needs }
    )
  );
  // What a job is told with our sentence first and a model's words after it.
  messages.push(
    first(theirs("Cancel it."), [
      { seed: seedPiece("message/job.money-desk") },
      { framed: framedFromModel("And list what it was."), joined: "\n" },
    ])
  );
  // A restart that may have pressed, which stores the resume note's pieces.
  const restart = restartJobWords({
    asked: theirs("Book a cab for 6 am."),
    told: model("Book a cab to the airport."),
    progress: browserProgressOf(cases.committedEvidence),
    toldThem: framedFromRecord("Found the cab page."),
    words: framedFromPerson("try again"),
  });
  messages.push(first(restart.asked, restart.told));
  // The words v0.33.20's rounds added to what a worker is told, each a seed's since the registry
  // release's merge (PRG297), so the walk reads every message seed the merge made. Their clock
  // (SXS2-P1-5): `workerContextOf` is the worker's own, and reads their zone and their memory from
  // a database the walk has none of, so its two lines are made here as it makes them, the clock's
  // own rendering as slot text, and go beside their needs as `startWorker` hands them.
  const at = cases.scheduledFor.getTime();
  messages.push(
    firstAs(
      "research",
      theirs("Dinner tomorrow."),
      model("Find a place for dinner tomorrow."),
      undefined,
      {
        clock: prompts.text("message/worker.clock", {
          now: slotFromClock(nowLine(at, "Asia/Kolkata")),
        }),
        needs,
      }
    ),
    firstAs(
      "research",
      theirs("Dinner tomorrow."),
      model("Find a place for dinner tomorrow."),
      undefined,
      {
        clock: prompts.text("message/worker.clock-unknown", {
          day: slotFromClock(roughDate(at)),
        }),
      }
    )
  );
  // The fundamental-limits round's lines (OWN7 to OWN9, OWN37): which of their accounts holds what,
  // an Outlook held through the connection they made, one whose sign-in lapsed and their market's
  // country, joined by a space; our reading of what they asked; and an analysis's sources.
  // `workerContextOf` reads them from rows and the plane the walk has none of, so they are made
  // here as it makes them, each trusted slot from its own source.
  messages.push(
    firstAs(
      "research",
      theirs("Who have I not messaged in a while?"),
      model("Rank who went quiet, from their own mail."),
      undefined,
      {
        accounts: joinRegistered(
          [
            prompts.text("message/worker.accounts", {
              mail: "Outlook",
              calendar: "Outlook calendar",
              contacts: "nothing they connected",
              files: "nothing they connected",
            }),
            prompts.text("message/worker.accounts-held"),
            prompts.text("message/worker.accounts-lapsed", {
              lapsed: slotFromStore("Gmail"),
            }),
            prompts.text("message/worker.market", {
              country: slotFromControlPlane("Australia"),
            }),
          ],
          " "
        ),
        brief: prompts.text("message/worker.brief", {
          brief: slotFromStore(
            JSON.stringify({ answer: "ranked", depth: "analysis" })
          ),
        }),
        analysis: prompts.text("message/worker.analysis"),
      }
    )
  );
  // A strategy or a plan's note and what they keep with us about their work, each line framed as
  // our record's (OWN46, OWN47). `workerContextOf` reads their memory from a database the walk has
  // none of, so the lines are worded here as `keptWords` words them.
  const { keptWords } = await import("@agent/lib/orchestration/control");
  messages.push(
    firstAs(
      "research",
      theirs("How do we find our first testers?"),
      model("Plan the outreach for their product."),
      undefined,
      {
        brief: prompts.text("message/worker.brief", {
          brief: slotFromStore(
            JSON.stringify({ answer: "plan", depth: "analysis" })
          ),
        }),
        analysis: prompts.text("message/worker.analysis"),
        plan: prompts.text("message/worker.plan"),
        kept: keptWords(prompts, [
          framedFromRecord("runs a booking tool for dog groomers"),
        ]),
      }
    )
  );
  // Each option's brief of a planned comparison, as `partBriefs` makes it for its own worker
  // (SXSY2-2): our mark of its cells, the registry's words for what it does, then its option, its
  // items and the whole job, each a model's words. Its parts have no kinds of their own, so no
  // part's note goes with them.
  const { partBriefs } = await import("@agent/lib/research/comparison");
  const grid: ResearchGrid = {
    options: ["Granola", "Otter", "Fireflies"],
    items: [
      { name: "Pricing per seat", columns: [] },
      { name: "Integrations", columns: ["Slack", "HubSpot"] },
    ],
  };
  for (const brief of partBriefs(
    grid,
    model("Compare the three notetakers.")
  )) {
    messages.push(
      firstAs(
        "research",
        theirs("Compare Granola, Otter and Fireflies for a 10-person startup."),
        brief
      )
    );
  }
  // A plan's parts of two kinds kept going (SXS2-P3b-7): each part's own words, then the line to do
  // its part again and hand all of it back, then what the last try told them, as `partsCarryingOn`
  // makes them for the parts' rows, which share the restart's asked words. A part of one plan of
  // kinds is told its other parts by their labels, as its errand's steps keep them (SXS2-P3b-1):
  // `planPartNoteOf` is the siblings' own, and reads them from a database the walk has none of, so
  // its line is made here as it makes it, and goes where `startWorker` hands it.
  const toldThem = framedFromRecord("Found two vets open late in Indiranagar.");
  const keptGoing = restartJobWords({
    asked: theirs("Find a vet open late and book its earliest slot."),
    told: model("Find a vet open late near Indiranagar, then book a slot."),
    progress: undefined,
    toldThem,
    words: framedFromPerson("keep going"),
  });
  const planParts = [
    ["research", "the vets open late", "Find vets open late near Indiranagar."],
    ["browser", "the earliest slot", "Book the earliest slot at one of them."],
  ] as const;
  const carried = partsCarryingOn(
    planParts.map(([, , words]) => model(words)),
    toldThem
  );
  for (const [place, [kind]] of planParts.entries()) {
    const told = carried[place];
    const [other, ...more] = planParts
      .filter((_, each) => each !== place)
      .map(([, label]) => framedFromRecord(label));
    if (told === undefined || other === undefined) {
      throw new Error("A plan's part was not carried on.");
    }
    messages.push(
      firstAs(
        kind,
        keptGoing.asked,
        told,
        prompts.text("message/job.plan-part", {
          others: framedJoined([other, ...more], "; "),
        })
      )
    );
  }
  // A browser job in a market whose file lists a table site the browser may open (C3): the line
  // after what it is told, the site the control plane's own, as `withTableListings` joins it on.
  // That is start_task's own and reads the turn's plane, so it is joined here as it joins it.
  const { default: plane } = await import("@config/control-plane");
  const [site] = tableListingsFor(plane.browser, "in");
  if (site === undefined) throw new Error("No market lists a table site.");
  messages.push(
    first(theirs("A table for four tonight."), [
      ...model("Book a table for four at 8 tonight in Indiranagar."),
      {
        seed: seedPiece("message/job.table-listings", {
          sites: slotFromControlPlane(site),
        }),
        joined: "\n\n",
      },
    ])
  );
  // A job kept before the cutover, its words read back as legacy pieces.
  const legacy = taskWordsOf({
    asked: plantedWords([{ legacy: "Find a dentist." }]),
    told: plantedWords([{ legacy: "Find dentists near Indiranagar." }]),
    changes: plantedWords([{ legacy: "only walk-ins" }]),
  });
  if (legacy !== undefined) {
    messages.push(
      workerMessage(
        prompts,
        {
          ...legacy,
          kind: "research",
          budgetMicros: workerKinds.research.budgetMicros,
          spentMicros: 0,
          stepLimit: workerKinds.research.stepLimit,
          stepsUsed: 0,
        },
        cases.stepMarginMicros
      )
    );
  }
  // A resume note at every stage's left.
  for (const [stage, left] of stageLefts) {
    messages.push(
      resumeNote(prompts, browserProgressOf([stageRecord(stage, left)]))
    );
  }
  // A reminder from a row of their inbox card that nobody can be answered on, of one mail and of
  // several, to check it as `remindWords` says to them, whom and what about as the card's row keeps
  // them (SXS3-15; the merge, PRG297), as the triage tool and the card's button set it.
  const checkRows = [undefined, 9].map((threads) => {
    const row = {
      who: "Code Host",
      subject: "[acme/app] Security scans failed",
      flagged: false,
      notice: true,
      threads,
    };
    const words = remindWords(row);
    return rowReminderTask({
      who: framedFromRecord(row.who),
      subject: framedFromRecord(row.subject),
      reply: words.reply,
      count: words.count,
    });
  });
  // Every routine of ours, a model's, and one kept before the cutover, run and reported.
  const tasks: readonly Written[number][] = [
    orderTrackTask(cases.routineInputs.order),
    replyReminderTask(framedFromRecord("Priya"), framedFromRecord("Contract")),
    ...checkRows,
    reminderTask(framedFromPerson("call mum")),
    reactionReminderTask(framedFromRecord("The dentist moved to 4 pm")),
    reactionReminderTask(undefined),
    bookingReminderTask(cases.routineInputs.bookingKey),
    dueTask(framedFromRecord("Rent"), "2026-12-01"),
    { framed: framedFromModel(cases.routineInputs.model) },
  ];
  const kept = [
    ...tasks.map((task) => routineTaskOf({ task: storedOf([task]) })),
    ...(piecesOfStored(
      plantedWords([{ legacy: "Tell me the rate each morning." }])
    ) ?? []),
  ];
  for (const read of kept) {
    const [task] =
      read === undefined ? [] : (piecesOfKinds([read], askedKinds) ?? []);
    if (task === undefined) continue;
    messages.push(
      scheduledRunMessage(
        prompts,
        routineTaskLines(prompts, {
          task,
          state: framedFromRecord(cases.keptState),
          remembers: true,
        }),
        cases.scheduledFor
      ),
      scheduledReportPrompt(prompts, {
        task,
        run: {
          pendingInputRequests: [],
          scheduledFor: cases.scheduledFor,
          id: "00000000-0000-4000-8000-0000000000d1",
          outcome: null,
        },
      })
    );
  }
  return messages;
}
