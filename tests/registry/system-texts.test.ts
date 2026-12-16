/**
 * Registry batch 2's golden test (design 5.3, 8): every system text, judge text and reader rule
 * that moved into `config/prompts/system/` reaches the model byte for byte as the literal it
 * replaced. The two fixtures were written from the code before the swap, at fb6330cd: the core
 * builders' system parts called with fixed inputs (`system-texts.before.json`, every combination
 * of the fan-in composer's switches), and the agent's own lines evaluated from their old source
 * (`system-texts.agent.before.json`). Neither is ever regenerated from the new code.
 */
import {
  slotFromClock,
  slotFromPerson,
  slotFromStore,
} from "@core/control-plane/registry/slot-text";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { guardedReplyMessages } from "@core/abuse/reply";
import { filingMessages } from "@core/agent-mail/filing";
import { finePrintInput } from "@core/commerce/fine-print";
import { joinRegistered } from "@core/control-plane/registry/join";
import {
  claimInput,
  coverageInput,
  doneInput,
  namesSourceInput,
  steersInput,
} from "@core/judge/questions";
import { notesPrompt } from "@core/media/recording";
import { mergeMessages } from "@core/memory/consolidate";
import { momentNoteMessages } from "@core/memory/moments";
import { openLoopMessages } from "@core/memory/open-loops";
import { chaserMessages } from "@core/monitors/chase";
import { composeMessages, pickMessages } from "@core/orchestration/fan-in";
import type { WorkerClaim } from "@core/orchestration/report";
import type { LlmMessage } from "@core/ports/llm";
import { isRegistered } from "@core/ports/registered-text";
import { relevanceInput } from "@core/research/relevance";
import { receiptMessages } from "@core/trips/expenses";
import { itineraryMessages } from "@core/trips/ticket";
import { promptSeeds } from "@config/prompts/seeds";
import { fixtureText } from "@tests/helpers/registered-text";
import { seedPrompts } from "@tests/helpers/prompts";

const styleNoteSchema = z.object({
  greeting: z.string().optional(),
  signOff: z.string().optional(),
  medianWords: z.number().optional(),
  exclamations: z.enum(["never", "sometimes", "often"]),
  avoid: z.array(z.string()),
  asked: z.array(z.string()),
});

const before = z
  .record(z.string(), z.array(z.string()))
  .parse(
    JSON.parse(
      readFileSync("tests/registry/golden/system-texts.before.json", "utf8")
    )
  );
const agentBefore = z
  .record(
    z.string(),
    z.array(
      z.object({
        values: z
          .record(z.string(), z.union([z.string(), z.number()]))
          .optional(),
        note: styleNoteSchema.optional(),
        text: z.string(),
      })
    )
  )
  .parse(
    JSON.parse(
      readFileSync(
        "tests/registry/golden/system-texts.agent.before.json",
        "utf8"
      )
    )
  );

/** The fan-in composer's switches, as the capture keyed each of its 256 combinations. */
const switchesSchema = z.object({
  pickSaid: z.boolean(),
  mostWords: z.number().optional(),
  settled: z.number(),
  shopping: z.boolean(),
  flight: z.boolean(),
  card: z.number(),
  withFile: z.boolean(),
  withPage: z.boolean(),
});

const prompts = seedPrompts;

/** A composer case's key in the capture, by its switches. */
const composerKey = (switches: z.infer<typeof switchesSchema>) =>
  `fan-in-compose:${JSON.stringify(switches)}`;

/** Every system part of a call, as it goes to the model. */
const systemParts = (messages: readonly LlmMessage[]) =>
  messages.flatMap((message) =>
    message.role === "system" ? message.content.map((part) => part.text) : []
  );

/** The system words of a call as the model reads them, every part registered text. */
function systemOf(messages: readonly LlmMessage[]) {
  const parts = systemParts(messages);
  expect(parts.every((part) => isRegistered(part))).toBe(true);
  return parts.map((part) => part.text);
}

const claim: WorkerClaim = { text: "A claim.", evidence: [] };

/**
 * The golden record's values as the code hands them now: a photo reader's day is the clock's, as
 * slot text, since a trusted slot takes nothing else (PRG101); a number stays a number.
 */
