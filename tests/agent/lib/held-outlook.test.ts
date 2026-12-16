/**
 * An Outlook connected through the app-connection service, on the agent's side (OLK2, OLK5, OLK8):
 * a call on Microsoft's mail or calendar runs on it only when no Microsoft account of ours stands
 * in any state and the call names no account but "primary"; it carries where the account is held
 * and a hold, never a token; its refusals are fixed lines or a lapsed connection, marked so; the
 * work desk's mailbox picks it; and the hold stops at the month's relayed calls. The account rows,
 * the counter and the call itself are the boundaries faked. Made-up people only.
 */
import { describe, expect, it, vi } from "vitest";
import { appCatalogue } from "@config/settings";
import { appErrorCodes } from "@core/ports/apps";
import { PortError } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type * as Caps from "@agent/lib/apps/run/caps";
import type * as Tasks from "@db/services/tasks";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

interface State {
  own: { provider: string; status: string; account: string }[];
  row: { app: string; ownerRef: string; accountId: string } | undefined;
  states: Map<string, string>;
  marked: string[];
  scheduled: boolean[];
  /** Root tasks whose origin is a turn of the person's own, as the database answers it. */
  turnRoots: Set<string>;
}
const state = vi.hoisted((): State => ({
  own: [],
  row: undefined,
  states: new Map(),
  marked: [],
  scheduled: [],
  turnRoots: new Set(),
}));

vi.mock("@db", () => ({ db: {} }));
// A tool's own way in: the market's gate and its control, and no reconnect line to add.
vi.mock("@agent/lib/turn-stack", () => ({
  requirePort: () => Promise.resolve(),
  turnStack: () =>
    Promise.resolve({
      // Our client can ask Microsoft for everything, so "not connected" is said as itself.
      stack: {
        connectorFor: () => ({ unaskable: () => Promise.resolve([]) }),
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/google-workspace/reconnect", () => ({
  reconnectLine: () => Promise.resolve("none"),
}));
vi.mock("@db/services/tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof Tasks>()),
  workAnswersTheirTurn: (
    ...[, rootId]: Parameters<typeof Tasks.workAnswersTheirTurn>
  ) => Promise.resolve(state.turnRoots.has(rootId)),
}));
vi.mock("@db/services/connectors", () => ({
  listConnectorAccounts: async (_userId: string, provider?: string) =>
    state.own.filter(
      (row) => provider === undefined || row.provider === provider
    ),
  readConnectorAccount: async (_userId: string, provider: string) => {
    const own = state.own.find((row) => row.provider === provider);
    return own === undefined
      ? undefined
      : {
          ...own,
          abilities: ["mail.read"],
          accessToken: "made-up",
          accessExpiresAt: Date.now() + 3_600_000,
        };
  },
  renewConnectorAccount: async () => undefined,
}));
vi.mock("@db/services/app-connections", () => ({
  // Its first read is the operators' count (OLK23), read in its own test.
  claimFirstRead: async () => undefined,
  activeAppAccount: async (_userId: string, app: string) =>
    state.row?.app === app && state.states.get(app) === "active"
      ? state.row
      : undefined,
  appStatesOf: async () => state.states,
  markAppReconnect: async (_userId: string, app: string) => {
    state.marked.push(app);
  },
}));
// The real registry on its deployed seeds: a too-large answer's line as production words it.
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly market: string;
      readonly population?: string | undefined;
    }) =>
      seedRegistry.forTurn(turn.turnKey, {
        market: turn.market,
        population: turn.population,
      }),
  };
});
vi.mock("@agent/lib/apps/run/caps", async (importOriginal) => {
  const real = await importOriginal<typeof Caps>();
  return {
    ...real,
    relayHold: (input: Parameters<typeof real.relayHold>[0]) => {
      state.scheduled.push(input.scheduled);
      return real.relayHold(input);
    },
  };
});

const client = await import("@agent/lib/google-workspace/client");
const { relayHold } = await import("@agent/lib/apps/run/caps");
const { heldOutlookWords } = await import("@agent/lib/apps/run/refusals");
const { workMailboxOf } = await import("@agent/lib/work/mailbox");

const owner = `u_${"e".repeat(64)}`;

