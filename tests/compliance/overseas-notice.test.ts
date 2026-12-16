/**
 * What `trust.vendor_countries` rests on (`au-privacy-act/overseas-recipients-notice`): the public
 * record's vendor table is each adapter's own declaration, with where it processes and keeps data,
 * and the consent step links that page before anything is sent anywhere. Research readings,
 * not legal advice. Decision LB7.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { publicStatement } from "@core/compliance/public-record";
import { onboardingText, withTrustLink } from "@core/turn/entry";

describe("the overseas recipients notice", () => {
  it("lists each vendor from its own declaration, with where it processes and keeps data", async () => {
    const world = await createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: true,
      readEnv: (name) =>
        name === "OPENAI_API_KEY" ? "a-secret-value" : undefined,
    }).world();
    const statement = publicStatement(world);
    const declared = new Map(
      adapterRegistry.map((definition) => [
        definition.handling.adapterId,
        definition.handling,
      ])
    );
    expect(
      statement.vendors.length + statement.ownSystems.length
    ).toBeGreaterThan(0);
    for (const line of [...statement.vendors, ...statement.ownSystems]) {
      expect(line.handling).toEqual(declared.get(line.adapter));
      expect(line.handling.processing).toBeDefined();
      expect(line.handling.atRest).toBeDefined();
    }
  });

  it("links that page in the consent step, and says what it holds", () => {
    const asked = onboardingText(controlPlane, "consent", {
      trust: "https://agent.example/trust",
    });
    expect(asked).toContain("https://agent.example/trust");
    expect(asked).toMatch(/countries/u);
    expect(asked).toMatch(/kept/u);
    expect(asked.endsWith("Okay to go ahead?")).toBe(true);
  });

  it("drops the sentence rather than show a broken link where no page can be named", () => {
    const asked = onboardingText(controlPlane, "consent");
    expect(asked).not.toContain("{{trust}}");
    expect(asked.endsWith("Okay to go ahead?")).toBe(true);
    expect(withTrustLink("No link here.", undefined)).toBe("No link here.");
  });
});
