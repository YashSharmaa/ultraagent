/**
 * A date they tell us of gets one reminder offered, a few days before it (SXS2-5). Acceptance test 4:
 * "By the way, a few things about me so you can keep them in mind: I'm vegetarian, my sister Meera's
 * birthday is 14 December, and I'm training for a 10K run in January." once got "Saved all three.
 * Vegetarian diets can be low in iron, ..." and no offer of a reminder before the 14th. Now
 * save_memory with an occasion's day (`on`, a birthday among its examples) keeps the offer on the
 * turn, as `offer_next` would, so a bare yes sets the reminder; the reply's last question must be
 * that offer or it is withdrawn. Through the real save tool and offers on real SQL; made-up people.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { MemoryToolsContext } from "eve/memory";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { reminderOffer } from "@config/settings";
import * as Database from "@db";
import { addDays, localDay, momentUntil } from "@core/memory/moments";
import { memoryEntries } from "@core/rights/memory";
import { channelIdentities } from "@db/schema/messaging";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { readMemoryDocument } from "@db/services/memory-documents";
import { offerOfTurn } from "@db/services/offers";
import { ensureScope } from "@db/services/scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client);

/** What the decision layer reads of a last sentence: whether it is the offer, by its place. */
const said = vi.hoisted(() => ({ isTheOffer: 0.04 }));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        llm: {
          decide: (request: { questions: readonly { id: string }[] }) =>
            Promise.resolve({
              answers: request.questions.map(({ id }) =>
                id === "is_the_offer"
                  ? {
                      id,
                      value: said.isTheOffer > 0.5,
                      probability: said.isTheOffer,
                    }
                  : { id, value: false, probability: 0.02 }
              ),
              usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
              asked: "one_judgment",
            }),
        },
      }),
      ledger: { record: () => Promise.resolve() },
    },
  };
});

const { ownedFileMemory, preserveProfileMemoryCancellation } =
  await import("@agent/lib/profile-memory");
const { settleDraftOffer } = await import("@agent/lib/messaging/offers");

const zone = "Asia/Kolkata";
let userId = "";
let conversationId = "";
let count = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: "reminder-offer-person",
    market: "dev",
    method: "channel_sender",
    syntheticEmail: "reminder-offer-person@channel.invalid",
  });
  userId = identity.userId;
  await database
    .update(channelIdentities)
    .set({ timezone: zone })
    .where(eq(channelIdentities.userId, userId));
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: "thread-reminder-offer",
    userId,
    market: "dev",
  });
  await ensureScope(accessScopeForUser(`better-auth:${userId}`));
});

afterAll(async () => {
  await client.close();
});

beforeEach(() => {
  said.isTheOffer = 0.04;
  count += 1;
});

/** The save tool on a turn of the person's own, in their own chat or a group. */
async function save(
  input: {
    readonly text: string;
    readonly on?: string;
    readonly check_in?: boolean;
  },
  options: { readonly inGroup?: boolean } = {}
) {
  const turnKey = `reminder-offer-turn-${String(count)}`;
  const auth = {
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "feedfacefeedface",
      inGroup: options.inGroup,
    }),
    initiator: null,
  };
  const key = `reminder-offer-${randomUUID()}`;
  const context: MemoryToolsContext = {
    abortSignal: new AbortController().signal,
    channel: { kind: "channel:eve", metadata: {} },
    memory: {
      scope: {
        key,
        namespace: "profile-memory-v1",
        value: accessScopeForUser(`better-auth:${userId}`).workspaceId,
      },
      slot: "profile",
    },
    session: { auth, id: "session" },
  };
  const tools =
    await preserveProfileMemoryCancellation(ownedFileMemory()).tools(context);
  const result = await tools?.save_memory?.execute(
    input,
    toolContextFor({ auth })
  );
  return { result, turnKey, key };
}

/**
 * What every save with a day asks of the model, offered or not (SXS3-5): an occasion ends after its
 * day, so a date that comes round every year is saved once more as a plain note.
 */
const keepYearly =
  "If it comes round every year, such as a birthday, save it once more as a plain note with no on, so it is kept after the day.";

/** "11 December", as the offer's line names the day. */
function dayWords(day: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(Date.parse(`${day}T00:00:00Z`));
}