/** A relayed call whose answer came back past the read cap (RLY51). */
const tooLarge = () =>
  Promise.reject(new PortError(appErrorCodes.tooLarge, "Too large."));

/** What a call was refused with, as the test reads it; undefined where it went through. */
async function refusalOf<T>(running: Promise<T>): Promise<Error | undefined> {
  try {
    await running;
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : undefined;
  }
}

function reset(input: Partial<State> = {}) {
  state.own = input.own ?? [];
  state.row = input.row ?? {
    app: "outlook",
    ownerRef: owner,
    accountId: "ca_1",
  };
  state.states = input.states ?? new Map([["outlook", "active"]]);
  state.marked = [];
  state.scheduled = [];
  state.turnRoots = new Set();
}

function call(
  execute: (access: ConnectorAccess) => Promise<string>,
  extra: {
    readonly account?: string;
    readonly asked?: boolean;
    readonly ability?: "mail.read" | "mail.send";
  } = {}
) {
  return client.onConnectedAccount({
    userId: "user-1",
    provider: "microsoft",
    // SAFETY: the held branch hands the stack to `execute`; today's path asks only what its client
    // cannot ask for yet, which here is nothing.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stack with one read on it.
    stack: {
      connectorFor: () => ({ unaskable: () => Promise.resolve([]) }),
    } as never,
    ability: extra.ability ?? "mail.read",
    ctl: () => ({ market: "us", signal: new AbortController().signal }),
    account: extra.account,
    asked:
      extra.asked === undefined
        ? undefined
        : () => Promise.resolve(extra.asked === true),
    execute: (_stack, access) => execute(access),
  });
}

