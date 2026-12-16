import { describe, expect, it } from "vitest";
import { callOpening } from "../../calls/rules";
import {
  checkDisclosure,
  checkTarget,
  decodeLeg,
  encodeLeg,
} from "../telephony-markets";

describe("the disclosure a provider speaks first", () => {
  it("takes the call opening, which says it is an AI assistant and for whom", () => {
    const opening = callOpening({ agentName: "Ava", onBehalfOf: "Priya" });
    expect(checkDisclosure(opening)).toBe(opening);
    expect(checkDisclosure(undefined)).toBeUndefined();
  });

  it("refuses words that do not say it is an AI", () => {
    expect(() => checkDisclosure("Hi, it's Priya's assistant.")).toThrow(
      expect.objectContaining({ code: "telephony.bad_disclosure" })
    );
    expect(() =>
      checkDisclosure(`An AI assistant. ${"x".repeat(300)}`)
    ).toThrow(expect.objectContaining({ code: "telephony.bad_disclosure" }));
  });
});

describe("targets", () => {
  const port = { provider: "vonage", accepts: ["stream", "sip"] } as const;
  it("refuses a kind the provider does not take, and a stream that is not wss", () => {
    expect(() => {
      checkTarget(port, { kind: "number", number: "+14155550123" });
    }).toThrow(expect.objectContaining({ code: "telephony.bad_target" }));
    expect(() => {
      checkTarget(port, { kind: "stream", url: "ws://example.test" });
    }).toThrow(expect.objectContaining({ code: "telephony.bad_target" }));
    expect(() => {
      checkTarget(port, { kind: "stream", url: "wss://example.test" });
    }).not.toThrow();
  });
});

describe("the leg an answer URL carries", () => {
  it("round-trips, including words outside ASCII", () => {
    const leg = {
      connectTo: { kind: "sip", uri: "sip:agent@example.test" },
      disclosure: "नमस्ते, this is Ava, an AI assistant calling for Priya.",
      maxSeconds: 600,
    } as const;
    const encoded = encodeLeg(leg);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(decodeLeg(encoded)).toEqual(leg);
  });

  it("reads nothing from a malformed leg", () => {
    expect(decodeLeg("not-base64-json")).toBeUndefined();
    expect(
      decodeLeg(
        encodeLeg({
          connectTo: { kind: "sip", uri: "x" },
          maxSeconds: 1,
        }).slice(0, 10)
      )
    ).toBeUndefined();
    const wrongKind = btoa(
      JSON.stringify({ connectTo: { kind: "email", to: "x" }, maxSeconds: 1 })
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/u, "");
    expect(decodeLeg(wrongKind)).toBeUndefined();
  });
});
