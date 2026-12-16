/**
 * A call desk is ready only where the call agent can join the provider's call (cold audit 167):
 * the agent speaks on Twilio's and Exotel's calls through its own integration, and on every other
 * provider through the SIP trunk. A provider whose leg to the agent is a media stream or a bridged
 * number has neither, so its keys alone made a desk that would dial a call nobody speaks on, and
 * `scripts/markets-doctor.ts` printed "ready" for it. Made-up keys, built here; nothing is sent.
 */
import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { callDeskFor } from "../calls";
import type { TelephonyProvider } from "@core/ports/telephony";

/** Every name a definition asks for, filled with a made-up value, and no optional one. */
const madeUp = `test-${"x".repeat(16)}`;

function deskOn(provider: TelephonyProvider) {
  return callDeskFor({
    provider,
    readEnv: (name) =>
      /_HOST$|_RESIDENCY$|_REGION$|_BASE_URL$/u.test(name) ? undefined : madeUp,
    fetch: () => Promise.reject(new Error("Nothing is sent here.")),
    now: () => 0,
    newRef: () => "test",
    prompts: () => Promise.resolve(seedPrompts),
  });
}

describe("a call desk (cold audit 167)", () => {
  it("is not ready where the agent's leg is a stream or a bridged number, and says why", () => {
    for (const provider of [
      "vonage",
      "bandwidth",
      "ozonetel",
      "knowlarity",
    ] as const) {
      expect({ provider, desk: deskOn(provider) }).toMatchObject({
        provider,
        desk: {
          available: false,
          missingEnv: [expect.stringMatching(/^agent leg .+ not wired$/u)],
        },
      });
    }
  });

  it("is ready where the agent joins natively or by the SIP trunk", () => {
    for (const provider of ["twilio", "exotel", "sinch", "plivo"] as const) {
      expect({ provider, available: deskOn(provider).available }).toEqual({
        provider,
        available: true,
      });
    }
  });
});