describe("a call on an Outlook the connection service holds", () => {
  it("runs with where it is held and a hold, never a token, counted apart unless a person asked", async () => {
    reset();
    const seen: ConnectorAccess[] = [];
    await call(async (access) => {
      seen.push(access);
      return "read";
    });
    expect(seen[0]).toMatchObject({
      accessToken: "",
      provider: "microsoft",
      heldAt: { app: "outlook", owner, accountId: "ca_1" },
    });
    expect(seen[0]?.heldAt?.hold).toBeDefined();
    await call(async () => "read", { asked: true });
    expect(state.scheduled).toEqual([true, false]);
  });

  it("says a refused sign-in as a lapsed connection and marks the row, and a row needing it says so first", async () => {
    for (const refusal of ["connector.unauthorized", appErrorCodes.reconnect]) {
      reset();
      // oxlint-disable-next-line eslint/no-await-in-loop -- One refusal at a time, each fresh.
      const cause = await refusalOf(
        call(() => Promise.reject(new PortError(refusal, "Refused.")))
      );
      expect(client.lapsedProviderOf(cause)).toBe("microsoft");
      expect(state.marked).toEqual(["outlook"]);
    }
    reset({ states: new Map([["outlook", "reconnect"]]) });
    let ran = false;
    const lapsed = await refusalOf(
      call(async () => {
        ran = true;
        return "read";
      })
    );
    expect(ran).toBe(false);
    expect(client.lapsedProviderOf(lapsed)).toBe("microsoft");
    // Before anything is asked, the same lapsed line.
    const lacks = await client.connectionLacks(
      toolContextFor({
        // SAFETY: connectionLacks reads only the principal's id off the session's auth.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A principal with its id alone.
        auth: {
          current: { principalId: "better-auth:user-1" },
          initiator: null,
        } as never,
      }),
      "microsoft",
      ["mail.send"],
      "send it"
    );
    expect(lacks).toMatch(/lapsed/u);
  });

  it("gives a 403 its fixed line, and every other refusal of the relay fixed words", async () => {
    reset();
    const forbidden = await refusalOf(
      call(() => Promise.reject(new PortError("connector.forbidden", "No.")))
    );
    expect(client.connectionWordsOf(forbidden)).toBe(
      heldOutlookWords.forbidden
    );
    // Refused before anything left: a file can't go through here, so nothing was sent.
    const withheld = await refusalOf(
      call(
        () =>
          Promise.reject(new PortError(appErrorCodes.fileWithheld, "File.")),
        { ability: "mail.send" }
      )
    );
    expect(client.connectionWordsOf(withheld)).toBe(heldOutlookWords.file);
    // Outlook took the change and its answer held a file: it is never said as a file not sent, and
    // never run again (the cold check's finding, 2026-11-27).
    const answered = await refusalOf(
      call(
        () => Promise.reject(new PortError(appErrorCodes.fileRefused, "File.")),
        { ability: "mail.send" }
      )
    );
    expect(client.connectionWordsOf(answered)).toBe(
      heldOutlookWords.answerUnread
    );
    expect(client.connectionWordsOf(answered)).not.toMatch(/without the file/u);
    // A read whose answer held a file: nothing of it is handed over, and nothing is asked of them.
    const read = await refusalOf(
      call(() =>
        Promise.reject(new PortError(appErrorCodes.fileRefused, "File."))
      )
    );
    expect(client.connectionWordsOf(read)).toMatch(/carried a file/u);
    expect(client.connectionWordsOf(read)).not.toMatch(/without the file/u);
    const unanswered = await refusalOf(
      call(
        () => Promise.reject(new PortError(appErrorCodes.unavailable, "Lost.")),
        { ability: "mail.send" }
      )
    );
    expect(client.connectionWordsOf(unanswered)).toBe(
      heldOutlookWords.unanswered
    );
    expect(client.connectionWordsOf(unanswered)).not.toMatch(/composio/iu);
  });

  it("says an answer past the read cap as its own outcome: a read asks for less, a change may have gone through, and neither is 'nothing was done' (RLY51)", async () => {
    reset();
    const read = await refusalOf(call(tooLarge));
    const readWords = client.connectionWordsOf(read) ?? "";
    expect(readWords).toMatch(/too much to read at once/u);
    expect(readWords).not.toMatch(/nothing was done/u);
    // Its code is kept, so a count asks again smaller rather than taking it as their connection's.
    expect(client.answerTooLarge(read)).toBe(true);
    const sent = await refusalOf(call(tooLarge, { ability: "mail.send" }));
    const sentWords = client.connectionWordsOf(sent) ?? "";
    expect(sentWords).toMatch(/may have gone through/u);
    expect(sentWords).toMatch(/Do not run it again yourself/u);
    expect(sentWords).not.toMatch(/nothing was done/u);
    // Anything else is no answer too large.
    const unanswered = await refusalOf(
      call(() =>
        Promise.reject(new PortError(appErrorCodes.unavailable, "Lost."))
      )
    );
    expect(client.answerTooLarge(unanswered)).toBe(false);
    expect(
      client.answerTooLarge(new PortError("connector.too_large", "Big."))
    ).toBe(true);
  });

  it("keeps today's path for a named account, and for anyone with a Microsoft account of ours in any state", async () => {
    reset();
    let ran = false;
    const named = await refusalOf(
      call(
        async () => {
          ran = true;
          return "read";
        },
        { account: "work" }
      )
    );
    expect(ran).toBe(false);
    expect(client.connectionWordsOf(named)).toMatch(/have not connected/u);
    reset({
      own: [{ provider: "microsoft", status: "lapsed", account: "primary" }],
    });
    const ours = await refusalOf(
      call(async () => {
        ran = true;
        return "read";
      })
    );
    expect(ran).toBe(false);
    expect(client.lapsedProviderOf(ours)).toBe("microsoft");
    expect(state.scheduled).toEqual([]);
  });
});

/** A session's auth as one caller of each kind writes it: the person, plus its own attributes. */
function sessionOf(
  authenticator: string,
  attributes: Readonly<Record<string, string>> = {},
  answeredBy?: string
) {
  const caller = {
    authenticator,
    principalId: "better-auth:user-1",
    principalType: "user" as const,
    attributes,
  };
  return toolContextFor({
    auth: {
      current:
        answeredBy === undefined
          ? caller
          : { ...caller, authenticator: answeredBy, attributes: {} },
      initiator: caller,
    },
  });
}

/** A job's worker, as `taskWorkerAuth` writes it, for a job whose root is `rootId`. */
const workerOf = (rootId: string) =>
  sessionOf("task-worker", {
    taskId: "00000000-0000-4000-8000-000000000001",
    rootId,
    attempt: "1",
    market: "us",
    channel: "telegram",
    subjectHash: "subject-1",
    traceId: "trace-1",
    grantedTools: "outlook-search",
    kind: "connector",
  });

