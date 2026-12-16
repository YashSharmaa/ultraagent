/**
 * WhatsApp's lanes on the real config, the real declaration, the real gate and door, and
 * the real adapter talking HTTP to a fake Cloud API. What is off stays off, and a flip
 * lands on the next call.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDoor } from "@compose/door";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { everySignoff, readEverySignoff } from "@tests/helpers/compliance";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { runDoctor } from "@core/control-plane/doctor";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { EmptyChainError } from "@core/ports/common";
import { declineForDecision, declineText } from "@core/turn/entry";
import { subjectHash } from "@shared/identity/subject-hash";
import {
  fakeCloudEnvValue,
  startFakeWhatsappCloud,
} from "@tests/helpers/fake-whatsapp-cloud";
import type { FakeCloudApi } from "@tests/helpers/fake-whatsapp-cloud";
import {
  acceptingPolicy,
  localStorageAttested,
  planeWith,
  whatsappTurnedOn,
} from "@tests/helpers/whatsapp-plane";

const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);
const catalog = buildAdapterCatalog(adapterRegistry);
const allEnv = (name: string) =>
  name === "CONTROL_PLANE_OVERRIDES"
    ? undefined
    : name === "ELEVENLABS_VOICE_ID" || name === "ELEVENLABS_STOCK_VOICES"
      ? // A made-up stock list holding the default, as the voice adapter needs (SNC1).
        "PresentVoice0001"
      : (fakeCloudEnvValue(name) ?? "present");

function worldOf(plane: ControlPlane): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog,
    now,
    production: true,
    signoffs: everySignoff,
    envFor: (adapter) =>
      Object.fromEntries(
        [...adapter.requiredEnv, ...adapter.optionalEnv].map((name) => [
          name,
          allEnv(name),
        ])
      ),
  };
}

const whatsappIn = (plane: ControlPlane, market: string) =>
  decide(worldOf(plane), {
    market,
    port: "channel",
    channel: "whatsapp",
    adapter: "whatsapp-cloud",
    betaAllowlisted: true,
  });

const codesIn = (plane: ControlPlane, market: string) =>
  whatsappIn(plane, market).reasons.map((reason) => reason.code);

let fake: FakeCloudApi;
let clock = now;
let envOverrides: Readonly<Record<string, JsonValue>> | undefined;
let dbRows: readonly { readonly path: string; readonly value: JsonValue }[] =
  [];

const turnedOn = whatsappTurnedOn();

/** One founder on the internal list, acknowledged the way production needs it. */
const founder = subjectHash("whatsapp", "+905551112233");
const founderEnv = {
  INTERNAL_SUBJECTS: "whatsapp:+905551112233",
  INTERNAL_SUBJECTS_ACK: subjectHash(
    "internal-subjects-in-production",
    founder
  ),
};

function composed(
  file: ControlPlane = turnedOn,
  env: Readonly<Record<string, string>> = {}
) {
  return createComposition({
    file,
    registry: adapterRegistry,
    production: true,
    now: () => clock,
    refreshMs: 1000,
    fetch: (input, init) => fake.fetch(input, init),
    readSignoffs: readEverySignoff,
    readDbOverrides: () => Promise.resolve(dbRows),
    readEnv: (name) =>
      name === "CONTROL_PLANE_OVERRIDES"
        ? envOverrides && JSON.stringify(envOverrides)
        : (env[name] ?? allEnv(name)),
  });
}

/** Past the point where a running process picks up a new control plane. */
async function letTheFlipLand(composition: ReturnType<typeof composed>) {
  clock += 2000;
  await composition.source.refresh();
}

const ctlFor = (market: string) => ({
  market,
  signal: new AbortController().signal,
});

function threadOf(id: string) {
  return {
    channel: "whatsapp" as const,
    conversationId: id,
    deliveryHint: JSON.stringify({
      lastInboundId: "wamid.IN1",
      lastInboundAt: now,
    }),
  };
}

