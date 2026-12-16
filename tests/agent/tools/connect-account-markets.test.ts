/**
 * `connect-account` refuses a provider the market does not serve (decision CN2), tested at last
 * (F07, CWK6; KT9 g). India keeps Outlook, Slack and Notion off until the data residency reading
 * covers three more US processors, so a tester there gets a plain line and no link, whatever the
 * market stands at: here at `beta` as well as as shipped. The founders' `internal` overlay (FD1)
 * is the e2e lane's, where every person is a founder; this reads the market's own entry, as the
 * tool does, with the shipped control plane.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionContext } from "eve/context";
import controlPlane from "@config/control-plane";
import type * as ConnectModule from "@agent/lib/apps/connection/connect";
import type { ConnectorAbility } from "@core/ports/connector";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** What the market stands at for this case. */
  inStatus: string | undefined;
  /** Features switched on in the United States for this case. */
  usOn: readonly string[];
  /** Every link sent, by provider. */
  linksSent: string[];
  /** Providers whose own app is not registered on this deployment (B2BM7). */
  notRegistered: readonly string[];
  /** The catalogue's entries this person is offered. */
  standIns: readonly {
    app: string;
    name: string;
    connect: readonly string[];
    ours?: string;
  }[];
  /** Apps the service has no way set up for now, so no link can be made (SXSF-13). */
  noWays: readonly string[];
  /** Their app rows by state, as the account page reads them (OLK13). */
  states: Map<string, string>;
  /** What each app's connection here cannot do yet, as the catalogue's offer says it (OLK13). */
  notYet: Map<string, string>;
}
type SessionAuth = SessionContext["session"]["auth"];

const world = vi.hoisted((): World => ({
  inStatus: undefined,
  usOn: [],
  linksSent: [],
  notRegistered: [],
  standIns: [],
  noWays: [],
  states: new Map(),
  notYet: new Map(),
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      stackFor: () => ({
        connectable: (provider: string) =>
          Promise.resolve(!world.notRegistered.includes(provider)),
      }),
      source: {
        effective: () =>
          Promise.resolve({
            plane: {
              ...plane,
              markets: {
                ...plane.markets,
                in: {
                  ...plane.markets.in,
                  status: world.inStatus ?? plane.markets.in?.status,
                },
                us: {
                  ...plane.markets.us,
                  features: {
                    ...plane.markets.us?.features,
                    ...Object.fromEntries(
                      world.usOn.map((feature) => [feature, true])
                    ),
                  },
                },
              },
            },
          }),
      },
    },
  };
});
vi.mock("@agent/lib/apps/connection/connect", () => ({
  appsOfferedTo: () => Promise.resolve(world.standIns),
  // What a link could be made for now (SXSF-13): every way, except for an app set up with none.
  withReadyWays: (
    ...[, entries]: Parameters<typeof ConnectModule.withReadyWays>
  ) =>
    Promise.resolve(
      entries.map((entry) =>
        world.noWays.includes(entry.app)
          ? Object.assign({}, entry, { connect: [] })
          : entry
      )
    ),
  notYetThrough: (_market: string, app: string) =>
    Promise.resolve(world.notYet.get(app)),
}));
vi.mock("@db/services/app-connections", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  appStatesOf: () => Promise.resolve(world.states),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  requirePort: () => Promise.resolve(),
}));
vi.mock("@agent/lib/turn-routing", async () => {
  const { turnAttributes } = await import("@agent/lib/messaging/attributes");
  return {
    resolveTurnRouting: (auth: Parameters<typeof turnAttributes>[0]) =>
      Promise.resolve({ market: turnAttributes(auth)?.market ?? "us" }),
  };
});
vi.mock("@agent/lib/google-workspace/connect", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendConnectLink: (
    _auth: SessionAuth,
    _abilities: readonly ConnectorAbility[],
    provider: string
  ) => {
    world.linksSent.push(provider);
    return Promise.resolve({ said: true });
  },
}));

const { connectAccount, connectAccountWords } =
  await import("@agent/tools/connections");

afterEach(() => {
  world.inStatus = undefined;
  world.usOn = [];
  world.linksSent = [];
  world.notRegistered = [];
  world.standIns = [];
  world.noWays = [];
  world.states = new Map();
  world.notYet = new Map();
});

