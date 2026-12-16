/**
 * What every simulated call must show, whichever provider carried it: the call agent's leg
 * opened, the called party's audio reached it intact (within mu-law's error where the wire is
 * mu-law), the agent's opening reached the called party, and the call ended cleanly.
 */
import { expect } from "vitest";
import { concat, maxError, opening } from "./media";
import type { FakeCallAgent } from "./media";

/** G.711 mu-law's largest step near 8000 is 256; anything past 512 is a broken path. */
const muLawTolerance = 512;

export function expectCleanCall(input: {
  readonly agent: FakeCallAgent;
  readonly provider: string;
  readonly sent: Int16Array;
  readonly calleeHeard: Int16Array;
  readonly lossy: boolean;
  readonly disclosureHeard?: string | undefined;
  readonly endedWith: readonly string[];
}) {
  const call = input.agent.only();
  expect(call.provider).toBe(input.provider);
  const heard = concat(call.heard.map((frame) => frame.pcm16));
  // Every sample the called party sent arrived, in order.
  expect(heard.length).toBeGreaterThanOrEqual(input.sent.length);
  expect(
    maxError(heard.subarray(0, input.sent.length), input.sent)
  ).toBeLessThanOrEqual(input.lossy ? muLawTolerance : 0);
  // The agent said the opening first, and its audio reached the called party.
  expect(call.said[0]).toBe(opening);
  expect(call.said[0]).toMatch(/an AI assistant calling on behalf of/u);
  expect(input.calleeHeard.length).toBeGreaterThanOrEqual(
    (call.sampleRate * 3) / 10
  );
  if (input.disclosureHeard !== undefined) {
    expect(input.disclosureHeard).toMatch(/\bAI\b/u);
  }
  expect(input.endedWith).toContain(call.ended);
  return { call, heardSamples: heard.length };
}
