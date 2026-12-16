import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { controlPlaneSchema } from "@core/control-plane/types";
import {
  resolveEntry,
  senderIsProven,
  transportAuthenticatesSender,
} from "@core/turn/entry";

const usNumber = "+12025550123";
const inMarket = (rcs: boolean | undefined): ControlPlane => {
  const us = controlPlane.markets.us;
  if (!us) throw new Error("No US market.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      us: {
        ...us,
        channels: {
          ...us.channels,
          imessage: { enabled: true, rcs },
        },
      },
    },
  };
};

const entry = (
  plane: ControlPlane,
  input: Partial<Parameters<typeof resolveEntry>[1]>
) =>
  resolveEntry(plane, {
    channel: "imessage",
    transport: "imessage",
    production: true,
    ...input,
  });

describe("who proves who they are", () => {
  it("is iMessage, and not SMS, whatever a market would like", () => {
    expect(transportAuthenticatesSender("imessage")).toBe(true);
    expect(transportAuthenticatesSender("sms")).toBe(false);
    expect(
      senderIsProven(inMarket(true), {
        channel: "imessage",
        transport: "sms",
        verifiedPhone: usNumber,
      })
    ).toBe(false);
    expect(
      entry(inMarket(true), { transport: "sms", verifiedPhone: usNumber })
    ).toEqual({ outcome: "unproven_sender" });
  });

  it("is not RCS, in the config as it stands", () => {
    expect(controlPlane.markets.us?.channels.imessage?.rcs).toBe(false);
    expect(
      entry(controlPlane, { transport: "rcs", verifiedPhone: usNumber })
    ).toEqual({ outcome: "unproven_sender" });
  });

  it("is not RCS when the setting is simply absent", () => {
    expect(
      entry(inMarket(undefined), { transport: "rcs", verifiedPhone: usNumber })
    ).toEqual({ outcome: "unproven_sender" });
  });

  it("is RCS only where a market's config says so, with a number in that market", () => {
    expect(
      entry(inMarket(true), { transport: "rcs", verifiedPhone: usNumber })
    ).toMatchObject({ outcome: "market", market: "us", e164: usNumber });
    // Another market's number is not let in by this market's setting.
    expect(
      entry(inMarket(true), {
        transport: "rcs",
        verifiedPhone: "+61412345678",
      })
    ).toEqual({ outcome: "unproven_sender" });
    // With no number there is nothing to place it in a market by.
    expect(entry(inMarket(true), { transport: "rcs" })).toEqual({
      outcome: "unproven_sender",
    });
    // It says nothing about any other channel.
    expect(
      entry(inMarket(true), {
        channel: "telegram",
        transport: "rcs",
        verifiedPhone: usNumber,
      })
    ).toEqual({ outcome: "unproven_sender" });
  });

  it("refuses the setting anywhere but iMessage's provider", () => {
    const us = controlPlane.markets.us;
    if (!us) throw new Error("No US market.");
    const result = controlPlaneSchema.safeParse({
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        us: {
          ...us,
          channels: { ...us.channels, telegram: { enabled: true, rcs: true } },
        },
      },
    });
    expect(result.success).toBe(false);
  });

  it("cannot be turned on by a database row, because that loosens the file", () => {
    const effective = buildEffectiveControlPlane({
      file: controlPlane,
      declarations: [],
      layers: [
        {
          source: "db",
          entries: [{ path: "markets.us.channels.imessage.rcs", value: true }],
        },
      ],
    });
    expect(effective.plane.markets.us?.channels.imessage?.rcs).toBe(false);
    expect(effective.rejected).toMatchObject([
      {
        source: "db",
        paths: ["markets.us.channels.imessage.rcs"],
      },
    ]);
  });

  it("can be turned off by one", () => {
    const effective = buildEffectiveControlPlane({
      file: inMarket(true),
      declarations: [],
      layers: [
        {
          source: "db",
          entries: [{ path: "markets.us.channels.imessage.rcs", value: false }],
        },
      ],
    });
    expect(effective.plane.markets.us?.channels.imessage?.rcs).toBe(false);
    expect(effective.rejected).toEqual([]);
  });
});

describe("someone with no number", () => {
  it("where the address is all the proof there is, has no country to act on", () => {
    expect(entry(controlPlane, { numberProof: "sender" })).toEqual({
      outcome: "unknown_country",
    });
  });

  it("is not asked for a number where a thread cannot prove one", () => {
    expect(entry(controlPlane, { numberProof: "sender" }).outcome).not.toBe(
      "needs_evidence"
    );
  });

  it("reaches a dev market that lists the channel, even switched off, for the gate to decline", () => {
    const dev = controlPlane.markets.dev;
    if (!dev) throw new Error("No dev market.");
    const switchedOff = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        dev: { ...dev, channels: { simulator: { enabled: false } } },
      },
    };
    expect(
      entry(switchedOff, {
        channel: "simulator",
        transport: "simulator",
        production: false,
      })
    ).toEqual({ outcome: "market", market: "dev" });
    expect(
      entry(switchedOff, {
        channel: "telegram",
        transport: "telegram",
        production: false,
      })
    ).toEqual({ outcome: "needs_evidence" });
  });

  it("is asked for one where the channel can prove it", () => {
    expect(
      entry(controlPlane, {
        channel: "telegram",
        transport: "telegram",
        numberProof: "asked",
      })
    ).toEqual({ outcome: "needs_evidence" });
  });
});

describe("someone with a number", () => {
  it("lands in that number's market", () => {
    expect(entry(controlPlane, { verifiedPhone: usNumber })).toMatchObject({
      outcome: "market",
      market: "us",
      country: "US",
    });
  });

  it.each([
    ["BY", "+375291234567"],
    ["CN", "+8613800138000"],
    ["CU", "+5352123456"],
    ["HK", "+85251234567"],
    ["IR", "+989121234567"],
    ["KP", "+8501911234567"],
    ["MO", "+85366123456"],
    ["RU", "+79161234567"],
    ["SY", "+963944567890"],
    ["VE", "+584121234567"],
  ])(
    "from %s, which is denied, reaches a market that refuses everyone",
    (country, verifiedPhone) => {
      expect(entry(controlPlane, { verifiedPhone })).toMatchObject({
        outcome: "market",
        market: country.toLowerCase(),
        country,
      });
      expect(controlPlane.markets[country.toLowerCase()]?.status).toBe("deny");
    }
  );
});
