/**
 * The seam between a code-made draft offer (OM-3, ruling E6) and the reply's delivery: on the real
 * `deliverText`, the offer a bill check kept stands only where the reply as sent ends on it. A long
 * answer whose first bubble goes early is judged by where the whole reply ends, never by its first
 * bubble; a reply that ends on a question of its own withdraws it. Real SQL, a fake channel, made-up
 * suppliers in two scripts.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as settings from "@config/settings";
import { adapterRegistry } from "@compose/registry";
import { openRegistrySource } from "@compose/registry-source";
import { promptSeeds } from "@config/prompts/seeds";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type {
  ConversationCapabilities,
  ConversationRef,
} from "@core/ports/channel";
import { offers } from "@db/schema/errands";
import { channelIdentities } from "@db/schema/messaging";
import { channelProfiles } from "@db/schema/portal";
import {
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { oneReplyOffForThisTest } from "@tests/helpers/one-reply-switch";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  /** The decision layer's chance that the reply's last sentence is the offer itself (OG10). */
  offerSaid?: number | undefined;
  /** The decision layer's chance that the person signs the letter, or a failed reading. */
  signs?: number | "fails";
}

const state = vi.hoisted((): Hoisted => ({}));

// The person in these turns is a founder at `internal`, as INTERNAL_SUBJECTS would list them: a
// closed-beta tester there is told and guarded as everyone else is (CBT2), which its own tests hold.
vi.mock("@agent/lib/founders", () => ({
  isFounder: () => true,
  isFounderAccount: () => Promise.resolve(true),
}));
vi.mock("@db", () => ({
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

const { deliverText } = await import("@agent/lib/messaging/outbound");
const { beginWriting, keepWriting, restOfPart } =
  await import("@agent/lib/messaging/first-bubble");
const { keepDraftOffer } = await import("@agent/lib/messaging/offers");

vi.setConfig({ testTimeout: 30_000 });

const client = new PGlite();
const database = drizzle(client);
const declarations = adapterRegistry.map((definition) => definition.handling);

const capabilities: ConversationCapabilities = {
  reaction: {
    out: "native",
    in: "none",
    arbitraryEmoji: true,
    remove: true,
    maxPerMessage: 1,
  },
  typing: { out: "native", in: "none" },
  read: { out: "native", in: "none", groups: false },
  threadedReply: "none",
  media: {
    image: { out: "none", in: "none" },
    video: { out: "none", in: "none" },
    document: { out: "none", in: "none" },
    audio: { out: "none", in: "none" },
  },
  voiceNote: { out: "none", in: "none" },
  edit: { support: "none" },
  editMedia: "none",
  pin: "none",
  buttons: { url: "none", app: "none", copy: "none", callback: "native" },
  thumbnail: "none",
  unsend: { support: "none" },
  draftStream: "none",
  choices: { support: "native" },
  effect: "none",
  contactCard: "none",
  location: { share: "none", request: "none", live: "none" },
  group: { member: false },
  delivery: { sent: true, delivered: false, read: false, played: false },
  secureHandoff: "link",
  transport: "simulator",
};

/** Each separate send, with how many buttons went under it. */
const said: { readonly words: string; readonly buttons: number }[] = [];

const channel = {
  policy: () =>
    Promise.resolve({
      canSendFreeform: true,
      canInitiate: "yes" as const,
      budget: { minGapMs: 0 },
    }),
  capabilities: () => Promise.resolve(capabilities),
  showWorking: () => Promise.resolve({ mode: "native" as const }),
  stopWorking: () => Promise.resolve({ mode: "native" as const }),
  acknowledge: () => Promise.resolve({ mode: "native" as const }),
  say(
    _conversation: ConversationRef,
    bubbles: readonly { readonly text: string }[],
    options: {
      readonly idempotencyKey: string;
      readonly buttons?: readonly (readonly unknown[])[] | undefined;
    }
  ) {
    said.push({
      words: bubbles.map(({ text }) => text).join("\n\n"),
      buttons: options.buttons?.flat().length ?? 0,
    });
    return Promise.resolve(
      bubbles.map((_, index) => ({
        mode: "native" as const,
        id: `${options.idempotencyKey}:${String(index)}`,
      }))
    );
  },
};

const us = controlPlane.markets.us;
if (!us) throw new Error("no us market");
// The founders' standing (FD1), with the early first bubble on.
const plane = buildEffectiveControlPlane({
  file: {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      us: {
        ...us,
        status: "internal",
        features: {
          ...us.features,
          firstBubbleEarly: true,
          judgeChatReplies: false,
        },
      },
    },
  },
  declarations,
  layers: [],
}).plane;

let turns = 0;

/** A person on Telegram, a message from them, and the turn that answers it. */
async function aTurn(body: string): Promise<TurnAttributes> {
  turns += 1;
  const externalId = `draft-offer-${String(turns)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  await database
    .update(channelIdentities)
    .set({ disclosedAt: new Date(Date.now() - 60 * 60_000) })
    .where(eq(channelIdentities.userId, identity.userId));
  const thread = `thread-${externalId}`;
  const conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: thread,
    userId: identity.userId,
    market: "us",
  });
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `event-${String(turns)}`,
    providerMessageId: `message-${String(turns)}`,
    body,
  });
  const turnKey = `draft-turn-${String(turns)}`;
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "us",
    stages: {},
    tags: {},
  });
  return {
    channel: "telegram",
    conversationId,
    conversation: { channel: "telegram", conversationId: thread },
    market: "us",
    route: "tools",
    turnKey,
    inboundId: stored.id,
    subjectHash: "f".repeat(16),
    dangerRead: true,
  };
}

/** The offer a bill check keeps after it found a difference, to the sender the bill names. */
async function offered(turn: TurnAttributes, party: string) {
  const line = `Want me to draft a note to ${party} asking them to correct it?`;
  await keepDraftOffer({
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
    label: `note to ${party}`,
    line,
    slots: { draft: "a note asking them to correct the bill", party },
  });
  return line;
}

async function offerState(turn: TurnAttributes) {
  const [row] = await database
    .select({ state: offers.state })
    .from(offers)
    .where(eq(offers.turnKey, turn.turnKey));
  return row?.state;
}

/** A text part as the framework streams it: its first sentences, the rest, then the whole. */
async function streamed(turn: TurnAttributes, text: string) {
  const [first = "", ...rest] = text.split(/(?<=[.!?] )/u);
  beginWriting(turn, "p", first);
  for (const piece of rest) keepWriting(turn, "p", piece);
  const left = await restOfPart(turn, "p", text);
  if (left.early && left.text.trim() === "") return;
  await deliverText(turn, {
    partId: "p",
    phase: "reply",
    text: left.text,
    spent: left.spent,
  });
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-18T19:00:00Z"));
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = {
    source: { effective: () => Promise.resolve({ plane }) },
    // The real prompt registry on its deployed seeds, as a server with no rows reads it (batch 0).
    prompts: openRegistrySource({
      seeds: promptSeeds,
      readEnvOverrides: () => undefined,
      now: Date.now,
    }),
    stackFor: () => ({
      channel,
      llm: {
        decide: (request: {
          readonly questions: readonly { id: string }[];
        }) => {
          const offer = request.questions.find(
            ({ id }) => id === "is_the_offer"
          );
          if (offer) {
            return state.offerSaid === undefined
              ? Promise.reject(new Error("No model here."))
              : Promise.resolve({
                  answers: [
                    {
                      id: offer.id,
                      value: state.offerSaid >= 0.5,
                      probability: state.offerSaid,
                    },
                  ],
                });
          }
          const asked = request.questions.find(
            ({ id }) => id === "signs_as_them"
          );
          if (!asked || state.signs === undefined || state.signs === "fails") {
            return Promise.reject(new Error("No model here."));
          }
          return Promise.resolve({
            answers: [
              {
                id: asked.id,
                value: state.signs >= 0.5,
                probability: state.signs,
              },
            ],
          });
        },
      },
      authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      available: () => Promise.resolve(false),
    }),
    openDoor: () => undefined,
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
});

afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});

describe("a bill's draft offer, as the reply is sent (OM-3, E6)", () => {
  it("stands, with its buttons, under a reply that ends on it", async () => {
    const turn = await aTurn("does this add up?");
    const line = await offered(turn, "Harbourline Joinery");
    said.length = 0;
    await deliverText(turn, {
      partId: "p",
      phase: "reply",
      text: `It doesn't: the lines come to 4,500.00, not 5,000.00.\n\n${line}`,
    });
    expect(await offerState(turn)).toBe("open");
    expect(said.at(-1)?.buttons).toBeGreaterThan(0);
  });

  it("is judged by where a long reply ends, not by its early first bubble, where one reply is off", async () => {
    // No first bubble goes early where one reply holds (ONR4); this is the shape where one does.
    oneReplyOffForThisTest();
    const turn = await aTurn("बिल देख लो");
    const line = await offered(turn, "शर्मा ट्रेडर्स");
    said.length = 0;
    await streamed(
      turn,
      `The bill charges three hours more than the timesheet shows. At 1,200 an hour that is 3,600 too much, so the right total is 18,400 rather than 22,000. The tax on it changes with it, and the due date stays the same. ${line}`
    );
    // The first bubble went on its own before the rest, so the early path was taken.
    expect(said.length).toBeGreaterThan(1);
    expect(await offerState(turn)).toBe("open");
  });

  it("is withdrawn under a reply that ends on a question of its own", async () => {
    const turn = await aTurn("check the invoice");
    await offered(turn, "Pinecrest Laundry");
    said.length = 0;
    await deliverText(turn, {
      partId: "p",
      phase: "reply",
      text: "Two lines are charged twice, 180.00 too much in all.\n\nDo you have the purchase order for it?",
    });
    expect(await offerState(turn)).toBe("withdrawn");
    expect(said.at(-1)?.buttons).toBe(0);
  });

  it("is withdrawn under a question of the reply's own that names the party, in either script (was not, OG10)", async () => {
    for (const [party, ending] of [
      ["Pinecrest Laundry", "Have you paid Pinecrest Laundry already?"],
      ["शर्मा ट्रेडर्स", "क्या आपने शर्मा ट्रेडर्स को भुगतान कर दिया है?"],
    ] as const) {
      state.offerSaid = 0.04;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn each.
      const turn = await aTurn("check the invoice");
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await offered(turn, party);
      said.length = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await deliverText(turn, {
        partId: "p",
        phase: "reply",
        text: `Two lines are charged twice, 180.00 too much in all.\n\n${ending}`,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect(await offerState(turn)).toBe("withdrawn");
    }
    state.offerSaid = undefined;
  });

  it("stands where the reply makes the offer in their own language, as the reading says (OG10)", async () => {
    state.offerSaid = 0.93;
    const turn = await aTurn("बिल देख लो");
    await offered(turn, "शर्मा ट्रेडर्स");
    said.length = 0;
    await deliverText(turn, {
      partId: "p",
      phase: "reply",
      text: "बिल में 3,600 ज़्यादा जोड़े गए हैं।\n\nक्या मैं शर्मा ट्रेडर्स को बिल ठीक करने के लिए एक नोट लिख दूँ?",
    });
    expect(await offerState(turn)).toBe("open");
    state.offerSaid = undefined;
  });
});

