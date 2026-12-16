/**
 * The monitor tools in chat (decisions MN1 to MN9): setting one up looks once through the gated
 * page read and starts from what is there, a page with no price is said at once, faster than
 * hourly always asks, the cap is said in a line, an event that is not there is refused, and
 * stopping one or all of them is theirs. The price-drop page is a fixture in the shape the page
 * reader hands back; the database is a stand-in at its service boundary.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as EveTools from "eve/tools";
import type { ToolContext } from "eve/tools";
import type { db } from "@db";
import type { CalendarEvent } from "@core/ports/calendar";
import type { ReadablePage } from "@core/ports/page-read";
import type { PageMedia } from "@core/ports/page-media";
import controlPlane from "@config/control-plane";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));

interface Saved {
  id: string;
  label: string;
  status: string;
  everyMinutes: number;
  state: object;
  target: object;
  expiresAt: Date;
  lastHitAt: Date | null;
  kind: string;
}

interface Held {
  readonly saved: Saved[];
  page: ReadablePage | undefined;
  events: CalendarEvent[];
  readonly audited: { type: string; reasonCode?: string }[];
  full: boolean;
  /** Whose grant a call runs on, and the account they have (WA13, CWK7). */
  owner: string | undefined;
  mailbox: "google" | "microsoft";
  readonly providers: string[];
}

/** The database handle a service takes, which these stand-ins never touch. */
type Handle = typeof db;

/** What the Google stand-in hands a call. */
interface FakeGoogle {
  readonly calendar: { listEvents: () => Promise<CalendarEvent[]> };
  readonly mail: { search: () => Promise<[]> };
}

const held = vi.hoisted((): Held => ({
  saved: [],
  page: undefined,
  events: [],
  audited: [],
  full: false,
  owner: undefined,
  mailbox: "google",
  providers: [],
}));
vi.mock("@agent/lib/work/mailbox", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  workMailboxOf: () => Promise.resolve(held.mailbox),
}));

vi.mock("@db/services/scope", () => ({
  ensureScope: () => Promise.resolve(),
}));
// Where they are, for a chaser's time and a fare's dates (WT2, WT5): nobody's row here, so UTC.
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/monitors", () => ({
  createMonitor: (
    _db: Handle,
    input: {
      id: string;
      label: string;
      everyMinutes: number;
      state: object;
      target: { kind: string };
      expiresAt: number;
      afterHit: string;
    }
  ) => {
    if (held.full) return Promise.resolve({ outcome: "full", count: 10 });
    const row: Saved = {
      id: input.id,
      label: input.label,
      status: "active",
      everyMinutes: input.everyMinutes,
      state: input.state,
      target: input.target,
      expiresAt: new Date(input.expiresAt),
      lastHitAt: null,
      kind: input.target.kind,
    };
    held.saved.push(row);
    return Promise.resolve({ outcome: "created", monitor: row });
  },
  listMonitors: () =>
    Promise.resolve(held.saved.filter((row) => row.status === "active")),
  setMonitorStatus: (_db: Handle, input: { id: string; status: string }) => {
    const row = held.saved.find((each) => each.id === input.id);
    if (row) row.status = input.status;
    return Promise.resolve(row);
  },
  stopAllMonitors: () => {
    const live = held.saved.filter((row) => row.status === "active");
    for (const row of live) row.status = "stopped";
    return Promise.resolve(live.map(({ id, label }) => ({ id, label })));
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
  },
}));
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: () =>
    Promise.resolve({
      market: "us",
      channel: "telegram",
      correlationHash: "a".repeat(32),
      traceId: "b".repeat(32),
    }),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        pageRead: {
          read: () =>
            held.page === undefined
              ? Promise.reject(new Error("unreadable"))
              : Promise.resolve(held.page),
        },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/google-workspace/client", () => {
  type Execute<T> = (
    stack: FakeGoogle,
    access: { accessToken: string },
    ctl: Record<string, never>
  ) => Promise<T>;
  const onGoogle = <T>(execute: Execute<T>) =>
    execute(
      {
        calendar: { listEvents: () => Promise.resolve(held.events) },
        mail: { search: () => Promise.resolve([]) },
      },
      { accessToken: "t" },
      {}
    );
  return {
    // Nobody's own grant here unless a case sets one, so a watch reads Google's, as before (WA13).
    connectionOwner: () => held.owner,
    // Their Outlook here is a grant of ours, never one the connection service holds (that is
    // held-outlook-watches.test.ts, OLK29), so a watch keeps the cadence it was asked for.
    heldConnectionOf: () => Promise.resolve(undefined),
    withGoogleAuth: <T>(
      _context: ToolContext,
      _port: string,
      _ability: string,
      execute: Execute<T>
    ) => onGoogle(execute),
    withConnectedAccount: <T>(
      _context: ToolContext,
      provider: string,
      _port: string,
      _ability: string,
      execute: Execute<T>
    ) => {
      held.providers.push(provider);
      return onGoogle(execute);
    },
  };
});
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (_context: ToolContext, read: string) =>
    Promise.resolve(z.json().parse(JSON.parse(read))),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
  slotApproval: () => ({
    request: () => Promise.resolve("not-applicable"),
    prompt: () => "asked",
  }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: (event: { type: string; reasonCode?: string }) => {
    held.audited.push(event);
  },
  logFailure: () => undefined,
}));

