/** Who hears what when WhatsApp's owner limits what an agent may do there. */
import { describe, expect, it } from "vitest";
import type { DecisionReason } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import { testPlane } from "@tests/helpers/control-plane";
import { declineForDecision, declineText, resolveEntry } from "../entry";

function reasonOf(code: string, step: DecisionReason["step"]): DecisionReason {
  return { code, step, detail: "test" };
}

const denied = (...reasons: readonly DecisionReason[]) => ({
  outcome: "deny" as const,
  reasons,
});

const beta = reasonOf("market.beta_not_allowlisted", "market");
const off = reasonOf("market.off", "market");
const waitlist = reasonOf("market.waitlist", "market");
const toggleOff = reasonOf("toggle.channel_off", "toggle");
const ruleDenied = reasonOf("rules.denied", "rules");
const gated = reasonOf("policy.policy_gated", "data-policy");
const expired = reasonOf("policy.review_expired", "data-policy");

const withLanes = { lanes: true };

describe("the decline for someone on a channel with lanes", () => {
  it.each([
    ["a rule closed it", [ruleDenied]],
    ["the toggle is off", [toggleOff]],
    ["its owner bars the market", [gated]],
    [
      "a beta market with all of those too",
      [beta, toggleOff, ruleDenied, gated],
    ],
  ])("points to the other apps when %s", (_name, reasons) => {
    expect(declineForDecision(denied(...reasons), {}, withLanes)).toBe(
      "channel_lane"
    );
  });

  // Another app is no answer where the market serves nobody on any app.
  it.each([
    ["an off market", [off, toggleOff, gated], "off"],
    ["a waitlist", [waitlist, ruleDenied], "waitlist"],
  ] as const)("says the market is closed in %s", (_name, reasons, kind) => {
    expect(declineForDecision(denied(...reasons), {}, withLanes)).toBe(kind);
  });

  it("does not call a beta market closed when the channel is fine", () => {
    expect(declineForDecision(denied(beta), {}, withLanes)).toBe("beta");
  });

  it("does not blame the lane for what is wrong with the adapter", () => {
    expect(declineForDecision(denied(expired), {}, withLanes)).toBe("off");
  });

  it("lets someone through when nothing stops them", () => {
    expect(
      declineForDecision(
        { outcome: "allow", reasons: [] },
        { marketLane: "general_purpose" },
        withLanes
      )
    ).toBeUndefined();
    expect(
      declineForDecision({ outcome: "allow", reasons: [] }, {}, withLanes)
    ).toBeUndefined();
  });

  // Someone in the EU market who changed to a UK number. Their stored market does not
  // move, and Meta's rule goes by the number they have now.
  it("declines someone the market allows when the channel says they left the lane", () => {
    expect(
      declineForDecision(
        { outcome: "allow", reasons: [] },
        { marketLane: "support_only" },
        withLanes
      )
    ).toBe("channel_lane");
  });
});

describe("the same decisions on a channel with no lanes", () => {
  it.each([
    [[toggleOff], "channel_off"],
    [[beta, toggleOff], "beta"],
    [[off], "off"],
    [[ruleDenied], "off"],
  ] as const)("keeps the plain decline for %j", (reasons, kind) => {
    expect(declineForDecision(denied(...reasons), {}, { lanes: false })).toBe(
      kind
    );
  });
});

describe("a country the provider states, with no number", () => {
  const plane = testPlane();
  const entry = (input: {
    readonly countrySignal?: string;
    readonly verifiedPhone?: string;
    readonly channel?: ChannelId;
    readonly transport?: "whatsapp" | "sms";
  }) =>
    resolveEntry(plane, {
      channel: input.channel ?? "whatsapp",
      transport: input.transport ?? "whatsapp",
      production: true,
      verifiedPhone: input.verifiedPhone,
      countrySignal: input.countrySignal,
    });

  it("points at the market that lists it, with no number to store", () => {
    expect(entry({ countrySignal: "DE" })).toEqual({
      outcome: "market",
      market: "eu",
      country: "DE",
    });
  });

  it("gets the unknown-country decline where no market lists it", () => {
    expect(entry({ countrySignal: "JP" })).toEqual({
      outcome: "unknown_country",
      country: "JP",
    });
  });

  it("gives way to a verified number, which is what Meta goes by", () => {
    expect(
      entry({ countrySignal: "DE", verifiedPhone: "+12025550123" })
    ).toMatchObject({ outcome: "market", market: "us", country: "US" });
  });

  it("asks for evidence when there is neither", () => {
    expect(entry({})).toEqual({ outcome: "needs_evidence" });
  });

  it("does not let a transport that proves nothing use it", () => {
    expect(entry({ countrySignal: "DE", transport: "sms" })).toEqual({
      outcome: "unproven_sender",
    });
  });

  it("cannot reach a dev-only market, which lists no countries", () => {
    expect(entry({ countrySignal: "ZZ" })).toEqual({
      outcome: "unknown_country",
      country: "ZZ",
    });
  });
});

describe("the wording", () => {
  it("is in config, with the product's name", () => {
    expect(declineText(testPlane(), "channel_lane")).toBe(
      "Test can't help on this app where you are. It works on Telegram."
    );
  });
});
