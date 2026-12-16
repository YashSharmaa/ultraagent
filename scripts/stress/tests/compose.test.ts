/**
 * The stress-only compose override (decision LS15): the simulator channel on loopback only, one
 * agent replica for its one port, every vendor call through the harness, no ingress, and nothing
 * real in the made-up environment it is checked with.
 */
import { describe, expect, it } from "vitest";
import { madeUpEnvironment, stressOverride } from "../compose";

describe("the stress override", () => {
  const override = stressOverride();

  it("opens the simulator channel on loopback alone, with one agent replica", () => {
    expect(override).toContain('"127.0.0.1:3100:3100"');
    expect(override).not.toMatch(/"0\.0\.0\.0:|"3100:3100"/u);
    expect(override).toContain("replicas: 1");
  });

  it("sends every vendor call through the harness, and leaves the ingress out", () => {
    expect(override.match(/EGRESS_TRACE_PROXY/gu)).toHaveLength(3);
    expect(override).toMatch(/ingress:\n {4}profiles:\n {6}- off/u);
  });

  it("is checked with made-up values only", () => {
    for (const line of madeUpEnvironment("http://host.docker.internal:1").split(
      "\n"
    )) {
      if (
        line === "" ||
        line.startsWith("STRESS_FRONT_URL") ||
        line.startsWith("BROWSER_MAX_OPEN")
      )
        continue;
      expect(line).toMatch(/not-real|localhost/u);
    }
  });
});
