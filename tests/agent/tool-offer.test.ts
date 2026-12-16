/**
 * A provider's tools by what can run (TOOL-OFFER, tool-use/I3), through the real tool files and the
 * real reads behind them. Drive and Google Tasks ride only once our client can ask Google for their
 * scopes, read from Google's own adapter as the founders' setting leaves it (3a). A provider's tools
 * ride in a chat only for someone with a row there, read once a turn, so a connect shows on the
 * next turn (3b), and since OLK21 a job's worker and a routine carry them only so too, so a reader
 * never writes up an account the person does not use. Both gates are for relevance: a read that
 * fails or is slow offers everything. What each state takes off a call, to the token, is counted in
 * `tests/control-plane/tool-chokepoints.test.ts`.
 */
import { join } from "node:path";
import type { SessionContext } from "eve/context";
import type * as EveTools from "eve/tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AdapterDeps } from "@core/ports/common";
import type * as Connectors from "@db/services/connectors";
import type * as Origin from "@shared/environment/origin";
import { workerKinds } from "@core/orchestration/kinds";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

/** What the reads say: their rows, and the scopes the founders have added to our Google client. */
interface World {
  /** Their providers' rows, or a read that fails or never answers. */
  rows: readonly string[] | "down" | "slow";
  /** How many times their rows were read. */
  reads: number;
  /** `GOOGLE_OAUTH_ADDED_SCOPES`, as the founders set it. */
  addedScopes: string | undefined;
  /** Whether the connector can be asked at all. */
  connector: "up" | "down";
  /** Where a connect link may go: a fixed web address, or none (FCV2). */
  connectOrigin: string | undefined;
  /** Their apps the connection service holds, by state (OLK2). */
  apps: [string, string][];
}

const world = vi.hoisted(() => {
  const state: World = {
    rows: [],
    reads: 0,
    addedScopes: undefined,
    connector: "up",
    connectOrigin: "https://t.example.com",
    apps: [],
  };
  return state;
});

vi.mock("@shared/environment/origin", async (importOriginal) => ({
  ...(await importOriginal<typeof Origin>()),
  publicConnectOrigin: () => world.connectOrigin,
}));
vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
// An Outlook connected through the connection service, by its row's state there (OLK2).
vi.mock("@db/services/app-connections", () => ({
  appStatesOf: () => Promise.resolve(new Map(world.apps)),
}));
vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<typeof Connectors>()),
  connectedProvidersOf: () => {
    world.reads += 1;
    if (world.rows === "down") return Promise.reject(new Error("down"));
    if (world.rows === "slow") return new Promise<never>(() => undefined);
    return Promise.resolve([...world.rows]);
  },
}));
// The composition hands a tool Google's own connector, as the deployment builds it: which scopes
// are added is the founders' setting, read by the adapter, and nothing here decides it.
vi.mock("@compose/production", async () => {
  const [{ createGoogleOauthPort }, { default: controlPlane }] =
    await Promise.all([
      import("@adapters/connector/google-oauth/port"),
      import("@config/control-plane"),
    ]);
  const google = () =>
    createGoogleOauthPort({
      env: {
        GOOGLE_OAUTH_CLIENT_ID: "client",
        GOOGLE_OAUTH_CLIENT_SECRET: "secret",
        GOOGLE_OAUTH_ADDED_SCOPES: world.addedScopes,
      },
      fetch: () => Promise.reject(new Error("No network in this test.")),
      routeFor: () => {
        throw new Error("No route in this test.");
      },
      now: () => Date.now(),
    } satisfies AdapterDeps);
  return {
    productionComposition: {
      source: { effective: () => Promise.resolve({ plane: controlPlane }) },
      internalSubjects: () => ({ hashes: new Set<string>() }),
      stackFor: () => ({
        connectorFor: () => ({
          unaskable: () =>
            world.connector === "down"
              ? Promise.reject(new Error("down"))
              : (google().unaskable?.({
                  market: "us",
                  signal: new AbortController().signal,
                }) ?? Promise.resolve([])),
        }),
      }),
    },
  };
});