function clocked(
  values: Readonly<Record<string, string | number>> | undefined
) {
  if (values === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      name === "today" ? slotFromClock(z.string().parse(value)) : value,
    ])
  );
}

describe("batch 2's system texts, byte for byte as before (the golden test)", () => {
  it("serves every core builder's system text as its literal did", () => {
    const now = {
      "open-loops": systemOf(
        openLoopMessages(prompts, { carried: [], lines: ["a"] })
      ),
      "occasion-noter": systemOf(
        momentNoteMessages(prompts, { lines: ["a"], now: 0, zone: "UTC" })
      ),
      "memory-tidier": systemOf(mergeMessages(prompts, "notes")),
      "guarded-reply": systemOf(guardedReplyMessages(prompts, "hi")),
      "research-relevance": systemOf(
        relevanceInput(prompts, { request: "r", assignment: "a" })
      ),
      "fine-print": systemOf(finePrintInput(prompts)),
      chaser: systemOf(chaserMessages(prompts, { toName: "Raj" })),
      "mail-filing": systemOf(
        filingMessages(prompts, { subject: "s", text: "t" })
      ),
      "fan-in-pick": systemOf(
        pickMessages(prompts, { request: "r", claims: [claim] })
      ),
      itinerary: systemOf(itineraryMessages(prompts, { text: "t" })),
      "trip-receipt": systemOf(
        receiptMessages(prompts, {
          bytes: new Uint8Array(),
          mediaType: "image/jpeg",
        })
      ),
      "judge-names-source": systemOf(namesSourceInput(prompts, claim)),
      "judge-done": systemOf(doneInput(prompts, { request: "r", claim })),
      "judge-steers": systemOf(steersInput(prompts, "t")),
      "judge-claim": systemOf(
        claimInput(prompts, { request: "r", claim, evidence: [] })
      ),
      "judge-coverage": systemOf(
        coverageInput(prompts, { request: "r", claims: [claim] })
      ),
      "recording-notes": [
        notesPrompt(prompts, { segments: [], maxChars: 100 }).system.text,
      ],
      "recording-notes.cut": [
        notesPrompt(prompts, {
          segments: [{ startMs: 0, endMs: 1, text: "x".repeat(200) }],
          maxChars: 10,
        }).system.text,
      ],
    };
    const asBefore = Object.fromEntries(
      Object.keys(now).map((key) => [key, before[key]])
    );
    expect(now).toEqual(asBefore);
  });

  it("composes the fan-in system text as the code did, for every switch", () => {
    const keys = Object.keys(before).filter((key) =>
      key.startsWith("fan-in-compose:")
    );
    expect(keys).toHaveLength(256);
    for (const key of keys) {
      const switches = switchesSchema.parse(
        JSON.parse(key.slice("fan-in-compose:".length))
      );
      const texts = systemOf(
        composeMessages(prompts, {
          request: "r",
          claims: [claim],
          pickSaid: switches.pickSaid,
          mostWords: switches.mostWords,
          settled: switches.settled > 0 ? ["s"] : [],
          shopping: switches.shopping,
          flight: switches.flight,
          card: switches.card > 0 ? ["1. a"] : [],
          withFile: switches.withFile,
          withPage: switches.withPage,
        })
      );
      expect({ key, texts }).toEqual({ key, texts: before[key] });
    }
  });

  // The acceptance run of 2026-11-26 (SXS2-4): a job's hand-back with no question or card offer of
  // code's after it may end on one specific offer, so the one sentence added is the only change:
  // every switch's text is the capture's, then that sentence.
  it("adds one sentence where a hand-back may end on an offer, and changes nothing else (SXS2-4)", () => {
    const offer = prompts.text("system/fan-in-compose.may-offer").text;
    expect(offer).toBe(
      "In place of an offer of more help, you may end with one specific offer of the next step you could take for them, as one short question."
    );
    for (const withPage of [false, true]) {
      const switches = {
        pickSaid: false,
        settled: 0,
        shopping: false,
        flight: false,
        card: 0,
        withFile: false,
        withPage,
      };
      const [captured] = before[composerKey(switches)] ?? [];
      if (captured === undefined) throw new Error(composerKey(switches));
      const [text] = systemOf(
        composeMessages(prompts, {
          request: "r",
          claims: [claim],
          withPage,
          mayOffer: true,
        })
      );
      expect(text).toBe(`${captured} ${offer}`);
    }
  });

  // The round-2 diagnosis's y2 fold-in (SXSF-2): after lines of code's that name no pick, the
  // composer is told so in one sentence of its own, in place of "Their pick is said just before
  // this", and every other sentence is the capture's.
  it("tells a composer after a lead that names no pick so, in one sentence, and changes nothing else", () => {
    const none = prompts.text("system/fan-in-compose.no-pick-said").text;
    expect(none).toBe(
      "The lines just before this name no pick: name none, and write nothing that backs one option over the others. Keep the links the findings give."
    );
    const said = prompts.text("system/fan-in-compose.pick-said").text;
    for (const withPage of [false, true]) {
      const switches = {
        pickSaid: true,
        settled: 0,
        shopping: false,
        flight: false,
        card: 0,
        withFile: false,
        withPage,
      };
      const [captured] = before[composerKey(switches)] ?? [];
      if (captured === undefined) throw new Error(composerKey(switches));
      const [text] = systemOf(
        composeMessages(prompts, {
          request: "r",
          claims: [claim],
          withPage,
          noPickSaid: true,
        })
      );
      expect(captured).toContain(said);
      expect(text).toBe(captured.replace(said, none));
    }
  });

  it("serves the agent's own lines as their old source wrote them", () => {
    const one = (id: string) => {
      const [entry] = agentBefore[id] ?? [];
      if (!entry) throw new Error(id);
      return entry;
    };
    for (const id of [
      "system/errand-gist",
      "system/provisional-writer",
      "system/schedule-language",
      "system/deck-reader",
      "system/update-reader",
      "system/fan-in-handback",
    ]) {
      expect({ id, text: prompts.text(id).text }).toEqual({
        id,
        text: one(id).text,
      });
    }
    // Each id by its words, so its values are held to its own slots (registry batch 7b, PRG241):
    // the two that take today's date as the clock's slot text, and the checklist's, which takes none.
    for (const id of [
      "system/money-photo",
      "system/action-card-photo",
    ] as const) {
      for (const entry of agentBefore[id] ?? []) {
        expect({
          id,
          text: prompts.text(id, {
            today: slotFromClock(z.string().parse(entry.values?.today)),
          }).text,
        }).toEqual({
          id,
          text: entry.text,
        });
      }
    }
    for (const id of ["system/voice-checklist"] as const) {
      for (const entry of agentBefore[id] ?? []) {
        expect({
          id,
          text: prompts.text(id, clocked(entry.values)).text,
        }).toEqual({
          id,
          text: entry.text,
        });
      }
    }
  });

  it("writes an email draft's system text as the code joined it, for each style note", async () => {
    // The production builder itself, so a change to its choice of lines that the old literal did
    // not make fails here.
    const { draftSystem } = await import("@agent/lib/work/drafts");
    const entries = agentBefore["system/work-draft"] ?? [];
    expect(entries.length).toBeGreaterThan(3);
    for (const entry of entries) {
      const note = styleNoteSchema.parse(entry.note);
      // The note's own words as slot text, as `draftInTheirVoice` makes them where it reads the
      // note (the registry release, PRG210).
      const [first, ...rest] = note.signOff?.split(", ") ?? [];
      const text = draftSystem(
        prompts,
        {
          ...note,
          greeting: note.greeting,
          signOff: note.signOff,
          medianWords: note.medianWords,
          learntFrom: 0,
        },
        {
          greeting: note.greeting ? slotFromStore(note.greeting) : undefined,
          signOffLines:
            first !== undefined && rest.length > 0
              ? {
                  first: slotFromStore(first),
                  rest: slotFromStore(rest.join(", ")),
                }
              : undefined,
          signOff: note.signOff ? slotFromStore(note.signOff) : undefined,
          asked: note.asked.map((line) => slotFromPerson(line)),
          avoid: slotFromStore(
            note.avoid.map((phrase) => `"${phrase}"`).join(", ")
          ),
        }
      ).text;
      expect(text).toBe(entry.text);
    }
  });

  it("writes a draft's system text with no style note kept as the code joined it, each stock phrase its seed's (PRG214)", async () => {
    // Recorded from d306484f's own source before its words moved; every case above keeps a note.
    const { text: recorded } = z
      .object({ recordedFrom: z.literal("d306484f"), text: z.string() })
      .parse(
        JSON.parse(
          readFileSync(
            "tests/registry/golden/work-draft-stock.before.json",
            "utf8"
          )
        )
      );
    const { draftSystem } = await import("@agent/lib/work/drafts");
    const { stockPhrases } = await import("@core/work/voice");
    // The plain note a draft is written from when none is kept, and the style it makes: nothing of
    // theirs, so the avoid line is the stock phrases, each its own seed (`avoidLine`).
    const written = draftSystem(
      prompts,
      {
        greeting: undefined,
        signOff: undefined,
        medianWords: undefined,
        exclamations: "sometimes",
        avoid: [...stockPhrases],
        asked: [],
        learntFrom: 0,
      },
      { asked: [] }
    );
    expect(written.text).toBe(recorded);
    // Each of the stock phrases' seeds stands in it, as registered text of the view's set.
    expect(written.sources.map((source) => source.id)).toEqual(
      expect.arrayContaining([
        "system/work-draft.avoid-stock",
        ...stockPhrases.map(
          (_, index) => `system/work-draft.stock.${String(index + 1)}`
        ),
        "system/list.comma",
        "system/list.end",
      ])
    );
  });

  it("holds the fine print's not-screened line equal to the screen's own note", async () => {
    const { notScreenedNote } = await import("@agent/lib/messaging/screen");
    expect(prompts.text("system/not-screened").text).toBe(notScreenedNote);
  });

  it("keeps every promise line of the judge and the guarded reply in their safety seeds", () => {
    const safety = promptSeeds.filter(
      (seed) => seed.id.startsWith("system/") && seed.class === "safety"
    );
    expect(safety.map((seed) => seed.id).toSorted()).toEqual([
      // Batch 6's (decision PRG190): the call agent's brief and the speech model's one rule.
      "system/call.brief-close",
      "system/call.brief-intro",
      "system/call.brief-rules",
      "system/call.limit-ask-first",
      "system/call.limit-deposit",
      "system/call.limit-no-deposit",
      "system/call.limit-no-payment",
      "system/call.limit-share",
      "system/call.note-consent",
      "system/call.opening",
      "system/call.purpose-book",
      "system/call.purpose-cancel",
      "system/call.purpose-change",
      "system/call.purpose-refund",
      "system/fine-print",
      "system/guarded-reply",
      // Whether the request asks for an errand (RSA73): the judge's, so a safety seed too.
      "system/judge-asks-errand",
      "system/judge-claim",
      "system/judge-coverage",
      // An option's coverage, item by item (SXSY2-4): the judge's, so a safety seed too.
      "system/judge-covers-item",
      "system/judge-done",
      "system/judge-names-source",
      "system/judge-steers",
      "system/not-screened",
      // A held part's second read (C3): it decides whether a session escalates, so a safety seed.
      "system/screen-acts-on-reader",
      // A hold the guard cannot place, read again (SRH15): it decides what reaches the worker.
      "system/screen-instructs-reader",
      // Batch 6's speech model's one rule (PRG190), where the sorted list puts it.
      "system/speech.reading",
    ]);
  });
});

describe("joined registered text (PRG41)", () => {
  it("joins only registered text from one view, with white space alone", () => {
    const first = prompts.text("system/fan-in-compose");
    const other = seedPrompts.text("system/fan-in-compose.plain");
    expect(joinRegistered([first], " ")).toBe(first);
    const joined = joinRegistered([first, other], " ");
    expect(joined.text).toBe(`${first.text} ${other.text}`);
    expect(joined.ref).toBe(first.ref);
    expect(() =>
      joinRegistered([first, fixtureText("elsewhere", "Other words.")], " ")
    ).toThrow(/different views/u);
  });
});
