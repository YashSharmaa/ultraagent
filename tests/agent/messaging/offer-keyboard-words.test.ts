/**
 * A keyboard never goes without the words it answers (decision LQC5), on real SQL (PGlite with the
 * tree's schema), the real delivery path and Telegram adapter, and a fake Bot API over real sockets.
 * Live on 2026-12-02 a job stopped on its budget said "I hit my limit on Who I've gone quiet with,
 * so I stopped there and have nothing I can stand behind." under [Yes] [No] and no question: the
 * offer to keep going kept "Want me to keep going?" on its row, and the message went without it.
 * Here the question is in the very message the buttons ride on, the offer's row holds those words,
 * and a line that asks already is not asked twice. Made-up people and words only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as settings from "@config/settings";
import controlPlane from "@config/control-plane";
import { workerKinds } from "@core/orchestration/kinds";
import { createTelegramPort } from "@adapters/channel/telegram/port";
import { channelIdentities } from "@db/schema/messaging";
import { offers } from "@db/schema/errands";
import { backgroundTasks } from "@db/schema/tasks";
import { createJobErrandIn } from "@db/services/errands";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { restartAskOf, restartOfferOf } from "@agent/lib/errands/offers";
import { jobWords } from "@tests/helpers/job-words";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { applyTreeSchema } from "@tests/helpers/living-world";

interface State {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): State => ({}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { deliverWorkResult, reachPerson } =
  await import("@agent/lib/messaging/proactive");

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);
const token = "777006:offer-words-token-never-to-appear";
const plane = controlPlane;
let fake: FakeTelegram;

/**
 * The test's own clock, noon in Los Angeles running on with real time, so the daily line that tells
 * them what we are never comes due inside a run (as in `result-resend.test.ts`, OWN206).
 */
const noonInLosAngeles = Date.parse("2026-11-30T20:00:00Z");

beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ["Date"],
    shouldAdvanceTime: true,
    now: noonInLosAngeles,
  });
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  const telegram = createTelegramPort({
    env: { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET_TOKEN: "s" },
    fetch: fake.fetch,
    now: () => Date.now(),
    routeFor: () => {
      throw new Error("A channel has no model route.");
    },
  });
  state.composition = {
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({ channel: telegram }),
    ledger: {
      require: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    meter: { flush: () => Promise.resolve() },
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}, 120_000);

afterAll(async () => {
  await fake.close();
  await client.close();
  vi.useRealTimers();
});

let nextChat = 9300;