/**
 * Each case loads the tool files afresh, as a deploy does, so a scope added between cases is read
 * by a new process: seconds on a loaded machine, past the 5 s default (decision B2Y2).
 */
const loadsAfresh = 60_000;

afterEach(() => {
  world.rows = [];
  world.reads = 0;
  world.addedScopes = undefined;
  world.connector = "up";
  world.connectOrigin = "https://t.example.com";
  vi.resetModules();
});

/** A person's own turn. */
function personTurn(turnKey = "turn-1") {
  return {
    current: messagingAuth({
      userId: "user-1",
      channel: "telegram",
      conversationId: "conversation-1",
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "us",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
    }),
    initiator: null,
  };
}

/** A routine's run, as `agent/lib/schedules/dispatch.ts` starts one. */
const routineRun: Auth = {
  current: {
    authenticator: "scheduled-worker",
    principalId: "better-auth:user-1",
    principalType: "user",
    attributes: {
      conversationChannel: "telegram",
      conversationId: "conversation-1",
      market: "us",
      scheduleId: "00000000-0000-4000-8000-000000000002",
      scheduledRunLeaseToken: "lease-1",
      scheduledRunId: "00000000-0000-4000-8000-000000000003",
    },
  },
  initiator: null,
};

/**
 * A connector job's worker for the same person, as `taskWorkerAuth` makes one: its grant is its
 * kind's tools, Outlook's among them (`workerKinds.connector`, the real grant, where the OLK21
 * block below names its reads one by one).
 */
const connectorKindWorker: Auth = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user",
    attributes: {
      taskId: "00000000-0000-4000-8000-000000000004",
      rootId: "00000000-0000-4000-8000-000000000004",
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      grantedTools: [...workerKinds.connector.tools].join(","),
      kind: "connector",
      workspaceId: accessScopeForUser("better-auth:user-1").workspaceId,
    },
  },
  initiator: null,
};

type Auth = SessionContext["session"]["auth"];

const loadedFile = z.looseObject({ default: z.unknown() });

/** A tool's words on one call on one turn, as `offered` loads its file. */
async function wordsOf(file: string, tool: string, auth: Auth) {
  const { default: definition } = loadedFile.parse(
    await import(/* @vite-ignore */ join(process.cwd(), "agent/tools", file))
  );
  const resolved: unknown = await evaluateDynamic(
    // SAFETY: as in `offered` below.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    definition as never,
    {
      ...dynamicContextFor({ auth }),
      turn: { id: "turn-1", input: [], status: "running" },
    }
  );
  return z
    .record(z.string(), z.looseObject({ description: z.string() }))
    .parse(resolved)[tool]?.description;
}

/** A tool file's tools for one call on one turn, the file freshly loaded, as a deploy loads it. */
async function offered(file: string, auth: Auth, turn = "turn-1") {
  const { default: definition } = loadedFile.parse(
    await import(/* @vite-ignore */ join(process.cwd(), "agent/tools", file))
  );
  const resolved: unknown = await evaluateDynamic(
    // SAFETY: the mock above makes a dynamic definition its own resolver, which this calls.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    definition as never,
    {
      ...dynamicContextFor({ auth }),
      turn: { id: turn, input: [], status: "running" },
    }
  );
  return Object.keys(
    z.record(z.string(), z.unknown()).nullable().parse(resolved) ?? {}
  ).toSorted();
}

