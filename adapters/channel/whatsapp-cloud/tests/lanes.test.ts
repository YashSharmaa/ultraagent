import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eeaCountryCodes } from "@core/control-plane/geo";
import {
  cloudEnvelope,
  signedCloudWebhook,
  startFakeWhatsappCloud,
} from "@tests/helpers/fake-whatsapp-cloud";
import type { FakeCloudApi } from "@tests/helpers/fake-whatsapp-cloud";
import { whatsappCloudDefinition } from "../definition";
import {
  costCountryOf,
  laneOf,
  permittedCountries,
  usdPerMessage,
} from "../lanes";
import {
  ctl,
  eventsOf,
  germanId,
  metaTime,
  oggOpusFile,
  portOn,
  testNow,
  threadWith,
} from "./harness";

let fake: FakeCloudApi;

const offline: typeof fetch = () => Promise.reject(new TypeError("offline"));

beforeAll(async () => {
  fake = await startFakeWhatsappCloud();
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.sent.length = 0;
  fake.marks.length = 0;
  fake.calls.length = 0;
});

describe("Meta's list", () => {
  it("has the 32 markets on its page, and only those", () => {
    expect(permittedCountries.toSorted()).toEqual(
      [...eeaCountryCodes(), "BR", "TR"].toSorted()
    );
    expect(permittedCountries).toHaveLength(32);
  });

  it.each(["GB", "CH", "AU", "US", "CA", "IN", "JP", "MX"])(
    "leaves out %s",
    (country) => {
      expect(permittedCountries).not.toContain(country);
    }
  );

  it("is what the declaration's policy gate says, so the two cannot drift", () => {
    expect(
      whatsappCloudDefinition.handling.policyGated?.allowedCountries
    ).toEqual([...permittedCountries]);
  });
});

describe("whose lane is whose", () => {
  it.each([
    ["a German number", "4915112345678", "general_purpose"],
    ["an Italian number", "393331234567", "general_purpose"],
    ["a Brazilian number", "5511987654321", "general_purpose"],
    ["a Turkish number", "905321234567", "general_purpose"],
    ["a Maltese number", "35621234567", "general_purpose"],
    ["a US number", "12025550123", "support_only"],
    ["a UK number", "447911123456", "support_only"],
    ["a Swiss number", "41791234567", "support_only"],
    ["an Australian number", "61412345678", "support_only"],
    ["an Indian number", "919876543210", "support_only"],
  ] as const)("puts %s where Meta does", (_name, id, lane) => {
    expect(laneOf({ id })).toBe(lane);
  });

  it.each([
    ["an id from a listed country", "BR.1", undefined, "general_purpose"],
    ["an id from elsewhere", "US.1", undefined, "support_only"],
    ["a listed id on a listed number", "DE.1", "49", "general_purpose"],
    ["a listed id on another number", "DE.1", "other", "support_only"],
    ["another id on a listed number", "GB.1", "49", "support_only"],
    ["no key anyone can read", "person-1", undefined, "support_only"],
    ["an empty key", "", undefined, "support_only"],
  ] as const)("fails closed on %s", (_name, id, phoneSignal, lane) => {
    expect(laneOf({ id, phoneSignal })).toBe(lane);
  });
});