/** Someone on Telegram who is let in, an adult, told what this is, with a job that stopped short. */
async function stoppedJob(label: string) {
  nextChat += 1;
  const externalId = String(nextChat);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `person-${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({
      disclosedAt: new Date(Date.now() - 60 * 60_000),
      ageStatus: "adult",
      ageMethod: "self_declare",
    })
    .where(eq(channelIdentities.userId, identity.userId));
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  const id = randomUUID();
  const spec = workerKinds.connector;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "us",
    channel: "telegram",
    subjectHash: "abcdefabcdefabcd",
    originTurnKey: `turn-${id}`,
    kind: "connector",
    label,
    request: "Who have I gone quiet with in the last three months?",
    assignment: "Count who they have written to and met, and who went quiet.",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    status: "failed",
    stopReason: "budget",
  });
  await database.transaction((transaction) =>
    createJobErrandIn(transaction, {
      conversationId,
      userId: identity.userId,
      market: "us",
      channel: "telegram",
      subjectHash: "abcdefabcdefabcd",
      sourceId: id,
      label,
      plan: {
        kind: "connector",
        label,
        vouchedHosts: [],
        ...jobWords({
          request: "Who have I gone quiet with in the last three months?",
          assignment: "Count who they have written to and met.",
        }),
      },
      now: Date.now(),
    })
  );
  return { id, conversationId, chat: externalId };
}

/** The texts Telegram took for this chat, each with whether buttons rode on it. */
function sentTo(chat: string) {
  return fake
    .callsTo("sendMessage")
    .filter(
      (call) =>
        call.refused !== true &&
        z.string().catch("").parse(call.params.chat_id) === chat
    )
    .map((call) => ({
      text: z.string().catch("").parse(call.params.text),
      buttons: call.params.reply_markup !== undefined,
    }));
}

const limitLine = plane.copy.tasks.overBudget.replaceAll(
  "{{label}}",
  "Who I've gone quiet with"
);

describe("an offer's buttons ride on the words they answer (LQC5)", () => {
  it("puts the question to keep going in the message its [Yes] [No] go under", async () => {
    const job = await stoppedJob("Who I've gone quiet with");
    await deliverWorkResult({
      conversationId: job.conversationId,
      key: `result:${job.id}`,
      text: limitLine,
      requestedAt: Date.now(),
    });
    const sent = sentTo(job.chat);
    const withButtons = sent.filter(({ buttons }) => buttons);
    expect(withButtons).toHaveLength(1);
    const asked = restartAskOf(limitLine);
    if (asked === undefined) throw new Error("the line asks already");
    // The question is in the very message, right after the line it asks about.
    expect(withButtons[0]?.text).toContain(`${limitLine} ${asked}`);
    // The row a yes is read against holds the words that went, question and all.
    const [offer] = await database
      .select()
      .from(offers)
      .where(eq(offers.conversationId, job.conversationId));
    expect(offer?.line).toBe(`${limitLine} ${asked}`);
  });

  it("asks nothing more where the line asks already", async () => {
    const job = await stoppedJob("Coworking spaces");
    const line = "Coworking spaces didn't finish. Want me to try again?";
    await deliverWorkResult({
      conversationId: job.conversationId,
      key: `result:${job.id}`,
      text: line,
      requestedAt: Date.now(),
    });
    const [only, ...none] = sentTo(job.chat);
    expect(none).toEqual([]);
    expect(only?.text).toContain(line);
    expect(only?.text).not.toContain("keep going");
  });
});

describe("a reach that carries a restart offer (LQC5)", () => {
  // The offer's line is made from the words before any screen reads them. Being someone's support in
  // place of people is a sentence the screens take out in every mode (EQ15, `voiceTrims`): it
  // stands here for any sentence a screen cuts, which must never come back through the offer's line.
  it("goes with its question added to the words as screened, never its own line in their place", async () => {
    const job = await stoppedJob("Desk lamps");
    const line = "Desk lamps didn't finish. I'm always here for you.";
    const draft = await restartOfferOf({ rootId: job.id, line });
    if (draft === undefined) throw new Error("no restart offer was made");
    const outcome = await reachPerson({
      kind: "report",
      conversationId: job.conversationId,
      key: `task:${job.id}:expired`,
      text: line,
      askedForThisTime: false,
      requestedAt: Date.now(),
      offerDraft: draft,
    });
    expect(outcome).toEqual({ outcome: "sent" });
    const withButtons = sentTo(job.chat).filter(({ buttons }) => buttons);
    expect(withButtons).toHaveLength(1);
    const said = withButtons[0]?.text ?? "";
    expect(said).not.toMatch(/here for you/iu);
    const asked = restartAskOf("Desk lamps didn't finish.");
    if (asked === undefined) throw new Error("the line asks already");
    expect(said).toContain(`Desk lamps didn't finish. ${asked}`);
  });
});

describe("an offer's buttons answer the question the message ends on, after any cut (LQC11)", () => {
  /** A partial hand-back past the result's shape, as a job that stopped on its budget gives one. */
  const longPartial = [
    "I read your sent mail and your inbox from 2 September to 2 December.",
    "Priya Raman at Saltpan Studio wrote every week until October and has not written since.",
    "Tomas Varga at Harbour Co answered your last three mails within a day, then went quiet in November.",
    "Lena Ortiz at Crowd Nine still writes most weeks, so she is not on the list.",
    "I stopped before reading the calendar, so meetings are not counted here.",
    "The counts above are from the mail I read whole, every message in the window.",
  ].join(" ");

  it("ends a long result on the question to keep going, never on 'Want the rest?' under its [Yes] [No]", async () => {
    const job = await stoppedJob("Quiet contacts, long");
    await deliverWorkResult({
      conversationId: job.conversationId,
      key: `result:${job.id}`,
      text: longPartial,
      requestedAt: Date.now(),
    });
    const withButtons = sentTo(job.chat).filter(({ buttons }) => buttons);
    expect(withButtons).toHaveLength(1);
    const lines = (withButtons[0]?.text ?? "").split("\n");
    expect(lines.at(-1)).toBe("Want me to keep going?");
    expect(withButtons[0]?.text).not.toContain(plane.copy.overflowHint);
    expect(withButtons[0]?.text).toContain(plane.copy.overflowSaid);
  });

  it("does the same where the shape was settled by the hand-back and ended on 'Want the rest?'", async () => {
    const job = await stoppedJob("Quiet contacts, settled");
    const first =
      "Priya Raman at Saltpan Studio wrote every week until October and has not written since.";
    const second = `Tomas Varga at Harbour Co went quiet in November.\n${plane.copy.overflowHint}`;
    await deliverWorkResult({
      conversationId: job.conversationId,
      key: `result:${job.id}`,
      text: [first, second].join("\n"),
      bubbles: [first, second],
      overflow: "Lena Ortiz at Crowd Nine still writes most weeks.",
      requestedAt: Date.now(),
    });
    const withButtons = sentTo(job.chat).filter(({ buttons }) => buttons);
    expect(withButtons).toHaveLength(1);
    const said = withButtons[0]?.text ?? "";
    expect(said.split("\n").at(-1)).toBe("Want me to keep going?");
    expect(said).not.toContain(plane.copy.overflowHint);
    // The row a yes is read against holds the words that went, the question last.
    const [offer] = await database
      .select()
      .from(offers)
      .where(eq(offers.conversationId, job.conversationId));
    expect(offer?.line.split("\n").at(-1)).toBe("Want me to keep going?");
  });
});