describe("Drive and Google Tasks, while their scopes cannot be asked for (TOOL-OFFER.a)", () => {
  it(
    "are off everywhere with the client's 9 scopes, Google connected or not, chat and routine alike",
    async () => {
      world.rows = ["google"];
      expect(await offered("drive.ts", personTurn())).toEqual([]);
      expect(await offered("tasks_google.ts", personTurn())).toEqual([]);
      expect(await offered("drive.ts", routineRun)).toEqual([]);
      expect(await offered("tasks_google.ts", routineRun)).toEqual([]);
    },
    loadsAfresh
  );

  it(
    "come back by themselves once the founders add drive.file and tasks",
    async () => {
      world.rows = ["google"];
      world.addedScopes = "drive.file tasks";
      expect(await offered("drive.ts", personTurn())).toEqual([
        "drive-add-rows",
        "drive-add-text",
        "drive-export",
        "drive-find",
        "drive-make",
        "drive-read",
      ]);
      expect(await offered("tasks_google.ts", personTurn())).toEqual([
        "google-tasks-add",
        "google-tasks-delete",
        "google-tasks-done",
        "google-tasks-list",
      ]);
      expect(await offered("drive.ts", routineRun)).toEqual([
        "drive-find",
        "drive-read",
      ]);
    },
    loadsAfresh
  );

  it(
    "each by its own ability: with only tasks.readonly added, the list reads and nothing writes",
    async () => {
      world.rows = ["google"];
      world.addedScopes = "tasks.readonly";
      expect(await offered("tasks_google.ts", personTurn())).toEqual([
        "google-tasks-list",
      ]);
      expect(await offered("drive.ts", personTurn())).toEqual([]);
    },
    loadsAfresh
  );

  it(
    "stay offered when the connector cannot be asked, as before",
    async () => {
      world.rows = ["google"];
      world.connector = "down";
      expect(await offered("drive.ts", personTurn())).toHaveLength(6);
      expect(await offered("tasks_google.ts", personTurn())).toHaveLength(4);
    },
    loadsAfresh
  );
});