describe("a reminder offered for a date they told us of (SXS2-5)", () => {
  it("keeps one, a few days before, and asks the reply to end on it and keep a yearly date for good", async () => {
    const birthday = addDays(localDay(Date.now(), zone), 18);
    const remindOn = addDays(birthday, -reminderOffer.daysBefore);
    const line = controlPlane.copy.tasks.reminderOffer.replaceAll(
      "{{day}}",
      dayWords(remindOn)
    );
    const { result, turnKey, key } = await save({
      text: "Their sister Meera's birthday is 14 December.",
      on: birthday,
    });
    expect(result).toEqual({
      saved: "yes",
      offer: line,
      next: "End your reply with offer, in their language, as its one question: ask nothing else, and a Yes button goes under it. If it comes round every year, such as a birthday, save it once more as a plain note with no on, so it is kept after the day.",
    });
    // Where moments are off it is a note that ends after its day, as any occasion's is, which is
    // why the model is told to keep a yearly one again with no day.
    const document = await readMemoryDocument(database, key);
    const [entry] = memoryEntries(document?.content ?? "");
    expect(entry?.text).toBe("Their sister Meera's birthday is 14 December.");
    expect(entry?.until).toBe(momentUntil(birthday));
    // The offer a yes takes: the reminder tool, at nine on their clock that day.
    const offer = await offerOfTurn(database, { turnKey, now: Date.now() });
    expect(offer).toMatchObject({
      source: "help",
      action: "tool",
      tool: "schedules-create",
      line,
    });
    expect(offer?.slots).toEqual({
      at: new Date(Date.parse(`${remindOn}T09:00:00+05:30`)).toISOString(),
      prompt:
        "A reminder, a few days ahead: Their sister Meera's birthday is 14 December.",
    });
  });

  it("offers none for a day too close to remind them ahead of, a plain note, a check-in or a group", async () => {
    const today = localDay(Date.now(), zone);
    const none = async (
      input: Parameters<typeof save>[0],
      options?: Parameters<typeof save>[1]
    ) => {
      const { result, turnKey } = await save(input, options);
      count += 1;
      expect(
        await offerOfTurn(database, { turnKey, now: Date.now() })
      ).toBeUndefined();
      return result;
    };
    // With no offer, a save with a day still asks for a yearly date kept for good (SXS3-5).
    expect(
      await none({ text: "Job interview at Northwind", on: addDays(today, 1) })
    ).toEqual({ saved: "yes", next: keepYearly });
    expect(await none({ text: "Their accountant is Kabir." })).toEqual({
      saved: "yes",
    });
    await none({
      text: "Job interview at Northwind",
      on: addDays(today, 18),
      check_in: true,
    });
    expect(
      await none(
        {
          text: "Their sister Meera's birthday is 14 December.",
          on: addDays(today, 18),
        },
        { inGroup: true }
      )
    ).toEqual({ saved: "yes", next: keepYearly });
  });

  it("asks for a yearly date kept for good on every save with a day, offered or not (SXS3-5)", async () => {
    // The step's cold check: the ask rode only on an offer, and one offer goes a turn, so "Mum's
    // birthday is 3 March, Dad's is 9 March" kept Dad's until 11 March alone, and a birthday under
    // two days off, over a year off or with no clock known was gone after this year's day.
    const today = localDay(Date.now(), zone);
    const mum = await save({
      text: "Their mum's birthday",
      on: addDays(today, 20),
    });
    // Offered a reminder, and asked to keep the day for good as well.
    const offered = z
      .strictObject({
        saved: z.literal("yes"),
        offer: z.string(),
        next: z.string(),
      })
      .parse(mum.result);
    expect(offered.next.endsWith(keepYearly)).toBe(true);
    // The second of the same turn: no offer, the same ask.
    const dad = await save({
      text: "Their dad's birthday",
      on: addDays(today, 26),
    });
    expect(dad.turnKey).toBe(mum.turnKey);
    expect(dad.result).toEqual({ saved: "yes", next: keepYearly });
    count += 1;
    // Tomorrow, too close for an offer.
    expect(
      (await save({ text: "Their own birthday", on: addDays(today, 1) })).result
    ).toEqual({ saved: "yes", next: keepYearly });
  });

  it("stands only where the reply ends on it, in its words or read as it, and is withdrawn otherwise", async () => {
    const birthday = addDays(localDay(Date.now(), zone), 18);
    const where = { market: "dev", channel: "simulator" as const };
    // Ended on its own words: it stands.
    const kept = await save({
      text: "Meera's birthday is 14 December.",
      on: birthday,
    });
    const line = z.object({ offer: z.string() }).parse(kept.result).offer;
    await settleDraftOffer({
      ...where,
      turnKey: kept.turnKey,
      bubbles: [`Noted: Meera's birthday on 14 December.\n${line}`],
    });
    expect(
      await offerOfTurn(database, { turnKey: kept.turnKey, now: Date.now() })
    ).toBeDefined();
    // Another question at the end: withdrawn, so a later yes never sets a reminder nobody offered.
    count += 1;
    const other = await save({
      text: "Meera's birthday is 14 December.",
      on: birthday,
    });
    await settleDraftOffer({
      ...where,
      turnKey: other.turnKey,
      bubbles: ["Noted. What gift ideas does Meera like?"],
    });
    expect(
      await offerOfTurn(database, { turnKey: other.turnKey, now: Date.now() })
    ).toBeUndefined();
    // In other words, read on the decision layer as that offer: it stands.
    count += 1;
    said.isTheOffer = 0.96;
    const reworded = await save({
      text: "Meera's birthday is 14 December.",
      on: birthday,
    });
    await settleDraftOffer({
      ...where,
      turnKey: reworded.turnKey,
      bubbles: [
        "Noted. Shall I remind you a few days ahead so you can sort a gift?",
      ],
    });
    expect(
      await offerOfTurn(database, {
        turnKey: reworded.turnKey,
        now: Date.now(),
      })
    ).toBeDefined();
  });
});
