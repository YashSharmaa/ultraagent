/**
 * A connector's revoke takes a grant back at the vendor, and only takes away: it reaches the
 * vendor whatever the market's switches now say (cold audit 84), and a revoke that took nothing
 * back reaches the caller as `connector.revoke_failed`, whatever the adapter called it (cold
 * audit 16). The disconnect's receipt reads that code alone.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { launchFeatures } from "@config/features";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { PortError } from "@core/ports/common";

/** A made-up client for the fake, built at run time. */
const clientEnv = new Map([
  ["NOTION_OAUTH_CLIENT_ID", ["contract", "client"].join("-")],
  [
    "NOTION_OAUTH_CLIENT_SECRET",
    ["contract", "secret", "x".repeat(8)].join("-"),
  ],
]);

function composeWith(answer: () => Response) {
  const reached: string[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => clientEnv.get(name),
    production: false,
    onObservabilityError: () => undefined,
    fetch: (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      reached.push(url.host + url.pathname);
      return Promise.resolve(answer());
    },
  });
  return { composition, reached };
}

const ctl = () => ({ market: "us", signal: new AbortController().signal });

describe("a connector's revoke", () => {
  it("reaches Notion where the market has its connector off", async () => {
    // The shipped default: the switch is off unless a market turns it on.
    expect(launchFeatures.notionConnector).toBe(false);
    const { composition, reached } = composeWith(() =>
      Response.json({ request_id: "r1" })
    );
    await composition
      .stackFor("us", { asDeployment: true })
      .connectorFor("notion")
      .revoke({ token: "t" }, ctl());
    expect(reached).toEqual(["api.notion.com/v1/oauth/revoke"]);
  });

  it("hands back a revoke that took nothing back as connector.revoke_failed", async () => {
    const { composition } = composeWith(() =>
      Response.json({ error: "unauthorized" }, { status: 401 })
    );
    await expect(
      composition
        .stackFor("us", { asDeployment: true })
        .connectorFor("notion")
        .revoke({ token: "t" }, ctl())
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.revoke_failed"
    );
  });
});