describe("a provider's tools, only for someone connected there (TOOL-OFFER.b)", () => {
  it(
    "rides only with a row at its provider, in any state, a lapsed one included",
    async () => {
      world.rows = [];
      expect(await offered("gmail.ts", personTurn())).toEqual([]);
      expect(await offered("outlook.ts", personTurn())).toEqual([]);
      expect(await offered("triage.ts", personTurn())).toEqual([]);
      world.rows = ["microsoft"];
      expect(await offered("gmail.ts", personTurn())).toEqual([]);
      expect(await offered("outlook.ts", personTurn())).toHaveLength(11);
      // The mail desk reads either mailbox, and unsubscribes from either: FJ3, "one tool for
      // Gmail and Outlook (`mail-unsubscribe`, in `agent/tools/triage.ts`)".
      const desk = await offered("triage.ts", personTurn());
      expect(desk).toHaveLength(10);
      expect(desk).toContain("mail-unsubscribe");
      world.rows = ["google"];
      expect(await offered("gmail.ts", personTurn())).toHaveLength(6);
      expect(await offered("calendar.ts", personTurn())).toHaveLength(6);
      expect(await offered("outlook.ts", personTurn())).toEqual([]);
    },
    loadsAfresh
  );

  it(
    "rides Outlook's tools for an Outlook the connection service holds, but not Teams or Microsoft's files (OLK2)",
    async () => {
      world.rows = [];
      world.apps = [["outlook", "active"]];
      expect(await offered("outlook.ts", personTurn("turn-held"))).toHaveLength(
        11
      );
      expect(await offered("teams.ts", personTurn("turn-held"))).toEqual([]);
      expect(await offered("triage.ts", personTurn("turn-held"))).toHaveLength(
        10
      );
      // A row that needs connecting again keeps the tools, so their lapsed line can be said.
      world.apps = [["outlook", "reconnect"]];
      expect(
        await offered("outlook.ts", personTurn("turn-reconnect"))
      ).toHaveLength(11);
      // Held for its code, or going, it is no connection yet.
      world.apps = [["outlook", "held"]];
      expect(await offered("outlook.ts", personTurn("turn-heldrow"))).toEqual(
        []
      );
      world.apps = [];
    },
    loadsAfresh
  );

  it(
    "keeps the connect, accounts and disconnect tools for everyone",
    async () => {
      world.rows = [];
      expect(await offered("connections.ts", personTurn())).toEqual([
        "accounts",
        "connect-account",
        "disconnect-account",
        "google-connect",
        "google-disconnect",
      ]);
    },
    loadsAfresh
  );

  it(
    "names Teams, HubSpot marketing and Salesforce to connect-account only where the market serves them (B2BX1)",
    async () => {
      world.rows = ["microsoft", "hubspot"];
      const words = await wordsOf(
        "connections.ts",
        "connect-account",
        personTurn()
      );
      // The United States has Outlook and HubSpot's CRM on, and Teams, marketing and Salesforce off.
      expect(words).toContain('"microsoft" for Outlook mail and calendar,');
      expect(words).not.toMatch(/Teams|marketing\.|salesforce/iu);
    },
    loadsAfresh
  );

  it(
    "with no calendar connected, google-connect offers its link once, after a draft (FCV2)",
    async () => {
      const { default: plane } = await import("@config/control-plane");
      const offer = plane.copy.calendarLink.offer;
      world.rows = ["google"];
      const first = await wordsOf(
        "connections.ts",
        "google-connect",
        personTurn()
      );
      expect(first).toBeDefined();
      expect(first).not.toContain(offer);
      world.rows = [];
      const words = await wordsOf(
        "connections.ts",
        "google-connect",
        personTurn()
      );
      // The first wording, byte for byte, then the second's.
      expect(words?.startsWith(`${first ?? ""} `)).toBe(true);
      expect(words).toContain(
        "never ask how to reach that person: draft the message for them to send"
      );
      expect(words?.split(offer)).toHaveLength(2);
      expect(words).toContain("once in a conversation");
      expect(words).not.toContain(plane.copy.calendarLink.notYet);
      // Outlook's calendar is a calendar: the first wording.
      world.rows = ["microsoft"];
      expect(
        await wordsOf("connections.ts", "google-connect", personTurn())
      ).toBe(first);
      // Unknown keeps the first wording.
      world.rows = "down";
      expect(
        await wordsOf("connections.ts", "google-connect", personTurn())
      ).toBe(first);
    },
    loadsAfresh
  );

  it(
    "with no fixed web address, it says linking isn't available yet and never offers a link (FCV2)",
    async () => {
      const { default: plane } = await import("@config/control-plane");
      world.rows = [];
      world.connectOrigin = undefined;
      const words = await wordsOf(
        "connections.ts",
        "google-connect",
        personTurn()
      );
      expect(words).toContain(plane.copy.calendarLink.notYet);
      expect(words).toContain("Never offer or promise a link");
      expect(words).not.toContain(plane.copy.calendarLink.offer);
    },
    loadsAfresh
  );

  it(
    "keeps the investor desk's own tools, and its mail tools only with a mailbox",
    async () => {
      world.rows = [];
      const alone = await offered("investors.ts", personTurn());
      expect(alone).not.toContain("intro-find");
      expect(alone).toContain("thesis-set");
      expect(alone).toContain("portfolio-set");
      world.rows = ["google"];
      expect(await offered("investors.ts", personTurn())).toContain(
        "intro-find"
      );
    },
    loadsAfresh
  );

  it(
    "shows on the next turn after a connect, and reads once a turn",
    async () => {
      world.rows = [];
      expect(await offered("gmail.ts", personTurn("turn-1"), "turn-1")).toEqual(
        []
      );
      expect(world.reads).toBe(1);
      world.rows = ["google"];
      expect(
        await offered("gmail.ts", personTurn("turn-2"), "turn-2")
      ).toHaveLength(6);
      expect(world.reads).toBe(2);
    },
    loadsAfresh
  );

  it(
    "offers everything when the read fails or is slow, rather than hold the call",
    async () => {
      world.rows = "down";
      expect(await offered("gmail.ts", personTurn())).toHaveLength(6);
      world.rows = "slow";
      const started = Date.now();
      expect(await offered("outlook.ts", personTurn())).toHaveLength(11);
      expect(Date.now() - started).toBeLessThan(2000);
    },
    loadsAfresh
  );

  it(
    "gives a job's worker only the providers its owner connected: with Google alone, no Outlook (58, SXS2-P1-7)",
    async () => {
      world.rows = ["google"];
      expect(await offered("outlook.ts", connectorKindWorker)).toEqual([]);
      expect(await offered("gmail.ts", connectorKindWorker)).toEqual([
        "gmail-read-thread",
        "gmail-search",
      ]);
      expect(await offered("calendar.ts", connectorKindWorker)).toEqual([
        "calendar-find-times",
        "calendar-list-events",
      ]);
      // A read that fails offers what the grant holds, as it does on a turn.
      world.rows = "down";
      expect(await offered("outlook.ts", connectorKindWorker)).toEqual([
        "outlook-calendar-find-times",
        "outlook-calendar-list-events",
        "outlook-read-thread",
        "outlook-search",
      ]);
    },
    loadsAfresh
  );

  it(
    "gives a routine a provider's tools only with a row there, as a chat's, and the CRM's own map as it was (OLK21)",
    async () => {
      world.rows = [];
      expect(await offered("gmail.ts", routineRun)).toEqual([]);
      expect(await offered("teams.ts", routineRun)).toEqual([]);
      // The CRM file's routine map is its own, and not gated by a row (CA4's words).
      expect(await offered("crm.ts", routineRun)).toEqual([
        "crm-find",
        "crm-quiet-deals",
        "crm-read",
      ]);
      expect(world.reads).toBeGreaterThan(0);
      world.rows = ["google"];
      expect(await offered("gmail.ts", routineRun, "turn-2")).toEqual([
        "gmail-read-thread",
        "gmail-search",
      ]);
      world.rows = ["microsoft"];
      expect(await offered("teams.ts", routineRun, "turn-3")).toEqual([
        "teams-conversations",
        "teams-read",
        "teams-search",
      ]);
      // Unknown offers every one, as in a chat.
      world.rows = "down";
      expect(await offered("gmail.ts", routineRun, "turn-4")).toEqual([
        "gmail-read-thread",
        "gmail-search",
      ]);
    },
    loadsAfresh
  );
});