beforeAll(async () => {
  fake = await startFakeWhatsappCloud();
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.sent.length = 0;
  fake.calls.length = 0;
  clock = now;
  envOverrides = undefined;
  dbRows = [];
});

describe("the default config", () => {
  it.each(Object.keys(controlPlane.markets))(
    "keeps WhatsApp off in %s, even with every variable set",
    (market) => {
      expect(whatsappIn(controlPlane, market).outcome).toBe("deny");
    }
  );

  it("shuts the door, so this address does not exist", async () => {
    expect(await openDoor(composed(controlPlane), "whatsapp")).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });

  it.each(["us", "ca", "au", "in", "eu", "br", "tr"])(
    "refuses %s's stack before Meta hears anything",
    async (market) => {
      await expect(
        composed(controlPlane)
          .stackFor(market, { asDeployment: true })
          .channel.say(
            threadOf("DE.1"),
            [{ text: "hi" }],
            { idempotencyKey: "k" },
            ctlFor(market)
          )
      ).rejects.toBeInstanceOf(EmptyChainError);
      expect(fake.calls).toEqual([]);
    }
  );

  it("keeps the toggle off in every launch market", () => {
    for (const market of ["us", "ca", "au", "in"]) {
      expect(controlPlane.markets[market]?.channels.whatsapp?.enabled).toBe(
        false
      );
    }
  });

  it("leaves the kill switch off, because nothing is on to kill", () => {
    expect(
      controlPlane.rules.find((rule) => rule.id === "wa-lane-kill")
    ).toMatchObject({ enabled: false, effect: "deny" });
  });

  it("has the doctor say what to confirm, without failing a deploy for it", () => {
    const report = runDoctor(worldOf(controlPlane), {
      rejected: [],
      shadowedEnvPaths: [],
    });
    const finding = report.findings.find(
      (item) =>
        item.code === "attestation_missing" &&
        item.detail.includes('"whatsapp-cloud"')
    );
    expect(finding?.severity).toBe("warning");
    expect(finding?.detail).toContain("storage_configuration");
    expect(finding?.detail).toContain("before the number is registered");
    expect(report.findings.filter((item) => item.severity === "error")).toEqual(
      []
    );
  });
});

describe("why each market is refused today", () => {
  it("denies a launch market on the toggle, the rule and Meta's own list", () => {
    expect(codesIn(controlPlane, "us")).toEqual(
      expect.arrayContaining([
        "toggle.channel_off",
        "rules.denied",
        "policy.policy_gated",
        "policy.attestation_missing",
      ])
    );
  });

  it("denies a market Meta allows until someone confirms where messages rest", () => {
    expect(codesIn(controlPlane, "tr")).toContain("policy.attestation_missing");
    expect(
      codesIn(
        planeWith({
          "attestations.whatsapp-local-storage": localStorageAttested,
        }),
        "tr"
      )
    ).not.toContain("policy.attestation_missing");
  });

  it("denies a false attestation, such as a number stored somewhere else", () => {
    expect(
      codesIn(
        planeWith({
          "attestations.whatsapp-local-storage": {
            ...localStorageAttested,
            value: "IN_COUNTRY_STORAGE_DISABLED",
          },
        }),
        "tr"
      )
    ).toContain("policy.attestation_false");
  });

  it("lapses the attestation after 90 days", () => {
    const decision = decide(
      { ...worldOf(turnedOn), now: Date.parse("2027-02-03T12:00:00Z") },
      {
        market: "tr",
        port: "channel",
        channel: "whatsapp",
        adapter: "whatsapp-cloud",
      }
    );
    expect(decision.reasons.map((reason) => reason.code)).toContain(
      "policy.attestation_expired"
    );
  });

  // A strict market will not take "unknown" on human access, and Meta's pages do not say.
  it("keeps a strict market shut until someone can state who can read messages", () => {
    expect(
      codesIn(
        planeWith({
          "attestations.whatsapp-local-storage": localStorageAttested,
          "markets.tr.status": "live",
        }),
        "tr"
      )
    ).toContain("policy.human_access_unknown");
  });

  // Meta lists calling codes. Réunion's +262 is not one of them, and neither is +590.
  it("keeps the EU market shut while it holds territories Meta does not list", () => {
    const codes = codesIn(
      planeWith({
        "attestations.whatsapp-local-storage": localStorageAttested,
        "markets.eu.status": "live",
        "markets.eu.dataPolicy": acceptingPolicy,
      }),
      "eu"
    );
    expect(codes).toEqual(["policy.policy_gated"]);
  });

  it("opens the EU market once its countries are all on Meta's list", () => {
    const plane = planeWith({
      "attestations.whatsapp-local-storage": localStorageAttested,
      "markets.eu.status": "live",
      "markets.eu.dataPolicy": acceptingPolicy,
      "markets.eu.countries": ["DE", "FR"],
    });
    expect(whatsappIn(plane, "eu").outcome).toBe("allow");
  });

  it("does not let a market outside the list in, whatever it turns off", () => {
    const plane = planeWith({
      "attestations.whatsapp-local-storage": localStorageAttested,
      "markets.us.status": "live",
      "markets.us.channels.whatsapp.enabled": true,
      "rules.wa-general-purpose.enabled": false,
    });
    expect(codesIn(plane, "us")).toEqual(["policy.policy_gated"]);
  });

  it("allows the markets it is turned on for, naming the exception it uses", () => {
    const decision = whatsappIn(turnedOn, "tr");
    expect(decision.outcome).toBe("allow");
    expect(decision.exceptions).toEqual([
      expect.objectContaining({
        id: "channel-platform",
        adapter: "whatsapp-cloud",
      }),
    ]);
  });
});

