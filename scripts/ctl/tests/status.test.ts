/**
 * `pnpm ctl status` on real SQL (decisions MS5 and MS7): a person opens, updates and resolves an
 * incident on the record, a person's post keeps an incident theirs to close, and an address on
 * the founders' alert list waits for its own confirmation like any other.
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import {
  statusIncidents,
  statusIncidentUpdates,
  statusSubscribers,
} from "@db/schema/status";
import { runStatus } from "../status";

const client = new PGlite();
const database = drizzle(client);
const printed: string[] = [];
const key = randomBytes(32).toString("base64");

const context = {
  file: controlPlane,
  database,
  readEnv: (name: string) =>
    name === "SECRET_ENCRYPTION_KEY" ? key : undefined,
  actor: "dana",
  now: () => Date.parse("2026-11-08T12:00:00Z"),
  print: (line: string) => printed.push(line),
};

const options = {
  id: undefined,
  third: undefined,
  components: undefined,
  status: undefined,
  summary: undefined,
  json: false,
};

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

describe("pnpm ctl status", () => {
  it("opens, updates and resolves an incident, each on the timeline under who posted it", async () => {
    await runStatus(context, "open", {
      ...options,
      components: "telegram,imessage",
      summary: "Messages are slow to arrive.",
    });
    const [incident] = await database.select().from(statusIncidents);
    expect(incident).toMatchObject({
      components: ["telegram", "imessage"],
      status: "investigating",
      automatic: false,
      touched: true,
    });
    const id = incident?.id ?? "";
    await runStatus(context, "update", {
      ...options,
      id,
      status: "identified",
      summary: "A provider is delaying deliveries.",
    });
    await runStatus(context, "update", {
      ...options,
      id,
      summary: "Still on it.",
    });
    await runStatus(context, "resolve", {
      ...options,
      id,
      summary: "Deliveries are back to normal.",
    });
    const updates = await database.select().from(statusIncidentUpdates);
    expect(updates.map((update) => [update.status, update.by])).toEqual([
      ["investigating", "operator:dana"],
      ["identified", "operator:dana"],
      ["identified", "operator:dana"],
      ["resolved", "operator:dana"],
    ]);
    await expect(
      runStatus(context, "resolve", { ...options, id, summary: "Again." })
    ).rejects.toThrow("No open incident has that id.");
  });

  it("refuses a component it does not know, and an update with no words", async () => {
    await expect(
      runStatus(context, "open", {
        ...options,
        components: "faxes",
        summary: "x",
      })
    ).rejects.toThrow('"faxes" is not a component');
    await expect(
      runStatus(context, "open", { ...options, components: "models" })
    ).rejects.toThrow("--summary");
  });

  it("puts a founder on the alert list unconfirmed, sealed, and takes them off", async () => {
    await runStatus(context, "alerts", {
      ...options,
      id: "add",
      third: "Founder@Example.com",
    });
    const [row] = await database.select().from(statusSubscribers);
    expect(row).toMatchObject({ list: "operators", confirmedAt: null });
    expect(JSON.stringify(row)).not.toContain("founder@example.com");
    printed.length = 0;
    await runStatus(context, undefined, options);
    expect(printed).toContain(
      "operators list: 0 confirmed, 1 waiting to confirm"
    );
    await runStatus(context, "alerts", {
      ...options,
      id: "remove",
      third: "founder@example.com",
    });
    expect(await database.select().from(statusSubscribers)).toEqual([]);
  });
});