describe("which calls count as a person's own ask (OLK5, OLK18)", () => {
  const read = (ctx: ReturnType<typeof sessionOf>) =>
    client.withConnectedAccount(
      ctx,
      "microsoft",
      "mail",
      "mail.read",
      async () => "read"
    );
  const asTurn = toolContextFor({
    auth: {
      current: messagingAuth({
        userId: "user-1",
        channel: "telegram",
        conversationId: "00000000-0000-4000-8000-00000000000a",
        conversation: { channel: "telegram", conversationId: "chat-1" },
        market: "us",
        route: "chat",
        turnKey: "turn-1",
        inboundId: 7n,
        subjectHash: "subject-1",
      }),
      initiator: null,
    },
  });

  it("counts a person's own turn and a job their turn started as asked", async () => {
    reset();
    state.turnRoots = new Set(["00000000-0000-4000-8000-0000000000aa"]);
    await read(asTurn);
    await read(workerOf("00000000-0000-4000-8000-0000000000aa"));
    expect(state.scheduled).toEqual([false, false]);
  });

  // The cold check of 2026-11-27: a routine's Outlook tools went through `withConnectedAccount`,
  // which said every call was asked, so a daily routine spent the month a person's asks rely on.
  it("counts a routine, its answered question, a job no turn of theirs started and an unknown caller as background", async () => {
    reset();
    const routine = { conversationChannel: "telegram", conversationId: "c-1" };
    await read(sessionOf("scheduled-worker", routine));
    await read(sessionOf("scheduled-worker", routine, "scheduled-input"));
    await read(sessionOf("scheduled-result"));
    await read(workerOf("00000000-0000-4000-8000-0000000000bb"));
    await read(sessionOf("someone-new"));
    expect(state.scheduled).toEqual([true, true, true, true, true]);
  });
});

