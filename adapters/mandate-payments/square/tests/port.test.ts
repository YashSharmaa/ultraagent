import { describe, expect, it } from "vitest";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { AdapterDeps } from "@core/ports/common";
import {
  describeMandatePassLines,
  testCtl,
} from "@tests/helpers/mandate-rails";
import { squareDefinition, squareRail } from "../definition";
import { createSquarePort } from "../port";
import { fakeSquare } from "./wire";

function deps(
  fetch: typeof globalThis.fetch,
  clock: { now: number }
): AdapterDeps {
  return {
    env: { SQUARE_ACCESS_TOKEN: "square-sandbox-token-for-tests" },
    fetch,
    routeFor: () => {
      throw new Error("No model here.");
    },
    now: () => clock.now,
  };
}

describe("square, behind the mandate payments port", () => {
  describeMandatePassLines({
    name: "square",
    country: "US",
    market: "us",
    currency: "USD",
    smallMinor: 4_000,
    build: () => {
      const clock = { now: Date.parse("2026-11-14T10:00:00Z") };
      const wire = fakeSquare();
      const port = createSquarePort(deps(wire.fetch, clock));
      return {
        port,
        fake: wire.fake,
        clock,
        completeSetup: async (start) => {
          // Our card page: Square's fields take the card, and the page files the token it got.
          const setupRef = new URL(start.url).searchParams.get("setup") ?? "";
          if (setupRef !== start.setupRef)
            throw new Error("The card page lost the setup.");
          await port.saveCard(
            { setupRef, sourceId: wire.typeCard() },
            testCtl("us")
          );
        },
      };
    },
  });

  it("declares its data handling, and serves the countries Square does", () => {
    expect(() =>
      dataHandlingSchema.parse({
        ...squareDefinition.handling,
        port: "mandate-payments",
      })
    ).not.toThrow();
    expect(squareDefinition.port).toBe("mandate-payments");
    expect(squareRail.countries).toEqual(expect.arrayContaining(["US", "AU"]));
  });

  it("talks to the sandbox until the live switch is on, with the key in a header only", async () => {
    const clock = { now: Date.now() };
    const wire = fakeSquare();
    const port = createSquarePort(deps(wire.fetch, clock));
    await port.startSetup(
      {
        setupId: "a".repeat(64),
        maxAmount: { amountMinor: 100, currency: "USD" },
        expiresAt: "2027-01-01T00:00:00Z",
        description: "Test",
        returnUrl: "https://agent.example/back",
      },
      testCtl("us")
    );
    expect(wire.seen[0]?.headers.get("square-version")).toMatch(
      /^\d{4}-\d{2}-\d{2}$/u
    );
    expect(JSON.stringify(wire.seen[0]?.body)).not.toContain(
      "square-sandbox-token-for-tests"
    );
    // Nothing about the person goes when they gave no email.
    expect(wire.seen[0]?.body).toMatchObject({
      company_name: "Saved for agent payments",
    });
  });

  it("refuses to pay a partner, since Square pays only our own account", async () => {
    const wire = fakeSquare();
    const port = createSquarePort(deps(wire.fetch, { now: 0 }));
    expect(port.partnerPayouts).toBe(false);
    await expect(
      port.charge(
        {
          token: {
            provider: "square",
            tokenRef: "ccof:1",
            display: "Visa ending 1111",
            kind: "card",
            instant: true,
          },
          amount: { amountMinor: 100, currency: "USD" },
          description: "x",
          idempotencyKey: "k".repeat(64),
          destination: { kind: "partner", accountRef: "acct" },
        },
        testCtl("us")
      )
    ).rejects.toThrow(/own account/u);
    expect(wire.fake.charges()).toBe(0);
  });
});