/** One made-up line of a count's answer. */
const sentence = (index: number) =>
  `Contact ${String(index)} at Firm ${String(index)} wrote most weeks until October and has not written since then.`;

describe("ten results of every shape, each with a restart offer (LQC11, the LQC cold check)", () => {
  const long = Array.from({ length: 8 }, (_, index) => sentence(index)).join(
    " "
  );
  const cases: {
    readonly name: string;
    readonly text: string;
    readonly bubbles?: readonly string[];
    readonly overflow?: string;
    readonly depth?: boolean;
    /** The question the buttons must answer, on the message's last line. */
    readonly question: string;
  }[] = [
    {
      name: "short, no question",
      text: "I read your sent mail back to 2 September.",
      question: "Want me to keep going?",
    },
    {
      name: "long, past the text cap",
      text: long,
      question: "Want me to keep going?",
    },
    {
      name: "ending on the bot's own question",
      text: "I read your mail back to 2 September. Want me to try again?",
      question: "Want me to try again?",
    },
    {
      name: "ending on the person's quoted question",
      text: 'You asked: "Who went quiet?"\nI read your mail back to 2 September.',
      question: "Want me to keep going?",
    },
    {
      name: "long, ending on the bot's own question",
      text: `${long} Want me to try again?`,
      question: "Want me to try again?",
    },
    {
      name: "with a table",
      text: "Who went quiet:\n| Name | Last mail |\n| --- | --- |\n| Priya | 2 Oct |\n| Tomas | 9 Nov |",
      question: "Want me to keep going?",
    },
    {
      name: "two bubbles settled",
      text: `${sentence(1)}\n${sentence(2)}`,
      bubbles: [sentence(1), sentence(2)],
      question: "Want me to keep going?",
    },
    {
      name: "two bubbles settled, cut, ending on the hint",
      text: `${sentence(1)}\n${sentence(2)}\n${plane.copy.overflowHint}`,
      bubbles: [sentence(1), `${sentence(2)}\n${plane.copy.overflowHint}`],
      overflow: sentence(3),
      question: "Want me to keep going?",
    },
    {
      name: "depth mode, long",
      text: Array.from({ length: 40 }, (_, index) => sentence(index)).join(
        "\n"
      ),
      depth: true,
      question: "Want me to keep going?",
    },
    {
      name: "with a link last",
      text: "I read your mail back to 2 September.\nhttps://page.example/r/1",
      question: "Want me to keep going?",
    },
  ];

  it.each(cases)(
    "$name: its [Yes] [No] ride only under the offer's own question, its last line",
    async (result) => {
      const job = await stoppedJob(`Result ${result.name}`);
      await deliverWorkResult({
        conversationId: job.conversationId,
        key: `result:${job.id}`,
        text: result.text,
        bubbles: result.bubbles,
        overflow: result.overflow,
        depth: result.depth,
        requestedAt: Date.now(),
      });
      const sent = sentTo(job.chat);
      const withButtons = sent.filter(({ buttons }) => buttons);
      expect(withButtons).toHaveLength(1);
      const said = withButtons[0]?.text ?? "";
      const last = said.trimEnd().split("\n").at(-1) ?? "";
      expect(
        last === result.question || last.endsWith(` ${result.question}`)
      ).toBe(true);
      // No other question of ours stands in the message the buttons answer.
      expect(said).not.toContain(plane.copy.overflowHint);
      // Every message after the one with buttons carries none, and the buttons go on the last.
      expect(sent.at(-1)?.buttons).toBe(true);
      const [offer] = await database
        .select()
        .from(offers)
        .where(eq(offers.conversationId, job.conversationId));
      // The row keeps the words that went, up to its own length (600), the question last in them.
      const kept = offer?.line.trimEnd().split("\n").at(-1) ?? "";
      expect(said.length >= 600 || kept.endsWith(result.question)).toBe(true);
    }
  );
});