describe("what a message costs", () => {
  it("is nothing where Meta says it stopped charging", () => {
    expect(usdPerMessage({ id: "DE.1" })).toBe(0);
    expect(usdPerMessage({ id: "IT.1" })).toBe(0);
    expect(usdPerMessage({ id: "TR.1" })).toBe(0);
  });

  it("is Brazil's per-message charge in Brazil", () => {
    expect(usdPerMessage({ id: "BR.1" })).toBe(0.0625);
    expect(usdPerMessage({ id: "5511987654321" })).toBe(0.0625);
  });

  it("goes by the number when there is one, since that is how Meta rates it", () => {
    expect(usdPerMessage({ id: "DE.1", phoneSignal: "55" })).toBe(0.0625);
    expect(costCountryOf({ id: "DE.1", phoneSignal: "55" })).toBe("BR");
  });

  // A rate card we could not read is not a price of zero.
  it("is unknown outside the lane, which is never the same as free", () => {
    expect(usdPerMessage({ id: "US.1" })).toBeUndefined();
    expect(usdPerMessage({ id: "12025550123" })).toBeUndefined();
    expect(costCountryOf({ id: "US.1" })).toBe("US");
  });

  it("is reported per market on the policy the core reads", async () => {
    const port = portOn(fake.fetch);
    const costOf = async (id: string) =>
      (await port.policy(threadWith(id), ctl)).budget.costPerMessageUsd;
    expect(await costOf("DE.1")).toBe(0);
    expect(await costOf("BR.1")).toBe(0.0625);
    expect(await costOf("TR.1")).toBe(0);
    expect(await costOf("US.1")).toBeUndefined();
    expect(await port.policy(threadWith("BR.1"), ctl)).toMatchObject({
      budget: { minGapMs: 6000, mostSendsPerTurn: 1 },
    });
  });

  const statusFor = async (status: {
    readonly recipient: string;
    readonly state?: string;
    readonly pricing: Readonly<Record<string, string | boolean>>;
  }) => {
    const [event] = eventsOf(
      await portOn(fake.fetch).receiveWebhook(
        signedCloudWebhook(
          cloudEnvelope({
            statuses: [
              {
                id: "wamid.OUT1",
                status: status.state ?? "delivered",
                timestamp: metaTime(testNow),
                recipient_user_id: status.recipient,
                pricing: status.pricing,
              },
            ],
          })
        ),
        ctl
      )
    );
    return event?.type === "delivery" ? event.cost : undefined;
  };

  it("is reported as charged, with its market, when Meta says it charged", async () => {
    expect(
      await statusFor({
        recipient: "BR.1",
        pricing: {
          billable: true,
          pricing_model: "PMP",
          type: "regular",
          category: "general_purpose_ai",
        },
      })
    ).toEqual({
      billable: true,
      category: "general_purpose_ai",
      country: "BR",
      usd: 0.0625,
    });
  });

  it("is zero when Meta says it was free, wherever that was", async () => {
    expect(
      await statusFor({
        recipient: "US.1",
        pricing: { type: "free_customer_service", category: "service" },
      })
    ).toEqual({
      billable: false,
      category: "service",
      country: "US",
      usd: 0,
    });
  });

  it("is an unknown amount when Meta charged at a rate we could not read", async () => {
    expect(
      await statusFor({
        recipient: "US.1",
        pricing: { type: "regular", category: "service" },
      })
    ).toEqual({
      billable: true,
      category: "service",
      country: "US",
      usd: undefined,
    });
  });

  it("is an unknown amount when Meta charged where our table says it does not", async () => {
    expect(
      await statusFor({
        recipient: "DE.1",
        pricing: { type: "regular", category: "general_purpose_ai" },
      })
    ).toEqual({
      billable: true,
      category: "general_purpose_ai",
      country: "DE",
      usd: undefined,
    });
  });

  // Pricing comes twice, on `sent` and on delivery. Only delivery is charged.
  it("is counted once, because a sent message has not been charged yet", async () => {
    expect(
      await statusFor({
        recipient: "BR.1",
        state: "sent",
        pricing: { type: "regular", category: "general_purpose_ai" },
      })
    ).toBeUndefined();
    expect(
      await statusFor({
        recipient: "BR.1",
        state: "read",
        pricing: { type: "regular", category: "general_purpose_ai" },
      })
    ).toMatchObject({ usd: 0.0625 });
  });
});

describe("someone outside the lane", () => {
  const outside = threadWith("US.13491208655302741918");
  const on = { conversation: outside, messageId: "wamid.IN1" };
  const blockedByMarket = { mode: "blocked", reason: "market" };

  it("is told so on the policy, and that nothing may be opened with them", async () => {
    expect(await portOn(fake.fetch).policy(outside, ctl)).toMatchObject({
      marketLane: "support_only",
      canSendFreeform: false,
      canInitiate: "no",
    });
  });

  it("gets no general reply, with no call to Meta, whatever the market said", async () => {
    expect(
      await portOn(fake.fetch).say(
        outside,
        [{ text: "here is that recipe" }],
        { idempotencyKey: "k" },
        ctl
      )
    ).toEqual([blockedByMarket]);
    expect(fake.calls).toEqual([]);
  });

  it.each([
    [
      "a reaction",
      (port: ReturnType<typeof portOn>) =>
        port.react(outside, on, "👍", "add", ctl),
    ],
    [
      "an acknowledgement",
      (port: ReturnType<typeof portOn>) =>
        port.acknowledge(outside, on, "like", ctl),
    ],
    [
      "a file",
      (port: ReturnType<typeof portOn>) =>
        port.sendFile(
          outside,
          {
            name: "a.pdf",
            mediaType: "application/pdf",
            bytes: new Uint8Array(4),
          },
          { idempotencyKey: "k" },
          ctl
        ),
    ],
    [
      "a voice note",
      (port: ReturnType<typeof portOn>) =>
        port.sendVoice(
          outside,
          { name: "a.ogg", mediaType: "audio/ogg", bytes: oggOpusFile() },
          { idempotencyKey: "k" },
          ctl
        ),
    ],
    [
      "a question",
      (port: ReturnType<typeof portOn>) =>
        port.askChoice(outside, "Which?", [{ id: "a", label: "A" }], "k", ctl),
    ],
    [
      "a link",
      (port: ReturnType<typeof portOn>) =>
        port.handoff(outside, "oauth", "https://agent.example/x", "k", ctl),
    ],
    [
      "a correction",
      (port: ReturnType<typeof portOn>) => port.edit(on, "fixed", ctl),
    ],
    [
      "a template",
      (port: ReturnType<typeof portOn>) =>
        port.initiate(
          { channel: "whatsapp", address: outside.conversationId },
          { purpose: "agent_update", idempotencyKey: "k" },
          ctl
        ),
    ],
    [
      "a template to their number",
      (port: ReturnType<typeof portOn>) =>
        port.initiate(
          { channel: "whatsapp", address: "+12025550123" },
          { purpose: "agent_update", idempotencyKey: "k" },
          ctl
        ),
    ],
  ])("gets no %s either", async (_name, send) => {
    expect(await send(portOn(fake.fetch))).toEqual(blockedByMarket);
    expect(fake.calls).toEqual([]);
  });

  it("shows no typing, since no general reply is coming", async () => {
    await portOn(fake.fetch).showWorking(outside, "typing", ctl);
    expect(fake.calls).toEqual([]);
  });

  it("still hears the door's one narrow line", async () => {
    const outcomes = await portOn(fake.fetch).say(
      outside,
      [{ text: "It works on Telegram and iMessage." }],
      { idempotencyKey: "decline", asDecline: true },
      ctl
    );
    expect(outcomes[0]?.mode).toBe("native");
    expect(fake.sent).toEqual([
      expect.objectContaining({
        recipient: outside.conversationId,
        text: { body: "It works on Telegram and iMessage." },
      }),
    ]);
  });

  it("can be asked for a number, since that is how they show which lane they are in", async () => {
    const outcome = await portOn(fake.fetch).askChoice(
      outside,
      "Share your number?",
      [{ id: "contact.share", label: "Share", requests: "contact" }],
      "k",
      ctl
    );
    expect(outcome.mode).toBe("native");
    expect(fake.sent[0]).toMatchObject({
      type: "interactive",
      interactive: {
        type: "request_contact_info",
        body: { text: "Share your number?" },
        action: { name: "request_contact_info" },
      },
    });
  });

  it("hears the door's line only inside the window, which is Meta's rule for anyone", async () => {
    const closed = threadWith("US.1", {
      lastInboundAt: testNow - 25 * 3600_000,
    });
    expect(
      await portOn(fake.fetch).say(
        closed,
        [{ text: "x" }],
        { idempotencyKey: "k", asDecline: true },
        ctl
      )
    ).toEqual([{ mode: "blocked", reason: "window" }]);
  });
});