const auth = () => ({
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
});

const { default: monitorTools, createMonitorTool } =
  await import("@agent/tools/monitors");

const toolsSchema = z
  .record(z.string(), z.object({ execute: z.instanceof(Function) }))
  .nullable();

async function offered() {
  const resolved: unknown = await evaluateDynamic(
    // SAFETY: the mock above makes a dynamic definition its own resolver, which this calls.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    monitorTools as never,
    dynamicContextFor({ auth: auth() })
  );
  return toolsSchema.parse(resolved) ?? {};
}

/** The price-drop page fixture, as the page reader hands it back: $349, in stock. */
const productMedia: PageMedia = {
  kind: "product",
  url: "https://shop.example/headphones",
  name: "Quiet Comfort Headphones",
  price: { amount: 349, currency: "USD" },
  images: [],
  logos: [],
  inStock: true,
};

const productPage: ReadablePage = {
  url: "https://shop.example/headphones",
  title: "Quiet Comfort Headphones | Shop",
  text: "Quiet Comfort Headphones\n$349.00\nIn stock",
  mediaType: "text/html",
  complete: true,
  media: productMedia,
};

type Request = (context: {
  readonly toolInput: object;
  readonly session: { readonly auth: ReturnType<typeof auth> };
  readonly callId: string;
}) => Promise<string>;

const approvalSchema = z.object({
  approval: z.object({
    request: z.custom<Request>((value) => value instanceof Function),
  }),
});

beforeEach(() => {
  held.saved.length = 0;
  held.audited.length = 0;
  held.page = productPage;
  held.events = [];
  held.full = false;
  held.owner = undefined;
  held.mailbox = "google";
  held.providers.length = 0;
});