describe("a letter's name slot, as the reply is sent (OX5)", () => {
  const letter =
    "Dear Mr Adeyemi,\nThe deposit will be returned by Friday.\nRegards,\n[Your name]";

  /** A turn of someone who goes by `name`. */
  async function named(name: string) {
    const turn = await aTurn("write the note to my landlord");
    const [owner] = await database
      .select({ externalId: channelIdentities.externalId })
      .from(channelIdentities)
      .where(eq(channelIdentities.externalId, `draft-offer-${String(turns)}`));
    await database.insert(channelProfiles).values({
      channel: "telegram",
      externalId: owner?.externalId ?? "",
      callName: name,
      callNameSource: "channel",
    });
    return turn;
  }

  it("is signed with their name where they sign it", async () => {
    state.signs = 0.94;
    const turn = await named("Folake");
    said.length = 0;
    await deliverText(turn, { partId: "p", phase: "reply", text: letter });
    expect(said.map(({ words }) => words).join("\n")).toContain(
      "Regards,\nFolake"
    );
  });

  it("never puts their name under a letter in a group, where the whole room reads it (OG8)", async () => {
    state.signs = 0.94;
    const turn = { ...(await named("Folake")), inGroup: true };
    said.length = 0;
    await deliverText(turn, {
      partId: "p",
      phase: "reply",
      text: "प्रिय पड़ोसियों,\nशनिवार को पानी बंद रहेगा।\nसादर,\n[आपका नाम]",
    });
    const words = said.map(({ words: sent }) => sent).join("\n");
    expect(words).not.toContain("Folake");
    expect(words).not.toContain("[आपका नाम]");
    state.signs = undefined;
  });

  it("keeps the slot as written where the letter is someone else's, or the reading fails", async () => {
    for (const signs of [0.08, "fails"] as const) {
      state.signs = signs;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn each.
      const turn = await named("Folake");
      said.length = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn each.
      await deliverText(turn, { partId: "p", phase: "reply", text: letter });
      const words = said.map(({ words: sent }) => sent).join("\n");
      expect(words).toContain("[Your name]");
      expect(words).not.toContain("Folake");
    }
    state.signs = undefined;
  });
});
