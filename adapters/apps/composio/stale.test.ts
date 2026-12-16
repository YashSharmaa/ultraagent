/**
 * A snapshot made before a rule tightened (the fresh-eyes check of 2026-11-21, CMX1): the shipped
 * file named SALESFORCE_SEND_MASS_EMAIL's `recipient_ids` as an identifier, so an id a Salesforce
 * read issued could fill who receives a mass email. The port applies the key rules again whenever
 * it loads a snapshot, so a stale one never hands out a recipient key.
 */
import { describe, expect, it, vi } from "vitest";
import { strictAppCallPolicy } from "@core/ports/apps";
import { FakeComposio } from "@tests/helpers/fake-composio";

const salesforce = {
  app: "salesforce",
  name: "Salesforce",
  version: "20261119_00",
  ours: "salesforce",
  connect: ["oauth-managed"],
  managedScopes: [],
  keyFields: [],
  revokeSupported: { key: null, oauth: true },
};

vi.mock("./catalogue/index.json", () => ({
  default: {
    readOn: "2026-11-21",
    source: "a snapshot made before the recipient rule",
    rateLimitPerMinute: 2000,
    absent: [],
    toolkits: [{ ...salesforce, offeredCount: 1, withheldCount: 0 }],
  },
}));

const salesforceFile = vi.hoisted(() => ({
  app: "salesforce",
  version: "20261119_00",
  withheld: [],
  actions: [
    {
      action: "SALESFORCE_SEND_MASS_EMAIL",
      name: "Send mass email",
      summary: "A made-up summary.",
      version: "20261119_00",
      tags: ["createHint", "destructiveHint"],
      argumentKeys: ["body", "subject", "template_id", "recipient_ids"],
      required: ["recipient_ids"],
      identifierArgs: ["template_id", "recipient_ids"],
      identifierOutputs: ["targetObjectId"],
      urlArgs: [],
      schemaHash: "d".repeat(64),
    },
  ],
}));

vi.mock("./catalogue/files", () => ({
  catalogueAppFiles: {
    salesforce: () => Promise.resolve({ default: salesforceFile }),
  },
}));

const { composioAppsDefinition } = await import("./definition");

describe("a stale snapshot", () => {
  it("never hands out a recipient key as an identifier", async () => {
    const key = ["cmp", "test", "x".repeat(16)].join("_");
    const fake = new FakeComposio({ main: key });
    const port = composioAppsDefinition.create({
      env: { COMPOSIO_API_KEY: key },
      fetch: fake.fetch,
      now: () => Date.parse("2026-11-21T03:00:00.000Z"),
      routeFor: () => ({ model: "none" }),
    });
    const ctl = {
      market: "us",
      signal: new AbortController().signal,
      policy: strictAppCallPolicy,
    };
    const [massEmail] = await port.actionsOf({ app: "salesforce" }, ctl);
    expect(massEmail?.argumentKeys).toContain("recipient_ids");
    expect(massEmail?.identifierArgs).toEqual(["template_id"]);
  });
});
