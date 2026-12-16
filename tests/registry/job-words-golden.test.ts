/**
 * Registry batch 7b, lane B's B3 (the design's 3.3, and its risk "byte drift"; decisions PRG237 to
 * PRG244): every kind of job our code starts, built again from the same cases through the code that
 * now writes its words by their pieces, kept as its row keeps them and read back by the store's own
 * reader, is the same, byte for byte, as what ce0ef94e's code wrote: its first worker message, and
 * the request and assignment its row keeps for the judge. So is every routine's stored prompt, task
 * lines and run message. The before file was recorded once on a clone of ce0ef94e
 * (`golden/job-words.before.json`), from the cases in `job-words-cases.ts`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

/** What ce0ef94e's code wrote, read through its own shape. */
const golden = z
  .strictObject({
    recordedFrom: z.literal("ce0ef94e"),
    jobs: z.record(
      z.string(),
      z.strictObject({
        request: z.string(),
        assignment: z.string(),
        workers: z.array(z.string()),
      })
    ),
    routines: z.record(
      z.string(),
      z.strictObject({
        prompt: z.string(),
        opening: z.string(),
        task: z.array(z.string()),
        run: z.string(),
      })
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("golden/job-words.before.json", import.meta.url),
        "utf8"
      )
    )
  );

const { seedPrompts: prompts } = await import("@tests/helpers/prompts");
const cases = await import("./job-words-cases");
const { framedAsData, framedFromModel, framedFromPerson, framedFromRecord } =
  await import("@core/control-plane/registry/framed");
const { askedKinds, piecesOfKinds, storedOf } =
  await import("@core/control-plane/registry/pieces");
const { piecesText } = await import("@core/orchestration/job-words");
const { workerKinds } = await import("@core/orchestration/kinds");
const { shareOfBudget } = await import("@core/orchestration/limits");
const controlPlane = (await import("@config/control-plane")).default;
const { workerMessage } = await import("@agent/lib/orchestration/control");
const {
  flightStartOf,
  followingUp,
  ownAsked,
  partTold,
  startedTold,
  withMoneyDeskLine,
  withoutSealed,
} = await import("@agent/lib/orchestration/start");
const { moneyDeskPiece } = await import("@agent/lib/money/place");
const { offerJob, openOfferSchema } = await import("@core/turn/offer");
const { chainPlanSchema } = await import("@core/errands/plan");
const { slotFromControlPlane } =
  await import("@core/control-plane/registry/slot-text");
const { cancelJobWords } = await import("@core/money/subscriptions");
const { secondLookTold } = await import("@core/orchestration/second-look");
const { tripWorkbookWords } = await import("@agent/lib/trips/expenses");
const { chainLegWords } = await import("@agent/lib/errands/conductor");
const { keptLegWords } = await import("@tests/helpers/chain-words");
const { cardReminderWhat, rowJobWords } =
  await import("@agent/lib/messaging/action-cards");
const { restartJobWords } = await import("@agent/lib/errands/restart");
const { browserProgressOf } = await import("@core/orchestration/recovery");
const { appErrandTaskLines, routineTaskLines } =
  await import("@core/orchestration/routine");
const { bookingReminderTask, orderTrackTask, reminderTask, replyReminderTask } =
  await import("@core/orchestration/routine-words");
const { reactionReminderOf } = await import("@agent/lib/messaging/shortcuts");
const { scheduledRunMessage } = await import("@agent/lib/schedules/dispatch");
const { routineTaskOf } = await import("@db/services/scheduled-agent-jobs");
const { taskWordsOf } = await import("@db/services/tasks");
const { mintScreened } = await import("@core/content-screen/outside");
const { slotFromStore } =
  await import("@core/control-plane/registry/slot-text");

/** Hosts none of these vouched for. */
const noHosts: readonly string[] = [];

/** The flight search's names as the control plane names them, as start_task makes them. */
const flightSearch = controlPlane.browser.flightSearch;
const flightNames =
  flightSearch === undefined
    ? undefined
    : {
        name: slotFromControlPlane(flightSearch.name),
        fallbacks:
          flightSearch.fallbacks?.map((other) => ({
            name: slotFromControlPlane(other.name),
            address: other.address,
          })) ?? [],
      };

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

type Kind = keyof typeof workerKinds;
type Written = Parameters<typeof storedOf>[0];