describe("a job's worker reads only the accounts they have here (OLK21, acceptance run 58)", () => {
  /** The connector job's grant (`workerKinds.connector`), as `taskWorkerAuth` sends a worker. */
  const connectorWorker: Auth = {
    current: {
      authenticator: "task-worker",
      principalId: "better-auth:user-1",
      principalType: "user",
      attributes: {
        taskId: "00000000-0000-4000-8000-000000000004",
        rootId: "00000000-0000-4000-8000-000000000004",
        attempt: "1",
        market: "us",
        channel: "telegram",
        subjectHash: "a".repeat(32),
        traceId: "b".repeat(32),
        grantedTools: [
          "gmail-search",
          "gmail-read-thread",
          "outlook-search",
          "outlook-read-thread",
          "calendar-list-events",
          "outlook-calendar-list-events",
          "contacts-search",
          "report_findings",
          "finish_task",
        ].join(","),
        kind: "connector",
      },
    },
    initiator: null,
  };
  const outlookReads = [
    "outlook-calendar-list-events",
    "outlook-read-thread",
    "outlook-search",
  ];

  it(
    "holds no Outlook tool for someone who uses Gmail, so it has nothing to say about Outlook",
    async () => {
      world.rows = ["google"];
      world.apps = [];
      expect(await offered("outlook.ts", connectorWorker)).toEqual([]);
      expect(await offered("gmail.ts", connectorWorker)).toEqual([
        "gmail-read-thread",
        "gmail-search",
      ]);
      expect(await offered("calendar.ts", connectorWorker)).toEqual([
        "calendar-list-events",
      ]);
    },
    loadsAfresh
  );

  it(
    "holds Outlook's reads and no Gmail, Google Calendar or contacts tool for an Outlook the service holds",
    async () => {
      world.rows = [];
      world.apps = [["outlook", "active"]];
      expect(await offered("outlook.ts", connectorWorker)).toEqual(
        outlookReads
      );
      expect(await offered("gmail.ts", connectorWorker)).toEqual([]);
      expect(await offered("calendar.ts", connectorWorker)).toEqual([]);
      expect(await offered("contacts.ts", connectorWorker)).toEqual([]);
      world.apps = [];
    },
    loadsAfresh
  );

  it(
    "holds every reader its grant names when their rows cannot be read",
    async () => {
      world.rows = "down";
      expect(await offered("outlook.ts", connectorWorker)).toEqual(
        outlookReads
      );
      expect(await offered("gmail.ts", connectorWorker)).toEqual([
        "gmail-read-thread",
        "gmail-search",
      ]);
    },
    loadsAfresh
  );
});