describe("the declaration", () => {
  const { handling, requiredEnv, status } = whatsappCloudDefinition;

  it("is built, which is what takes it off the planned list", () => {
    expect(status).toBe("built");
  });

  it("names exactly the variables the contract fixes", () => {
    expect(requiredEnv).toEqual([
      "WHATSAPP_ACCESS_TOKEN",
      "WHATSAPP_APP_SECRET",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_VERIFY_TOKEN",
    ]);
  });

  it("states processing as global, with the 60-minute exception", () => {
    expect(handling.processing).toMatchObject({ geo: "GLOBAL" });
    expect(handling.processing.note).toContain("60 minutes");
  });

  it("claims Germany at rest only as a setting a person has to confirm", () => {
    expect(handling.atRest).toMatchObject({
      geo: "country:DE",
      enforcement: "config-flag",
    });
    expect(handling.atRest.note).toContain("data_localization_region");
    expect(handling.atRest.note).toContain("before registration");
    expect(handling.requiredAttestations).toEqual([
      expect.objectContaining({
        id: "whatsapp-local-storage",
        expected: "IN_COUNTRY_STORAGE_ENABLED, DE",
      }),
    ]);
  });

  it("claims nothing it does not know", () => {
    expect(handling.humanAccess.geo).toBe("UNKNOWN");
    expect(handling.training.usesContentByDefault).toBe("unknown");
    expect(handling.retention.zdr).toMatchObject({
      available: false,
      activeForUs: false,
    });
    expect(handling.dpa.signed).toBe(false);
  });

  it("runs only as the named exception a market must list", () => {
    expect(handling.namedExceptions).toEqual([
      expect.objectContaining({
        id: "channel-platform",
        covers: ["processing", "atRest", "metadata", "training"],
      }),
    ]);
  });

  it("marks the one price that rests on press as press", () => {
    expect(
      handling.evidence.find((item) => item.claim.includes("0.0625"))
    ).toMatchObject({ sourceType: "P" });
  });

  it("states the data path from Meta's own answer, and only when Meta gives one", async () => {
    const thread = threadWith(germanId);
    fake.storage = undefined;
    expect(await portOn(fake.fetch).dataPath(thread, ctl)).toMatchObject({
      relay: ["Meta"],
      atRestRegion: undefined,
      inUseOutsideRegionMaxMs: undefined,
    });

    fake.storage = {
      status: "IN_COUNTRY_STORAGE_ENABLED",
      data_localization_region: "DE",
    };
    expect(await portOn(fake.fetch).dataPath(thread, ctl)).toMatchObject({
      atRestRegion: "DE",
      inUseOutsideRegionMaxMs: 60 * 60 * 1000,
    });

    fake.storage = { status: "IN_COUNTRY_STORAGE_DISABLED" };
    expect(await portOn(fake.fetch).dataPath(thread, ctl)).toMatchObject({
      atRestRegion: undefined,
    });
  });

  it("makes no claim about the data path when Meta cannot be reached", async () => {
    expect(
      await portOn(offline).dataPath(threadWith(germanId), ctl)
    ).toMatchObject({ atRestRegion: undefined });
  });
});