function personIn(market: string) {
  return toolContextFor({
    auth: {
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
    },
  });
}

function connect(
  market: string,
  provider: "microsoft" | "slack" | "notion" | "hubspot",
  abilities: readonly ConnectorAbility[] = []
) {
  return connectAccount.execute(
    { provider, abilities: [...abilities], account: undefined },
    personIn(market)
  );
}

describe("connect-account in India (F07, CN2)", () => {
  it("refuses Outlook in India with a plain line and sends no link", async () => {
    expect(controlPlane.markets.in?.features.outlookConnector).not.toBe(true);
    const answer = await connect("in", "microsoft");
    expect(answer).toMatchObject({ said: false });
    expect(JSON.stringify(answer)).toMatch(/not offered where this person is/u);
    expect(world.linksSent).toEqual([]);
  });

  it("refuses it at India's beta too, and Slack and Notion beside it", async () => {
    world.inStatus = "beta";
    for (const provider of ["microsoft", "slack", "notion"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One provider at a time.
      expect(await connect("in", provider)).toMatchObject({ said: false });
    }
    expect(world.linksSent).toEqual([]);
  });

  it("sends the link where the market serves Outlook", async () => {
    expect(controlPlane.markets.us?.features.outlookConnector).toBe(true);
    expect(await connect("us", "microsoft")).toEqual({ said: true });
    expect(world.linksSent).toEqual(["microsoft"]);
  });
});

describe("connect-account and a part of a provider the market keeps off (B2BX1)", () => {
  it("sends no Microsoft link asking for Teams where Outlook is on and Teams is off", async () => {
    expect(controlPlane.markets.us?.features.outlookConnector).toBe(true);
    expect(controlPlane.markets.us?.features.microsoftTeamsConnector).not.toBe(
      true
    );
    for (const abilities of [["chat.post"], ["chat.read"]] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One ask at a time.
      const answer = await connect("us", "microsoft", abilities);
      expect(answer).toMatchObject({ said: false });
      expect(JSON.stringify(answer)).toMatch(
        /not offered where this person is/u
      );
    }
    expect(world.linksSent).toEqual([]);
  });

  it("sends no HubSpot link asking for marketing where HubSpot's CRM is on and marketing is off", async () => {
    expect(controlPlane.markets.us?.features.hubspotConnector).toBe(true);
    expect(controlPlane.markets.us?.features.hubspotMarketing).not.toBe(true);
    const answer = await connect("us", "hubspot", [
      "crm.update",
      "marketing.draft",
    ]);
    expect(answer).toMatchObject({ said: false });
    expect(world.linksSent).toEqual([]);
  });

  it("still sends Outlook's and HubSpot's other abilities there", async () => {
    expect(await connect("us", "microsoft", ["mail.send"])).toEqual({
      said: true,
    });
    expect(await connect("us", "hubspot", ["crm.update"])).toEqual({
      said: true,
    });
    expect(world.linksSent).toEqual(["microsoft", "hubspot"]);
  });

  it("sends the link once the market turns that part on", async () => {
    world.usOn = ["microsoftTeamsConnector", "hubspotMarketing"];
    expect(await connect("us", "microsoft", ["chat.post"])).toEqual({
      said: true,
    });
    expect(await connect("us", "hubspot", ["marketing.read"])).toEqual({
      said: true,
    });
    expect(world.linksSent).toEqual(["microsoft", "hubspot"]);
  });
});

describe("connect-account's words name a part only where it is served (B2BX1)", () => {
  it("leaves Teams, HubSpot marketing and Salesforce out where all three are off", () => {
    const words = connectAccountWords({
      teams: false,
      marketing: false,
      salesforce: false,
    });
    expect(words).not.toMatch(/Teams|marketing\.|salesforce/iu);
  });

  it("names each where it is on", () => {
    const words = connectAccountWords({
      teams: true,
      marketing: true,
      salesforce: true,
    });
    expect(words).toContain("Outlook mail, calendar and Teams");
    expect(words).toContain("chat.post for Slack or Teams");
    expect(words).toContain("marketing.read or marketing.draft for HubSpot");
    expect(words).toContain('"affinity" or "salesforce" for their CRM');
  });
});

describe("connect-account where our own app is not registered here (B2BM7, CMB10)", () => {
  it("sends no link of ours, and names the catalogue's stand-in for app-connect", async () => {
    world.notRegistered = ["hubspot", "microsoft"];
    world.standIns = [
      {
        app: "hubspot",
        name: "HubSpot",
        connect: ["oauth-managed"],
        ours: "hubspot",
      },
      {
        app: "microsoft_teams",
        name: "Microsoft Teams",
        connect: ["oauth-managed"],
        ours: "microsoft",
      },
      {
        app: "outlook",
        name: "Outlook",
        connect: ["oauth-managed"],
        ours: "microsoft",
      },
      { app: "asana", name: "Asana", connect: ["oauth-managed"] },
    ];
    const hubspot = JSON.stringify(await connect("us", "hubspot"));
    expect(hubspot).toContain('app-connect: the app \\"hubspot\\" for HubSpot');
    const microsoft = JSON.stringify(await connect("us", "microsoft"));
    expect(microsoft).toContain('\\"microsoft_teams\\" for Microsoft Teams');
    expect(microsoft).toContain('\\"outlook\\" for Outlook');
    expect(world.linksSent).toEqual([]);
  });

  // Step F's cold check (SXSF-19): a stand-in the service has no way set up for was still said to
  // connect through app-connect, whose link then could not be made.
  it("says it cannot be connected here where the service has no way set up for its stand-in", async () => {
    world.notRegistered = ["hubspot", "microsoft"];
    world.standIns = [
      {
        app: "hubspot",
        name: "HubSpot",
        connect: ["oauth-managed"],
        ours: "hubspot",
      },
      {
        app: "microsoft_teams",
        name: "Microsoft Teams",
        connect: ["oauth-managed"],
        ours: "microsoft",
      },
      {
        app: "outlook",
        name: "Outlook",
        connect: ["key"],
        ours: "microsoft",
      },
    ];
    world.noWays = ["hubspot", "microsoft_teams"];
    const hubspot = JSON.stringify(await connect("us", "hubspot"));
    expect(hubspot).toMatch(/cannot be connected here right now/u);
    expect(hubspot).not.toContain("app-connect");
    const microsoft = JSON.stringify(await connect("us", "microsoft"));
    expect(microsoft).toContain('\\"outlook\\" for Outlook');
    expect(microsoft).not.toContain("microsoft_teams");
    expect(world.linksSent).toEqual([]);
  });

  // OLK13, the cold check of 2026-11-27: "connect Teams", then "what did Sam say in Teams?", looped
  // back to the stand-in, which cannot read Teams' messages however often it is connected.
  it("says which stand-in is connected already and what it can't do yet, so none is linked again for it", async () => {
    world.notRegistered = ["microsoft"];
    world.standIns = [
      {
        app: "microsoft_teams",
        name: "Microsoft Teams",
        connect: ["oauth-managed"],
        ours: "microsoft",
      },
      {
        app: "outlook",
        name: "Outlook",
        connect: ["oauth-managed"],
        ours: "microsoft",
      },
    ];
    world.states = new Map([["microsoft_teams", "active"]]);
    world.notYet = new Map([
      ["microsoft_teams", "read or post its chat and channel messages"],
    ]);
    const note = JSON.stringify(await connect("us", "microsoft"));
    expect(note).toContain(
      '\\"microsoft_teams\\" for Microsoft Teams (connected already; nothing here can read or post its chat and channel messages through it yet)'
    );
    expect(note).toContain('\\"outlook\\" for Outlook.');
    expect(note).toContain("send no link");
    expect(world.linksSent).toEqual([]);
  });

  it("says plainly it cannot be connected here where nothing stands in, and sends no link", async () => {
    world.notRegistered = ["slack"];
    const answer = await connect("us", "slack");
    expect(answer).toMatchObject({ said: false });
    expect(JSON.stringify(answer)).toMatch(
      /cannot be connected here right now/u
    );
    expect(world.linksSent).toEqual([]);
  });

  it("sends our own link where ours is registered, the catalogue's entry beside it or not", async () => {
    world.standIns = [
      {
        app: "hubspot",
        name: "HubSpot",
        connect: ["oauth-managed"],
        ours: "hubspot",
      },
    ];
    expect(await connect("us", "hubspot")).toEqual({ said: true });
    expect(world.linksSent).toEqual(["hubspot"]);
  });
});