// OWN12: a connector job's worker reads the apps they connected, each only where it is connected,
// and the records of their own accounts (OWN2), through the real tool files.
describe("a connector job's worker reads the apps they connected, and only those (OWN12)", () => {
  it(
    "holds the CRM's reads, Drive's and records for someone with HubSpot and Google, and none of them for someone with neither",
    async () => {
      world.rows = ["google", "hubspot"];
      world.addedScopes = "drive.file tasks";
      world.apps = [];
      expect(await offered("crm.ts", connectorKindWorker)).toEqual([
        "crm-find",
        "crm-quiet-deals",
        "crm-read",
      ]);
      expect(await offered("drive.ts", connectorKindWorker, "turn-2")).toEqual([
        "drive-find",
        "drive-read",
      ]);
      expect(await offered("tally.ts", connectorKindWorker, "turn-3")).toEqual([
        "tally",
      ]);
      world.rows = [];
      expect(await offered("crm.ts", connectorKindWorker, "turn-4")).toEqual(
        []
      );
      expect(await offered("drive.ts", connectorKindWorker, "turn-5")).toEqual(
        []
      );
      expect(await offered("tally.ts", connectorKindWorker, "turn-6")).toEqual(
        []
      );
    },
    loadsAfresh
  );

  it(
    "holds records for an Outlook the connection service holds, and Slack's, Notion's and Linear's reads only where each is connected",
    async () => {
      world.rows = [];
      world.apps = [["outlook", "active"]];
      expect(await offered("tally.ts", connectorKindWorker)).toEqual(["tally"]);
      expect(await offered("slack.ts", connectorKindWorker, "turn-2")).toEqual(
        []
      );
      world.rows = ["slack", "notion", "linear"];
      world.apps = [];
      expect(await offered("slack.ts", connectorKindWorker, "turn-3")).toEqual([
        "slack-conversations",
        "slack-read",
        "slack-search",
      ]);
      expect(await offered("notion.ts", connectorKindWorker, "turn-4")).toEqual(
        ["notion-database-query", "notion-read-page", "notion-search"]
      );
      expect(await offered("linear.ts", connectorKindWorker, "turn-5")).toEqual(
        ["linear-read", "linear-search"]
      );
    },
    loadsAfresh
  );

  // The held-out check (H06, H09): a job's worker had Linear but no GitHub, and Slack but no Teams,
  // so a records job across both answered half of it (OWN61, OWN62).
  it(
    "holds GitHub's reads and Teams' reads where each is connected, and none of their writes",
    async () => {
      world.rows = ["github"];
      world.apps = [];
      expect(await offered("github.ts", connectorKindWorker)).toEqual([
        "github-inbox",
        "github-list",
        "github-read",
      ]);
      world.rows = ["microsoft"];
      expect(await offered("teams.ts", connectorKindWorker, "turn-2")).toEqual([
        "teams-conversations",
        "teams-read",
        "teams-search",
      ]);
      // Free times on their own calendar, read only, and our code's arithmetic (OWN65, OWN58).
      // OneDrive's reads wait on Microsoft's files, which ship off (OWN68, GRF6).
      expect(
        await offered("onedrive.ts", connectorKindWorker, "turn-8")
      ).toEqual([]);
      world.rows = ["google", "microsoft"];
      expect(
        await offered("calendar.ts", connectorKindWorker, "turn-5")
      ).toEqual(["calendar-find-times", "calendar-list-events"]);
      expect(
        await offered("outlook.ts", connectorKindWorker, "turn-7")
      ).toEqual([
        "outlook-calendar-find-times",
        "outlook-calendar-list-events",
        "outlook-read-thread",
        "outlook-search",
      ]);
      expect(
        await offered("work_out.ts", connectorKindWorker, "turn-6")
      ).toEqual(["work-out"]);
      world.rows = [];
      expect(await offered("github.ts", connectorKindWorker, "turn-3")).toEqual(
        []
      );
      expect(await offered("teams.ts", connectorKindWorker, "turn-4")).toEqual(
        []
      );
    },
    loadsAfresh
  );
});