describe("a result carried as a photo's caption and cut to fit, with a restart offer (JN3)", () => {
  /** A deep answer past a caption, so the carrier cuts it to its lead (CBK8). */
  const long = Array.from({ length: 40 }, (_, index) => sentence(index)).join(
    "\n"
  );

  it("keeps the question its [Yes] [No] answer last in the caption, and the offer's row holds it as said", async () => {
    const job = await stoppedJob("Quiet contacts, carried");
    const shown: { words: string; closing: string; buttons: boolean }[] = [];
    await deliverWorkResult({
      conversationId: job.conversationId,
      key: `result:${job.id}`,
      text: long,
      depth: true,
      requestedAt: Date.now(),
      carrier: {
        mediaType: "image/png",
        takesButtons: true,
        cutsToFit: true,
        send: async (words, _conversation, buttons, closing) => {
          shown.push({
            words,
            closing: closing ?? "",
            buttons: (buttons?.length ?? 0) > 0,
          });
          return { mode: "native", id: "photo-1" };
        },
      },
    });
    expect(shown).toHaveLength(1);
    const [photo] = shown;
    const caption = `${photo?.words ?? ""}${photo?.closing ?? ""}`;
    // Cut to its lead: the words did not all fit.
    expect(caption.length).toBeLessThan(long.length);
    expect(photo?.buttons).toBe(true);
    // The buttons answer the question the caption ends on.
    expect(caption.trimEnd().split("\n").at(-1)).toBe("Want me to keep going?");
    expect(sentTo(job.chat).filter(({ buttons }) => buttons)).toEqual([]);
    // The row a yes is read against is the offer the caption asks (its line kept to its own
    // length, 600, as every result's is above).
    const [offer] = await database
      .select()
      .from(offers)
      .where(eq(offers.conversationId, job.conversationId));
    expect(offer?.state).toBe("open");
    expect(offer?.line.startsWith(sentence(0))).toBe(true);
  });
});

describe("a held document's offer to make it again without a site (SCP3's cold check)", () => {
  const heldLine = plane.copy.files.madeDocumentHeldSteered;
  const remakeOf = (errandId: string, sites: string) => {
    const question = plane.copy.files.madeDocumentRemakeAsk.replaceAll(
      "{{site}}",
      sites.replace(",", " and ")
    );
    return {
      question,
      draft: {
        source: "failure" as const,
        action: "restart" as const,
        label: "Remittance rates",
        line: question,
        errandId,
        slots: { errand: 1, leaveOut: sites },
        standsMs: 60 * 60_000,
      },
    };
  };

  it("goes in the one message with the held line, its question last under [Yes] [No], its row bound to the site", async () => {
    const job = await stoppedJob("Remittance rates");
    await database
      .update(backgroundTasks)
      .set({ status: "done", stopReason: null })
      .where(eq(backgroundTasks.id, job.id));
    const { errandOfSource } = await import("@db/services/errands");
    const row = await errandOfSource(database, {
      kind: "job",
      sourceId: job.id,
    });
    if (!row) throw new Error("no errand");
    const remake = remakeOf(row.id, "paisa-fast.example");
    await deliverWorkResult({
      conversationId: job.conversationId,
      key: `result:${job.id}`,
      text: `Wise aur Remitly ki fees maine dekh li. ${heldLine}`,
      remake,
      requestedAt: Date.now(),
    });
    const sent = sentTo(job.chat);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.buttons).toBe(true);
    expect(sent[0]?.text).toContain(heldLine);
    expect(sent[0]?.text.trimEnd().endsWith(remake.question)).toBe(true);
    expect(sent[0]?.text).not.toMatch(/\bsent\b|attached|here it is/iu);
    const [offer] = await database
      .select()
      .from(offers)
      .where(eq(offers.conversationId, job.conversationId));
    expect(offer?.source).toBe("failure");
    expect(offer?.action).toBe("restart");
    expect(offer?.slots).toMatchObject({ leaveOut: "paisa-fast.example" });
    expect(offer?.line.trimEnd().endsWith(remake.question)).toBe(true);
  });

  it("where the job stopped short, asks only to keep going: the remake rides on no message of its own", async () => {
    const job = await stoppedJob("Who I've gone quiet with");
    const { errandOfSource } = await import("@db/services/errands");
    const row = await errandOfSource(database, {
      kind: "job",
      sourceId: job.id,
    });
    if (!row) throw new Error("no errand");
    const remake = remakeOf(row.id, "paisa-fast.example");
    await deliverWorkResult({
      conversationId: job.conversationId,
      key: `result:${job.id}`,
      text: limitLine,
      remake,
      requestedAt: Date.now(),
    });
    const sent = sentTo(job.chat);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).not.toContain(remake.question);
    const asked = restartAskOf(limitLine);
    expect(sent[0]?.text).toContain(`${limitLine} ${asked ?? ""}`);
  });
});