describe("monitors in chat", () => {
  // Wave 7 adds briefs, the prep brief and the week's unanswered mail beside them (WT9, WT12).
  it("offers set up and list always, and stopping once there is one to stop", async () => {
    expect(Object.keys(await offered())).toEqual([
      "monitors-create",
      "monitors-list",
      "briefs-set",
      "prep-brief",
      "chasers-find",
    ]);
    const context = toolContextFor({ auth: auth() });
    await (
      await offered()
    )["monitors-create"]?.execute(
      {
        kind: "price",
        label: "Headphones under $300",
        url: productPage.url,
        belowMinor: 30_000,
        currency: "USD",
      },
      context
    );
    expect(Object.keys(await offered())).toEqual([
      "monitors-create",
      "monitors-list",
      "briefs-set",
      "prep-brief",
      "chasers-find",
      "monitors-update",
    ]);
  });

  it("looks once now through the page read, says what it sees, and is hourly for 30 days", async () => {
    const tools = await offered();
    const result: unknown = await tools["monitors-create"]?.execute(
      {
        kind: "price",
        label: "Headphones under $300",
        url: productPage.url,
        belowMinor: 30_000,
        currency: "USD",
      },
      toolContextFor({ auth: auth() })
    );
    expect(result).toMatchObject({
      set: true,
      every: "hourly",
      stopsAfterTelling: true,
      now: { price: "$349.00", inStock: true, alreadyUnder: false },
    });
    const [saved] = held.saved;
    expect(saved?.everyMinutes).toBe(60);
    expect(saved?.state).toMatchObject({
      price: { firstMinor: 34_900, lastMinor: 34_900, currency: "USD" },
    });
    const days =
      ((saved?.expiresAt.getTime() ?? 0) - Date.now()) / (24 * 60 * 60_000);
    expect(Math.round(days)).toBe(30);
    expect(held.audited).toMatchObject([
      { type: "consent.recorded", reasonCode: "monitor_requested" },
    ]);
  });

  it("says at once when a page shows no price, or cannot be read, and saves nothing", async () => {
    const tools = await offered();
    held.page = {
      ...productPage,
      media: { ...productMedia, price: undefined },
    };
    expect(
      await tools["monitors-create"]?.execute(
        { kind: "price", label: "x", url: productPage.url },
        toolContextFor({ auth: auth() })
      )
    ).toMatchObject({ set: false });
    held.page = undefined;
    expect(
      await tools["monitors-create"]?.execute(
        {
          kind: "page",
          label: "x",
          url: productPage.url,
          watchFor: "Sold out",
        },
        toolContextFor({ auth: auth() })
      )
    ).toMatchObject({ set: false });
    expect(held.saved).toEqual([]);
  });

  it("asks every time before checking faster than hourly, and keeps the floor", async () => {
    const approval = approvalSchema.parse(createMonitorTool).approval;
    const asked = await approval.request({
      toolInput: {
        kind: "page",
        label: "x",
        url: productPage.url,
        everyMinutes: 5,
      },
      session: { auth: auth() },
      callId: "c1",
    });
    expect(asked).toBe("user-approval");
    const hourly = await approval.request({
      toolInput: { kind: "page", label: "x", url: productPage.url },
      session: { auth: auth() },
      callId: "c2",
    });
    expect(hourly).toBe("not-applicable");
    const tools = await offered();
    await tools["monitors-create"]?.execute(
      {
        kind: "page",
        label: "Tickets page",
        url: productPage.url,
        everyMinutes: 5,
      },
      { ...toolContextFor({ auth: auth() }), approval: { approved: true } }
    );
    expect(held.saved[0]?.everyMinutes).toBe(15);
  });

  // Round 7's cold check: a chaser closes on the reply with no word, so it would never tell what it
  // read out; a reply watch from someone tells it.
  it("refuses pull on a chaser, in the seed's own words for pull, and takes it on a reply watch from someone", () => {
    const schema = z.instanceof(z.ZodType).parse(createMonitorTool.inputSchema);
    const refused = schema.safeParse({
      kind: "reply",
      label: "Ana's quote",
      from: "Ana",
      pull: ["price"],
      chaseAfterDays: 3,
    });
    expect(refused.success).toBe(false);
    expect(
      refused.error?.issues.map(({ path, message }) => [path, message])
    ).toEqual([
      [
        ["pull"],
        "For reply without a chaser: up to 4 things to read out of it ('price', 'delivery time'). Only what the email says word for word is told.",
      ],
    ]);
    expect(
      schema.safeParse({
        kind: "reply",
        label: "Ana's quote",
        from: "Ana",
        pull: ["price"],
      }).success
    ).toBe(true);
  });

  it("says the cap in a line", async () => {
    held.full = true;
    const tools = await offered();
    const said = z
      .object({ set: z.literal(false), message: z.string() })
      .parse(
        await tools["monitors-create"]?.execute(
          { kind: "reply", label: "Priya's reply", from: "Priya" },
          toolContextFor({ auth: auth() })
        )
      );
    expect(said.message).toContain("10 things being watched");
  });

  it("starts a calendar watch from the event as it is, and refuses an id that is not there", async () => {
    const tools = await offered();
    held.events = [
      {
        id: "ev9",
        summary: "Standup",
        start: "2026-11-11T09:00:00-05:00",
        end: "2026-11-11T09:30:00-05:00",
        location: undefined,
        attendees: [],
        organizer: undefined,
        description: undefined,
        status: "confirmed",
      },
    ];
    expect(
      await tools["monitors-create"]?.execute(
        { kind: "calendar", label: "The 9am standup", eventId: "nope" },
        toolContextFor({ auth: auth() })
      )
    ).toMatchObject({ set: false });
    expect(
      await tools["monitors-create"]?.execute(
        { kind: "calendar", label: "The 9am standup", eventId: "ev9" },
        toolContextFor({ auth: auth() })
      )
    ).toMatchObject({ set: true, now: { summary: "Standup" } });
    expect(held.saved[0]?.state).toMatchObject({
      calendar: { summary: "Standup", start: "2026-11-11T09:00:00-05:00" },
    });
  });

  it("starts a calendar watch in their Outlook calendar where Outlook is what they have (F07)", async () => {
    const tools = await offered();
    held.owner = "user-1";
    held.mailbox = "microsoft";
    held.events = [
      {
        id: "AAMk-ev9",
        summary: "Board call",
        start: "2026-11-20T09:00:00+05:30",
        end: "2026-11-20T10:00:00+05:30",
        location: undefined,
        attendees: [],
        organizer: undefined,
        description: undefined,
        status: "confirmed",
      },
    ];
    expect(
      await tools["monitors-create"]?.execute(
        { kind: "calendar", label: "The board call", eventId: "AAMk-ev9" },
        toolContextFor({ auth: auth() })
      )
    ).toMatchObject({ set: true, now: { summary: "Board call" } });
    expect(held.providers).toEqual(["microsoft"]);
    expect(held.saved[0]?.target).toMatchObject({
      kind: "calendar",
      eventId: "AAMk-ev9",
      mailbox: "microsoft",
    });
  });

  it("lists them as they would see them, and stops one or all", async () => {
    const context = toolContextFor({ auth: auth() });
    const create = (await offered())["monitors-create"];
    await create?.execute(
      { kind: "reply", label: "Priya's reply", from: "Priya" },
      context
    );
    await create?.execute(
      {
        kind: "page",
        label: "Tickets page",
        url: productPage.url,
        watchFor: "Tickets",
      },
      context
    );
    const tools = await offered();
    const listed = z
      .object({ asTheyWouldSeeIt: z.string() })
      .parse(await tools["monitors-list"]?.execute({}, context));
    expect(listed.asTheyWouldSeeIt).toContain("1. Priya's reply (hourly)");
    const [first] = held.saved;
    expect(
      await tools["monitors-update"]?.execute(
        { id: first?.id, status: "stopped" },
        context
      )
    ).toMatchObject({ label: "Priya's reply", status: "stopped" });
    expect(
      await tools["monitors-update"]?.execute(
        { all: true, status: "stopped" },
        context
      )
    ).toEqual({ stopped: ["Tickets page"] });
  });
});
