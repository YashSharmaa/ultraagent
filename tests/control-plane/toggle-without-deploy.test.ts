/**
 * The whole toggle path on a real Postgres engine: `pnpm ctl set` writes a row,
 * and a running process picks it up within its refresh window, with no restart.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { controlPlaneDecisions } from "@db/schema/control-plane";
import {
  insertControlPlaneDecisions,
  listControlPlaneOverrides,
} from "@db/services/control-plane";
import { runCtl } from "../../scripts/ctl/commands";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await client.close();
});

describe("toggling without a deploy", () => {
  it("reaches a running process from the command line, and audits the deny", async () => {
    let now = Date.parse("2026-11-10T12:00:00Z");
    const running = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: () => undefined,
      production: true,
      now: () => now,
      refreshMs: 5000,
      readDbOverrides: () => listControlPlaneOverrides(database),
      decisionSink: (rows) => insertControlPlaneDecisions(database, rows),
    });
    const whenOn = await running.source.effective();
    expect(whenOn.plane.markets.au?.channels.imessage?.enabled).toBe(true);

    const output: string[] = [];
    const code = await runCtl(
      [
        "set",
        "markets.au.channels.imessage.enabled",
        "false",
        "--reason",
        "Vendor incident",
      ],
      {
        file: controlPlane,
        registry: adapterRegistry,
        readEnv: () => undefined,
        production: true,
        actor: "operator",
        database,
        print: (line) => output.push(line),
        printError: (line) => output.push(line),
        now: () => now,
      }
    );
    expect(code).toBe(0);

    // Inside the window the running process still answers from its cache.
    now += 1000;
    expect(
      (await running.source.effective()).plane.markets.au?.channels.imessage
        ?.enabled
    ).toBe(true);

    // Just past it, the next read starts a refresh and the toggle lands.
    now += 5000;
    await running.source.effective();
    const whenOff = await running.source.refresh();
    expect(whenOff.plane.markets.au?.channels.imessage?.enabled).toBe(false);
    expect(whenOff.version).not.toBe(whenOn.version);

    // A call on the switched-off channel is refused and leaves an audit row.
    await expect(
      running
        .stackFor("au")
        .channel.say(
          { channel: "imessage", conversationId: "c" },
          [{ text: "my private message" }],
          { idempotencyKey: "k" },
          { market: "au", signal: new AbortController().signal }
        )
    ).rejects.toThrow(/No adapter can serve port "channel"/u);
    await running.flushDecisions();

    const rows = await database.select().from(controlPlaneDecisions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      market: "au",
      port: "channel",
      adapter: "linq-imessage",
      outcome: "deny",
      policyVersion: whenOff.version,
    });
    expect(JSON.stringify(rows)).not.toContain("private message");
  });
});