describe("a reader for them, where they have no account (OLK21, acceptance run 58)", () => {
  const read = (ctx: ReturnType<typeof sessionOf>) =>
    client.withConnectedAccount(
      ctx,
      "microsoft",
      "mail",
      "mail.read",
      async () => "read"
    );

  // Run 58: a connector job's worker for someone who uses Gmail called an Outlook tool, was told to
  // send a connect link it cannot send, and wrote "I couldn't find out: Outlook is not connected."
  it("tells a job's worker and a routine to leave an account they do not have out, and a turn to offer it", async () => {
    reset({ states: new Map() });
    const routine = { conversationChannel: "telegram", conversationId: "c-1" };
    for (const reader of [
      workerOf("00000000-0000-4000-8000-0000000000cc"),
      sessionOf("scheduled-worker", routine),
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One reader at a time.
      const told = client.connectionWordsOf(await refusalOf(read(reader)));
      expect(told).toContain(
        "Say nothing about Microsoft (Outlook) in what you hand back unless their ask named it"
      );
      expect(told).not.toContain("connect-account");
    }
    const asTurn = sessionOf("messaging", {});
    const turnTold = client.connectionWordsOf(await refusalOf(read(asTurn)));
    expect(turnTold).toContain(
      'call connect-account with provider "microsoft"'
    );
  });

  // The mail desk's tools and a code job's bring take Gmail when no provider is named: "they have
  // not connected a Google account" had the model offer a Google link to someone on Outlook (OLK24).
  it("tells a turn that asked Gmail of someone whose mailbox is Outlook to ask Outlook, and to offer no Google link", async () => {
    reset();
    const asTurn = sessionOf("messaging", {});
    for (const port of ["mail", "calendar"] as const) {
      const told = client.connectionWordsOf(
        // oxlint-disable-next-line eslint/no-await-in-loop -- One port at a time.
        await refusalOf(
          client.withConnectedAccount(
            asTurn,
            "google",
            port,
            port === "mail" ? "mail.read" : "calendar.read",
            async () => "read"
          )
        )
      );
      expect(told).toContain(
        'Make the same call again on that one ("microsoft")'
      );
      expect(told).toContain("offer them no Google link");
      expect(told).not.toContain("google-connect");
    }
    // A job's worker reading Gmail for them is pointed at Outlook too, and says nothing of Google.
    const workerTold = client.connectionWordsOf(
      await refusalOf(
        client.withConnectedAccount(
          workerOf("00000000-0000-4000-8000-0000000000dd"),
          "google",
          "mail",
          "mail.read",
          async () => "read"
        )
      )
    );
    expect(workerTold).toContain(
      'Make the same call again on that one ("microsoft")'
    );
    expect(workerTold).toContain(
      "say nothing about Google in what you hand back unless their ask named it"
    );
    // With no Outlook either, it is as before: their Google account is what to connect.
    reset({ states: new Map() });
    const none = client.connectionWordsOf(
      await refusalOf(
        client.withConnectedAccount(
          asTurn,
          "google",
          "mail",
          "mail.read",
          async () => "read"
        )
      )
    );
    expect(none).toContain("google-connect");
  });
});

describe("the work desk's mailbox", () => {
  it("picks an Outlook the connection service holds when no account of ours works", async () => {
    reset();
    expect(await workMailboxOf("user-1")).toBe("microsoft");
    reset({ states: new Map([["outlook", "reconnect"]]) });
    expect(await workMailboxOf("user-1")).toBe("google");
    reset({
      own: [{ provider: "google", status: "active", account: "primary" }],
    });
    expect(await workMailboxOf("user-1")).toBe("google");
  });
});

/** One counter's key: its door, its source and its window. */
const keyOf = (slot: Caps.CounterSlot) =>
  `${slot.door}\n${slot.source}\n${slot.windowStart.toISOString()}`;

/** The counters, in memory: each taken only within its ceiling, as the database's are. */
function memoryCounter() {
  const held = new Map<string, number>();
  const counter: Caps.WindowCounter = {
    take: (slot, amount, ceiling) => {
      const now = held.get(keyOf(slot)) ?? 0;
      if (now + amount > ceiling) return Promise.resolve(false);
      held.set(keyOf(slot), now + amount);
      return Promise.resolve(true);
    },
    giveBack: (slot, amount) => {
      held.set(keyOf(slot), (held.get(keyOf(slot)) ?? 0) - amount);
      return Promise.resolve();
    },
  };
  return {
    counter,
    held,
    of: (door: string) =>
      [...held]
        .filter(([key]) => key.startsWith(`${door}\n`))
        .reduce((sum, [, value]) => sum + value, 0),
  };
}

describe("the relay's hold (OLK5)", () => {
  const caps = {
    personMonthMicros: appCatalogue.caps.personMonthMicros,
    deploymentMonthMicros: appCatalogue.caps.deploymentMonthMicros,
    callsPerMonth: appCatalogue.relay.callsPerMonth,
    scheduledCallsPerMonth: appCatalogue.relay.scheduledCallsPerMonth,
    watchCallsPerMonth: appCatalogue.relay.watchCallsPerMonth,
    watchCallsAhead: appCatalogue.relay.watchCallsAhead,
  };
  const now = Date.parse("2026-11-27T03:00:00Z");

  it("stops at the month's relayed calls, and background work at its own share", async () => {
    const memory = memoryCounter();
    const asked = relayHold({
      counter: memory.counter,
      caps: {
        ...caps,
        personMonthMicros: Number.MAX_SAFE_INTEGER,
        deploymentMonthMicros: Number.MAX_SAFE_INTEGER,
      },
      owner,
      scheduled: false,
      now,
    });
    const scheduled = relayHold({
      counter: memory.counter,
      caps: {
        ...caps,
        personMonthMicros: Number.MAX_SAFE_INTEGER,
        deploymentMonthMicros: Number.MAX_SAFE_INTEGER,
      },
      owner,
      scheduled: true,
      now,
    });
    for (let at = 0; at < 300; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time, as counted.
      expect(await scheduled.reserve(700)).toBe(true);
      scheduled.settle(700, 700);
    }
    expect(await scheduled.reserve(700)).toBe(false);
    expect(scheduled.refusedBy?.()).toBe("plan");
    for (let at = 300; at < 900; at += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time, as counted.
      expect(await asked.reserve(700)).toBe(true);
      asked.settle(700, 700);
    }
    expect(await asked.reserve(700)).toBe(false);
    expect(asked.refusedBy?.()).toBe("plan");
    expect(memory.of("apps.relay.calls")).toBe(900);
  });

  // The cold check of 2026-11-27: one hourly watch took the whole background share by about day
  // 12, and every brief, chaser and routine after it was refused for the rest of the month.
  it("paces a watch's looks over the month, so one at its own time always fits and many never take the background share (OLK29)", async () => {
    const plenty = {
      ...caps,
      personMonthMicros: Number.MAX_SAFE_INTEGER,
      deploymentMonthMicros: Number.MAX_SAFE_INTEGER,
    };
    const hour = 3_600_000;
    const monthStart = Date.parse("2026-12-01T00:00:00Z");
    const monthEnd = Date.parse("2027-01-01T00:00:00Z");
    const look = async (
      memory: ReturnType<typeof memoryCounter>,
      at: number,
      watch: boolean
    ) => {
      const hold = relayHold({
        counter: memory.counter,
        caps: plenty,
        owner,
        scheduled: true,
        watch,
        now: at,
      });
      const went = await hold.reserve(700);
      if (went) hold.settle(700, 700);
      return { went, refusedBy: hold.refusedBy?.() };
    };
    // One watch at its own time, all month: every look goes through.
    const one = memoryCounter();
    const every = appCatalogue.relay.watchEveryMinutes * 60_000;
    let looks = 0;
    for (let at = monthStart; at < monthEnd; at += every) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One look after another, as the sweep runs them.
      expect((await look(one, at, true)).went).toBe(true);
      looks += 1;
    }
    expect(one.of("apps.relay.watches")).toBe(looks);
    // Ten watches looking hourly, as the old default did, with a daily brief beside them: the
    // watches never pass their share, are spread over the whole month rather than spent by its
    // middle, and every brief still goes.
    const many = memoryCounter();
    const lookDays = new Set<number>();
    const refusals = new Set<string | undefined>();
    const briefs: boolean[] = [];
    for (let at = monthStart; at < monthEnd; at += hour) {
      for (let watch = 0; watch < 10; watch += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One look after another, as the sweep runs them.
        const looked = await look(many, at, true);
        if (looked.went) {
          lookDays.add(Math.floor((at - monthStart) / 86_400_000));
        } else {
          refusals.add(looked.refusedBy);
        }
      }
      // The brief at its time each day, after that hour's looks.
      if ((at - monthStart) % 86_400_000 === 8 * hour) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- The brief at its time.
        briefs.push((await look(many, at, false)).went);
      }
    }
    expect(briefs).toEqual(Array.from({ length: 31 }, () => true));
    expect([...refusals]).toEqual(["plan"]);
    expect(many.of("apps.relay.watches")).toBeLessThanOrEqual(
      appCatalogue.relay.watchCallsPerMonth
    );
    expect(many.of("apps.relay.scheduled")).toBeLessThanOrEqual(
      appCatalogue.relay.scheduledCallsPerMonth
    );
    // Looks on every day of the month, its last included: never spent by its middle.
    expect(lookDays.size).toBe(31);
  });

  it("gives everything back for a call that never reached the service, and money where it cost less", async () => {
    const memory = memoryCounter();
    const hold = relayHold({
      counter: memory.counter,
      caps,
      owner,
      scheduled: true,
      now,
    });
    expect(await hold.reserve(700)).toBe(true);
    hold.settle(700, 0);
    await Promise.resolve();
    expect(memory.of("apps.micros")).toBe(0);
    expect(memory.of("apps.relay.calls")).toBe(0);
    expect(memory.of("apps.relay.scheduled")).toBe(0);
    expect(await hold.reserve(700)).toBe(true);
    hold.settle(700, 500);
    await Promise.resolve();
    // Two money counters, the person's and the deployment's, each kept at what it used.
    expect(memory.of("apps.micros")).toBe(1000);
    expect(memory.of("apps.relay.calls")).toBe(1);
    // A person's month of money stops it too, as money.
    const poor = relayHold({
      counter: memoryCounter().counter,
      caps: { ...caps, personMonthMicros: 100 },
      owner,
      scheduled: false,
      now,
    });
    expect(await poor.reserve(700)).toBe(false);
    expect(poor.refusedBy?.()).toBe("spend");
  });
});
