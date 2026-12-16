/**
 * "Did you send that?" from the ledger (decision WQ1): the rows that could be it, under every chat
 * of theirs, never crowded out by a thousand reads (findings 59 and 65 of the cold audit). Real
 * SQL and a real signed ledger.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { drizzle } from "drizzle-orm/pglite";
import controlPlane from "@config/control-plane";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { readAuditKeyring } from "@db/services/audit/keys";
import { subjectHash } from "@shared/identity/subject-hash";
import { aPersonWhoUsedEverything, freshDatabase } from "./fixtures";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
}
const state = vi.hoisted((): Hoisted => ({}));
vi.mock("@db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get db() {
    return state.database;
  },
}));

const { whetherWeDidText } = await import("@agent/lib/rights/desk");

const context = freshDatabase();
const { client, database } = context;
const { privateKey } = generateKeyPairSync("ed25519");
const { keyring } = readAuditKeyring(
  (name) =>
    ({
      AUDIT_MASTER_KEY: randomBytes(32).toString("base64"),
      AUDIT_SIGNING_KEY: privateKey
        .export({ format: "der", type: "pkcs8" })
        .subarray(-32)
        .toString("base64"),
    })[name],
  false
);
const notSent = controlPlane.copy.rights.didNotSent;

beforeAll(async () => {
  await context.migrated();
  state.database = database;
});

afterAll(async () => {
  await client.close();
});

async function record(subject: string, type: "send.third_party" | "web.read") {
  await appendAuditEvent(
    database,
    { type, actor: { kind: "system" }, subject },
    { keyring, now: Date.now }
  );
}

describe("whether we sent something", () => {
  // A thousand hash-chained ledger rows, written one after another: a budget of its own under load.
  it(
    "finds the one send behind a thousand reads (finding 59)",
    { timeout: 30_000 },
    async () => {
      const person = await aPersonWhoUsedEverything(context, {
        externalId: "did-59",
        word: "did59word",
      });
      const subject = subjectHash("simulator", "did-59");
      await record(subject, "send.third_party");
      for (let read = 0; read < 1000; read += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One chain, in order.
        await record(subject, "web.read");
      }
      const said = await whetherWeDidText(
        { subject, userId: person.userId },
        "sent"
      );
      expect(said, "a send was buried under reads and answered no").not.toBe(
        notSent.replaceAll("{{name}}", controlPlane.product.name)
      );
      expect(said).not.toContain("didn't send");
    }
  );

  // Scenario 32 and the cold check of SXS2-C2-15: a hold nobody else was on is no send, and a hold
  // whose guests the calendar invited is said as what it was.
  it("answers no for a calendar hold that reached nobody, and names one that invited guests", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "did-32",
      word: "did32word",
    });
    const subject = subjectHash("simulator", "did-32");
    const hold = (call: string, itemCount: number) =>
      appendAuditEvent(
        database,
        {
          type: "action.irreversible_done",
          actor: { kind: "agent" },
          subject,
          effectClass: "irreversible",
          target: { kind: "tool_call", id: call },
          decision: "completed",
          reasonCode: "calendar-create-event",
          itemCount,
        },
        { keyring, now: Date.now }
      );
    await hold("hold-1", 0);
    await hold("hold-2", 0);
    const asked = () =>
      whetherWeDidText({ subject, userId: person.userId }, "sent");
    expect(await asked()).toBe(
      notSent.replaceAll("{{name}}", controlPlane.product.name)
    );
    await hold("hold-3", 2);
    const said = await asked();
    expect(said).not.toBe(
      notSent.replaceAll("{{name}}", controlPlane.product.name)
    );
    expect(said).toContain(
      "Added an event to your calendar and invited 2 guests."
    );
  });

  it("finds a send recorded under their other chat (finding 65)", async () => {
    const person = await aPersonWhoUsedEverything(context, {
      externalId: "did-65",
      word: "did65word",
    });
    await client.query(
      `INSERT INTO channel_identities (channel, external_id, user_id, market, method) VALUES ('telegram', 'did-65-tg', $1, 'us', 'linked')`,
      [person.userId]
    );
    await record(subjectHash("telegram", "did-65-tg"), "send.third_party");
    const said = await whetherWeDidText(
      { subject: subjectHash("simulator", "did-65"), userId: person.userId },
      "sent"
    );
    expect(said, "a send on their other chat was answered no").not.toBe(
      notSent.replaceAll("{{name}}", controlPlane.product.name)
    );
  });
});
