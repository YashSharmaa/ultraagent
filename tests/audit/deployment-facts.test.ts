/**
 * What a deployment says about itself, from the real config, so a market, a route or an
 * attestation that could not be written down would show up here first.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { deploymentEvents } from "@core/audit/deployment";
import { auditEventSchema } from "@core/audit/events";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree } from "@core/control-plane/overrides";

describe("what a deployment says about itself", () => {
  const checked = validateControlPlane(controlPlaneTree(controlPlane));
  if (!checked.ok) throw new Error(checked.issues.join("\n"));
  const { plane } = checked;
  const events = (now: number) =>
    deploymentEvents({
      plane,
      policyVersion: "v1",
      promptVersion: "prompt-1",
      declarations: [],
      routes: [
        { market: "us", adapter: "openai", route: "reply", model: "m-1" },
      ],
      now,
    });

  it("a fact has a key that says when it is the same fact", () => {
    const rows = events(Date.parse("2026-11-05T00:00:00Z"));
    expect(
      rows.find((row) => row.type === "config.version_loaded")?.dedupeKey
    ).toBe("config:v1");
    expect(
      rows.find((row) => row.type === "ai.prompt_deployed")?.dedupeKey
    ).toBe("prompt:prompt-1");
    expect(
      rows.find((row) => row.type === "ai.model_route_changed")?.dedupeKey
    ).toBe("route:us:openai:reply:m-1");
  });

  it("a process starting is not the same fact as the last one starting", () => {
    expect(
      events(Date.parse("2026-11-05T00:00:00Z")).find(
        (row) => row.type === "audit.logging_started"
      )?.dedupeKey
    ).toBeUndefined();
  });

  it("an attestation nobody has looked at for 90 days is expired, on the record", () => {
    const expired = events(Date.parse("2099-01-01T00:00:00Z")).filter(
      (row) => row.type === "attestation.expired"
    );
    expect(expired.length).toBe(Object.keys(plane.attestations).length);
    expect(expired.length).toBeGreaterThan(0);
  });

  it("every one of them is one the ledger takes", () => {
    for (const row of events(Date.parse("2099-01-01T00:00:00Z"))) {
      expect(auditEventSchema.safeParse(row).success).toBe(true);
    }
  });
});
