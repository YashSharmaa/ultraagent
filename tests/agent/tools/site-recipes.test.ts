/**
 * The routes saved through sites, in chat (decision REC5): offered only to someone who has one in
 * their market, listed with nothing of their details, deleted when they ask, by site or all, each
 * deletion on the ledger by its id and never by a step, and nothing deleted on a vague ask.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { db } from "@db";
import { z } from "zod";
import type * as EveTools from "eve/tools";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));

interface Row {
  id: string;
  site: string;
  flow: string;
  status: string;
  successes: number;
}
interface Audited {
  type: string;
  target?: { id: string };
}
const held = vi.hoisted(() => {
  const rows: Row[] = [];
  const deleted: { market: string; site?: string; flow?: string }[] = [];
  const audited: Audited[] = [];
  return { rows, deleted, audited };
});

/** The database handle a service takes, which these stand-ins never touch. */
type Handle = typeof db;

vi.mock("@db/services/recipes", () => ({
  recipesOf: (_db: Handle, scope: { userId: string }, market: string) =>
    Promise.resolve(
      scope.userId === "better-auth:user-1" && market === "us" ? held.rows : []
    ),
  deleteRecipes: (
    _db: Handle,
    input: { market: string; site?: string; flow?: string }
  ) => {
    held.deleted.push(input);
    const gone = held.rows.filter(
      (row) =>
        (input.site === undefined || row.site === input.site) &&
        (input.flow === undefined || row.flow === input.flow)
    );
    held.rows = held.rows.filter((row) => !gone.includes(row));
    return Promise.resolve(gone);
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: (event: { type: string; target?: { id: string } }) => {
    held.audited.push(event);
  },
}));

const auth = (market = "us") => ({
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market,
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
});

const { default: siteRecipes } = await import("@agent/tools/site_recipes");

async function offered(market = "us") {
  const resolved: unknown = await evaluateDynamic(
    // SAFETY: the mock above makes a dynamic definition its own resolver, which this calls.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    siteRecipes as never,
    dynamicContextFor({ auth: auth(market) })
  );
  return z
    .record(
      z.string(),
      z.object({
        execute: z.instanceof(Function),
      })
    )
    .nullable()
    .parse(resolved);
}

beforeEach(() => {
  held.rows = [
    {
      id: "r1",
      site: "book.example",
      flow: "book_table",
      status: "active",
      successes: 2,
    },
    {
      id: "r2",
      site: "book.example",
      flow: "cancel_table",
      status: "stale",
      successes: 0,
    },
    {
      id: "r3",
      site: "other.example",
      flow: "check_hours",
      status: "active",
      successes: 1,
    },
  ];
  held.deleted.length = 0;
  held.audited.length = 0;
});

describe("saved routes in chat", () => {
  it("are offered only to someone who has one in their market", async () => {
    expect(Object.keys((await offered()) ?? {})).toEqual([
      "site-recipes-list",
      "site-recipes-delete",
    ]);
    expect(await offered("au")).toBeNull();
  });

  it("are listed by site and flow, and deleted by site or all when they ask", async () => {
    const tools = await offered();
    const context = toolContextFor({ auth: auth() });
    expect(
      await tools?.["site-recipes-list"]?.execute({}, context)
    ).toMatchObject({
      saved: [
        {
          site: "book.example",
          flow: "book table",
          in_use: true,
          times_used: 2,
        },
        { site: "book.example", flow: "cancel table", in_use: false },
        { site: "other.example", flow: "check hours", in_use: true },
      ],
    });
    // Nothing goes on a vague ask.
    expect(
      await tools?.["site-recipes-delete"]?.execute({}, context)
    ).toMatchObject({
      deleted: 0,
    });
    expect(held.deleted).toEqual([]);
    // A site as they typed it, an address included.
    expect(
      await tools?.["site-recipes-delete"]?.execute(
        { site: "https://www.book.example/tables" },
        context
      )
    ).toEqual({ deleted: 2, sites: ["book.example"] });
    expect(held.audited.map(({ type, target }) => [type, target?.id])).toEqual([
      ["browser.recipe_deleted", "r1"],
      ["browser.recipe_deleted", "r2"],
    ]);
    expect(
      await tools?.["site-recipes-delete"]?.execute({ all: true }, context)
    ).toEqual({ deleted: 1, sites: ["other.example"] });
  });
});