describe("turned on for one market", () => {
  it("opens the door", async () => {
    const door = await openDoor(composed(), "whatsapp");
    expect(door?.adapter).toBe("whatsapp-cloud");
  });

  it("reaches Meta for someone in that market", async () => {
    const outcomes = await composed()
      .stackFor("tr")
      .channel.say(
        threadOf("TR.1"),
        [{ text: "merhaba" }],
        { idempotencyKey: "k" },
        ctlFor("tr")
      );
    expect(outcomes[0]?.mode).toBe("native");
    expect(fake.sent).toHaveLength(1);
    expect(fake.calls[0]?.host).toBe("graph.facebook.com");
  });

  it("carries a file and a voice note through the gate", async () => {
    // Spoken replies run only where a market stands at internal, so for a founder (VR2).
    const stack = composed(
      whatsappTurnedOn({
        "markets.tr.features.voiceReplies": true,
        "markets.tr.status": "internal",
      }),
      founderEnv
    ).stackFor("tr");
    const ctl = { ...ctlFor("tr"), correlationHash: founder };
    const file = await stack.channel.sendFile(
      threadOf("TR.1"),
      {
        name: "a.pdf",
        mediaType: "application/pdf",
        bytes: new TextEncoder().encode("%PDF"),
      },
      { idempotencyKey: "file" },
      ctl
    );
    expect(file.mode).toBe("native");
    const voice = await stack.channel.sendVoice(
      threadOf("TR.1"),
      {
        name: "a.ogg",
        mediaType: "audio/ogg",
        bytes: Uint8Array.from([
          ...new TextEncoder().encode("OggS"),
          ...Array.from({ length: 22 }, () => 0),
          1,
          19,
          ...new TextEncoder().encode("OpusHead"),
          1,
          1,
        ]),
      },
      { idempotencyKey: "voice" },
      ctl
    );
    expect(voice.mode).toBe("native");
    expect(fake.sent.map((message) => message.type)).toEqual([
      "document",
      "audio",
    ]);
  });

  it("will not send a voice note above internal, even with voice replies on (VR2)", async () => {
    const stack = composed(
      whatsappTurnedOn({ "markets.tr.features.voiceReplies": true })
    ).stackFor("tr");
    await expect(
      stack.channel.sendVoice(
        threadOf("TR.1"),
        { name: "a.ogg", mediaType: "audio/ogg", bytes: new Uint8Array(4) },
        { idempotencyKey: "voice" },
        ctlFor("tr")
      )
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(fake.calls).toEqual([]);
  });

  it("will not send a voice note where the market has voice replies off", async () => {
    const stack = composed(
      whatsappTurnedOn({ "markets.tr.features.voiceReplies": false })
    ).stackFor("tr");
    await expect(
      stack.channel.sendVoice(
        threadOf("TR.1"),
        { name: "a.ogg", mediaType: "audio/ogg", bytes: new Uint8Array(4) },
        { idempotencyKey: "voice" },
        ctlFor("tr")
      )
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(fake.calls).toEqual([]);
  });

  it("refuses someone in a market Meta bars, before Meta hears anything", async () => {
    await expect(
      composed()
        .stackFor("us", { asDeployment: true })
        .channel.say(
          threadOf("US.1"),
          [{ text: "here is that recipe" }],
          { idempotencyKey: "k" },
          ctlFor("us")
        )
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(fake.calls).toEqual([]);
  });

  it("gives that person the one narrow line through the door instead", async () => {
    const door = await openDoor(composed(), "whatsapp");
    const text = declineText(turnedOn, "channel_lane");
    const outcomes = await door?.decline(
      threadOf("US.1"),
      text,
      "decline:hash",
      ctlFor("us")
    );
    expect(outcomes?.[0]?.mode).toBe("native");
    expect(fake.sent).toEqual([
      expect.objectContaining({ recipient: "US.1", text: { body: text } }),
    ]);
    expect(text).toContain("Telegram");
    // It names only the channel it can send them to (cold audit copy-public-8, 268).
    expect(text).not.toContain("iMessage");
    expect(text).toContain(turnedOn.product.name);
  });

  it("will not let a market's own stack pass as the door", async () => {
    // Someone in the market who has since moved to a number outside the lane.
    const outcomes = await composed()
      .stackFor("tr")
      .channel.say(
        threadOf("GB.1"),
        [{ text: "a general answer" }],
        { idempotencyKey: "k", asDecline: true },
        ctlFor("tr")
      );
    expect(outcomes).toEqual([{ mode: "blocked", reason: "market" }]);
    expect(fake.calls).toEqual([]);
  });

  it("picks the right decline for each person, from the real decisions", () => {
    const serving = whatsappTurnedOn({
      "markets.us.status": "beta",
      "markets.au.status": "beta",
      "markets.in.status": "beta",
    });
    const kindIn = (market: string) =>
      declineForDecision(whatsappIn(serving, market), {}, { lanes: true });
    expect(kindIn("tr")).toBeUndefined();
    expect(kindIn("us")).toBe("channel_lane");
    expect(kindIn("au")).toBe("channel_lane");
    expect(kindIn("in")).toBe("channel_lane");
    // Held on every app, so another app is no answer.
    expect(kindIn("uk")).toBe("hold");
    expect(kindIn("eu")).toBe("hold");
  });
});

describe("the kill switch", () => {
  const sayIn = (composition: ReturnType<typeof composed>, market: string) =>
    composition
      .stackFor(market)
      .channel.say(
        threadOf(market === "br" ? "BR.1" : "TR.1"),
        [{ text: "a general answer" }],
        { idempotencyKey: `k-${String(clock)}` },
        ctlFor(market)
      );

  it("is a single rule that turns every market to support only at once", async () => {
    const composition = composed();
    expect((await sayIn(composition, "tr"))[0]?.mode).toBe("native");
    expect((await sayIn(composition, "br"))[0]?.mode).toBe("native");
    fake.calls.length = 0;
    fake.sent.length = 0;

    envOverrides = { "rules.wa-lane-kill.enabled": true };
    await letTheFlipLand(composition);

    await expect(sayIn(composition, "tr")).rejects.toMatchObject({
      code: "chain.empty",
      reasons: [expect.objectContaining({ rule: "wa-lane-kill" })],
    });
    await expect(sayIn(composition, "br")).rejects.toBeInstanceOf(
      EmptyChainError
    );
    expect(fake.calls).toEqual([]);
  });

  it("keeps the door open, so people still hear where to go", async () => {
    const composition = composed();
    envOverrides = { "rules.wa-lane-kill.enabled": true };
    await letTheFlipLand(composition);

    const door = await openDoor(composition, "whatsapp");
    expect(door).toBeDefined();
    const outcomes = await door?.decline(
      threadOf("TR.1"),
      declineText(turnedOn, "channel_lane"),
      "decline:hash",
      ctlFor("tr")
    );
    expect(outcomes?.[0]?.mode).toBe("native");
    expect(fake.sent).toHaveLength(1);
  });

  it("gives someone already served the narrow reply on their next message", async () => {
    const composition = composed();
    envOverrides = { "rules.wa-lane-kill.enabled": true };
    await letTheFlipLand(composition);
    const decision = await composition
      .stackFor("tr")
      .authorize(
        { port: "channel", channel: "whatsapp", adapter: "whatsapp-cloud" },
        ctlFor("tr")
      );
    expect(declineForDecision(decision, {}, { lanes: true })).toBe(
      "channel_lane"
    );
  });

  it("comes back when it is turned off again", async () => {
    const composition = composed();
    envOverrides = { "rules.wa-lane-kill.enabled": true };
    await letTheFlipLand(composition);
    await expect(sayIn(composition, "tr")).rejects.toBeInstanceOf(
      EmptyChainError
    );
    envOverrides = undefined;
    await letTheFlipLand(composition);
    expect((await sayIn(composition, "tr"))[0]?.mode).toBe("native");
  });

  it("can be thrown from a database row, which only ever tightens", async () => {
    const composition = composed();
    dbRows = [{ path: "rules.wa-lane-kill.enabled", value: true }];
    await letTheFlipLand(composition);
    expect((await composition.source.effective()).rejected).toEqual([]);
    await expect(sayIn(composition, "tr")).rejects.toBeInstanceOf(
      EmptyChainError
    );
  });

  it("cannot be undone the other way, by a row switching off the lane's rule", async () => {
    const composition = composed();
    dbRows = [{ path: "rules.wa-general-purpose.enabled", value: false }];
    await letTheFlipLand(composition);
    const { rejected } = await composition.source.effective();
    expect(rejected[0]?.paths).toEqual(["rules.wa-general-purpose.enabled"]);
  });

  it("can flip one market alone, by its toggle, leaving the other served", async () => {
    const composition = composed();
    envOverrides = { "markets.tr.channels.whatsapp.enabled": false };
    await letTheFlipLand(composition);
    await expect(sayIn(composition, "tr")).rejects.toBeInstanceOf(
      EmptyChainError
    );
    expect((await sayIn(composition, "br"))[0]?.mode).toBe("native");
    const decision = await composition
      .stackFor("tr")
      .authorize(
        { port: "channel", channel: "whatsapp", adapter: "whatsapp-cloud" },
        ctlFor("tr")
      );
    expect(declineForDecision(decision, {}, { lanes: true })).toBe(
      "channel_lane"
    );
  });

  // The other switch does a different job: nobody hears anything at all.
  it("is not the adapter kill, which shuts the door and says nothing", async () => {
    const composition = composed();
    envOverrides = { "adapters.whatsapp-cloud.enabled": false };
    await letTheFlipLand(composition);
    expect(await openDoor(composition, "whatsapp")).toBeUndefined();
  });

  it("is not a market's adapter kill either, which silences declines there", async () => {
    const composition = composed();
    const door = await openDoor(composition, "whatsapp");
    envOverrides = { "markets.tr.adapters.whatsapp-cloud": { enabled: false } };
    await letTheFlipLand(composition);
    expect(
      await door?.decline(threadOf("TR.1"), "x", "decline:hash", ctlFor("tr"))
    ).toEqual([{ mode: "blocked", reason: "market" }]);
    expect(fake.sent).toEqual([]);
  });
});