/** A job's words as its row keeps them, read back by the store's reader, as a worker starts. */
function readBack(asked: Written, told: Written, changes: Written = []) {
  const words = taskWordsOf({
    asked: storedOf(asked),
    told: storedOf(told),
    changes: storedOf(changes),
  });
  if (words === undefined)
    throw new Error("The row's words did not read back.");
  return words;
}

/** The first worker message of a job of this kind, from the row it would keep. */
function firstMessage(
  kind: Kind,
  asked: Written,
  told: Written,
  budgetMicros: number = workerKinds[kind].budgetMicros,
  changes: Written = []
) {
  return workerMessage(
    prompts,
    {
      ...readBack(asked, told, changes),
      kind,
      budgetMicros,
      spentMicros: 0,
      stepLimit: workerKinds[kind].stepLimit,
      stepsUsed: 0,
    },
    cases.stepMarginMicros
  ).text;
}

/** The person's words of a turn, as the start reads them. */
const theirs = (request: string) => ({
  request,
  words: framedFromPerson(request),
  vouchedHosts: noHosts,
});

/** A job's words as built now, beside what ce0ef94e wrote, by the case's name. */
const asBuilt = (
  name: string,
  built: {
    readonly request: string;
    readonly assignment: string;
    readonly workers: readonly string[];
  }
) => ({ name, ...built });
const asBefore = (name: string) => ({ name, ...golden.jobs[name] });

describe("the job's words, against what ce0ef94e wrote (B3)", () => {
  it("was recorded on ce0ef94e, and every case has its job here", () => {
    expect(Object.keys(golden.jobs)).toHaveLength(28);
    expect(Object.keys(golden.routines)).toHaveLength(31);
  });

  it("start_task's jobs of every kind, with the lines our code adds", () => {
    for (const given of cases.modelJobCases) {
      const assignment = framedFromModel(given.assignment);
      const parts = given.parts?.map((part) => framedFromModel(part));
      const started = startedTold({
        kind: given.kind,
        assignment,
        parts,
        flight:
          given.kind === "flight"
            ? flightStartOf(flightNames, flightSearch, given.request)
            : undefined,
        listings: given.listings === true,
      });
      const told =
        given.kind === "code"
          ? withMoneyDeskLine(
              started,
              given.moneyDesk === true ? moneyDeskPiece() : undefined
            )
          : started;
      const asked = ownAsked(theirs(given.request)).pieces;
      const ownParts =
        given.kind === "shopping" || given.kind === "flight"
          ? undefined
          : parts?.map(partTold);
      const total =
        workerKinds[given.kind].budgetMicros *
        Math.max(1, ownParts?.length ?? 1);
      expect(
        asBuilt(`start ${given.name}`, {
          request: piecesText(prompts, asked),
          assignment: piecesText(prompts, told),
          workers:
            ownParts === undefined || ownParts.length === 0
              ? [firstMessage(given.kind, asked, told, total)]
              : ownParts.map((part) =>
                  firstMessage(
                    given.kind,
                    asked,
                    part,
                    shareOfBudget(total, ownParts.length)
                  )
                ),
        })
      ).toEqual(asBefore(`start ${given.name}`));
    }
  });

  it("a follow-up, a sealed password and a change before it ran", () => {
    const followed = followingUp(
      ownAsked(theirs(cases.followUpCase.own.request)),
      {
        request: cases.followUpCase.earlier.request,
        vouchedHosts: [],
        asked: [
          {
            framed: framedFromPerson(cases.followUpCase.earlier.request),
            read: "turn",
          },
        ],
      }
    );
    const followTold = [
      {
        framed: framedFromModel(cases.followUpCase.assignment),
        read: "start_task",
      },
    ] as const;
    expect(
      asBuilt("start a follow-up", {
        request: piecesText(prompts, followed.pieces),
        assignment: piecesText(prompts, followTold),
        workers: [firstMessage("research", followed.pieces, followTold)],
      })
    ).toEqual(asBefore("start a follow-up"));
    const sealed = ownAsked(
      withoutSealed(theirs(cases.sealedCase.request), cases.sealedCase.sealed)
    );
    const sealedTold = [
      {
        framed: framedFromModel(cases.sealedCase.assignment),
        read: "start_task",
      },
    ] as const;
    expect(
      asBuilt("start with a sealed password", {
        request: piecesText(prompts, sealed.pieces),
        assignment: piecesText(prompts, sealedTold),
        workers: [firstMessage("code", sealed.pieces, sealedTold)],
      })
    ).toEqual(asBefore("start with a sealed password"));
    // A change kept as `addTaskChange` keeps it: on what they asked, after a new line, and as a
    // change of its own.
    const change = framedFromPerson(cases.changedCase.change);
    const changedAsked = [
      ...ownAsked(theirs(cases.changedCase.request)).pieces,
      { framed: change, joined: "\n" },
    ] as const;
    const changedTold = [
      {
        framed: framedFromModel(cases.changedCase.assignment),
        read: "start_task",
      },
    ] as const;
    expect(
      asBuilt("start, then a change before it ran", {
        request: piecesText(prompts, changedAsked),
        assignment: piecesText(prompts, changedTold),
        workers: [
          firstMessage(
            "research",
            changedAsked,
            changedTold,
            workerKinds.research.budgetMicros,
            [{ framed: change }]
          ),
        ],
      })
    ).toEqual(asBefore("start, then a change before it ran"));
  });

  it("the yes to a card's pick, a cancel and a second look", () => {
    for (const given of cases.offerCases) {
      const made = offerJob(openOfferSchema.parse(given.offer), given.number);
      if (!made) throw new Error("No job for the offer.");
      const kind = given.offer.kind === "flight" ? "flight" : "browser";
      expect(
        asBuilt(`offer yes ${given.name}`, {
          request: piecesText(prompts, made.asked),
          assignment: piecesText(prompts, made.told),
          workers: [firstMessage(kind, made.asked, made.told)],
        })
      ).toEqual(asBefore(`offer yes ${given.name}`));
    }
    const cancel = cancelJobWords({
      title: framedFromRecord(cases.cancelCase.title),
      site: framedFromRecord(cases.cancelCase.site),
    });
    expect(
      asBuilt("cancel a subscription", {
        request: piecesText(prompts, cancel.asked),
        assignment: piecesText(prompts, cancel.told),
        workers: [firstMessage("browser", cancel.asked, cancel.told)],
      })
    ).toEqual(asBefore("cancel a subscription"));
    const lookAsked = [
      { framed: framedFromPerson(cases.secondLookCase.request), read: "turn" },
    ] as const;
    const lookTold = secondLookTold(
      framedAsData(
        framedFromRecord(
          JSON.stringify(
            cases.secondLookCase.points.map(({ id, kind, said, sources }) => ({
              id,
              kind,
              said,
              sources,
            }))
          )
        )
      )
    );
    expect(
      asBuilt("second look", {
        request: piecesText(prompts, lookAsked),
        assignment: piecesText(prompts, lookTold),
        workers: [
          workerMessage(
            prompts,
            {
              ...readBack(lookAsked, lookTold),
              kind: "research",
              budgetMicros: 60_000,
              spentMicros: 0,
              stepLimit: 6,
              stepsUsed: 0,
            },
            cases.stepMarginMicros
          ).text,
        ],
      })
    ).toEqual(asBefore("second look"));
  });

  it("a trip's workbook, a chain's legs and an action card's rows", () => {
    for (const [index, given] of cases.tripCases.entries()) {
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
      expect(
        asBuilt(`trip workbook ${String(index + 1)}`, {
          request: piecesText(prompts, made.asked),
          assignment: piecesText(prompts, made.told),
          workers: [firstMessage("code", made.asked, made.told)],
        })
      ).toEqual(asBefore(`trip workbook ${String(index + 1)}`));
    }
    for (const given of cases.legCases) {
      const worker = given.spec.kind === "job" ? given.spec.worker : "research";
      // Worded from the chain's row as its store keeps and reads it back, as the conductor words
      // a leg since the cold check on batch 7b's fixes (R2): the same words, byte for byte.
      const read = keptLegWords(
        chainPlanSchema.parse({ label: given.planLabel, steps: [given.spec] }),
        1,
        given.chainRequest
      );
      const made = chainLegWords({
        spec: stepOf(given.spec),
        stepLabel: read.stepLabel,
        worker,
        leg: given.leg,
        carry: given.carry === null ? null : framedFromRecord(given.carry),
        found: given.sources.map((data) => framedFromRecord(data)),
        request: read.request,
        planLabel: read.planLabel,
        assignment: read.told,
      });
      expect(
        asBuilt(`chain leg, ${given.name}`, {
          request: piecesText(prompts, made.asked),
          assignment: piecesText(prompts, made.told),
          workers: [firstMessage(worker, made.asked, made.told)],
        })
      ).toEqual(asBefore(`chain leg, ${given.name}`));
    }
    for (const [index, given] of cases.rowJobCases.entries()) {
      const words = [{ framed: rowJobWords(given), read: "card" }] as const;
      expect(
        asBuilt(`action card row ${String(index + 1)}`, {
          request: piecesText(prompts, words),
          assignment: piecesText(prompts, words),
          workers: [firstMessage("research", words, words)],
        })
      ).toEqual(asBefore(`action card row ${String(index + 1)}`));
    }
  });

  it("an errand started again, kept going or from the start", () => {
    for (const given of cases.restartCases) {
      const made = restartJobWords({
        asked: [{ framed: framedFromPerson(given.plan.request), read: "turn" }],
        told: [
          {
            framed: framedFromModel(given.plan.assignment),
            read: "start_task",
          },
        ],
        progress: given.committed
          ? browserProgressOf(cases.committedEvidence)
          : undefined,
        toldThem: "told" in given ? framedFromRecord(given.told) : undefined,
        words: "words" in given ? framedFromPerson(given.words) : undefined,
      });
      const kind = given.committed ? "browser" : "research";
      expect(
        asBuilt(`restart, ${given.name}`, {
          request: piecesText(prompts, made.asked),
          assignment: piecesText(prompts, made.told),
          workers: [firstMessage(kind, made.asked, made.told)],
        })
      ).toEqual(asBefore(`restart, ${given.name}`));
    }
  });

  it("every routine's prompt, task lines and run message", () => {
    const inputs = cases.routineInputs;
    const reaction = reactionReminderOf(inputs.reaction);
    const tasks = [
      ["order follow-up", orderTrackTask(inputs.order)],
      [
        "triage reply reminder",
        replyReminderTask(
          framedFromRecord(inputs.reply.who),
          framedFromRecord(inputs.reply.subject)
        ),
      ],
      [
        "work card reply reminder",
        replyReminderTask(
          framedFromRecord(inputs.reply.who),
          framedFromRecord(inputs.reply.subject)
        ),
      ],
      ["action card reminder", reminderTask(cardReminderWhat(inputs.card))],
      ["plain reminder", reminderTask(framedFromPerson(inputs.plain))],
      ["reaction reminder", reaction.task],
      ["reaction reminder with no words", reactionReminderOf("").task],
      ["booking reminder", bookingReminderTask(inputs.bookingKey)],
      [
        "chain reminder",
        { framed: framedFromModel(inputs.chainReminder), read: "plan" },
      ],
      [
        "a model's routine",
        { framed: framedFromModel(inputs.model), read: "schedules-create" },
      ],
    ] as const;
    expect(reaction.words).toBe(
      "The dentist moved to 4 pm on Thursday, bring the X-rays"
    );
    for (const [name, written] of tasks) {
      const stored = storedOf([written]);
      for (const [variant, state, remembers] of [
        ["", null, true],
        [", with what the last run kept", cases.keptState, true],
        [", on the framework's channel", cases.keptState, false],
      ] as const) {
        // Read back as the dispatcher reads it: one piece of theirs, a model's or ours.
        const read = routineTaskOf({ task: stored });
        const [task] =
          read === undefined ? [] : (piecesOfKinds([read], askedKinds) ?? []);
        if (task === undefined) throw new Error(`${name}: no task read back.`);
        const lines = routineTaskLines(prompts, {
          task,
          state: state === null ? null : framedFromRecord(state),
          remembers,
        });
        expect({
          name: `${name}${variant}`,
          prompt: piecesText(prompts, [written]),
          opening: lines.opening.text,
          task: lines.task.map((line) => line.text),
          run: scheduledRunMessage(prompts, lines, cases.scheduledFor).text,
        }).toEqual({
          name: `${name}${variant}`,
          ...golden.routines[`${name}${variant}`],
        });
      }
    }
    const words = mintScreened({
      value: "Every Friday, send me the week's open invoices.",
      verdict: "clean",
      source: "tool_result",
      note: undefined,
    });
    const lines = appErrandTaskLines(prompts, {
      app: slotFromStore("tasks.example.com"),
      words,
    });
    const before = golden.routines["an app's errand"];
    expect(lines.opening.text).toBe(before?.opening);
    expect(lines.task.map((line) => line.text)).toEqual(before?.task);
    expect(scheduledRunMessage(prompts, lines, cases.scheduledFor).text).toBe(
      before?.run
    );
  });
});
