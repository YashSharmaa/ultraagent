/**
 * The apps port behind the gate (the fresh-eyes check of 2026-11-21, its seventh finding; CMX7):
 * no app whose id starts as Google's is reached, even one the never list does not name yet, and an
 * app we have our own connector for is reached through the catalogue only at `internal` and only
 * while ours cannot be used there. Both held at the agent layer; nothing held them at the port.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Settings from "@config/settings";
import type { PortGate } from "@compose/gate";
import type { AppAction, AppCatalogPort, AppEntry } from "@core/ports/apps";
import { appErrorCodes, strictAppCallPolicy } from "@core/ports/apps";
import { PortError } from "@core/ports/common";
import { FakeComposio } from "@tests/helpers/fake-composio";

// The repository ships the app catalogue empty: this runs on a made-up one, read from the fake
// service's made-up toolkits by the snapshot's own code.
vi.mock("@adapters/apps/composio/catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("@adapters/apps/composio/catalogue/files", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
);

// A reviewed list that named a Google app by mistake: the gate's own check still refuses it.
vi.mock("@config/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof Settings>();
  return {
    ...actual,
    appCatalogue: {
      ...actual.appCatalogue,
      offered: [...actual.appCatalogue.offered, "google_newsuite"],
    },
  };
});

const { gatedAppsPort } = await import("@compose/gated-ports/apps");
const { composioAppsDefinition } =
  await import("@adapters/apps/composio/definition");

const entries: readonly AppEntry[] = [
  {
    app: "google_newsuite",
    name: "A new Google app",
    connect: ["oauth-managed"],
  },
  {
    app: "hubspot",
    name: "HubSpot",
    connect: ["oauth-managed"],
    ours: "hubspot",
  },
  { app: "airtable", name: "Airtable", connect: ["key"] },
  // DCAT1: on the internal list, and the money app's reads only.
  { app: "zendesk", name: "Zendesk", connect: ["oauth-managed"] },
  { app: "freshdesk", name: "Freshdesk", connect: ["key"] },
];

const action = (app: string): AppAction => ({
  app,
  action: "SOME_ACTION",
  version: "1",
  name: "Some action",
  summary: "",
  kind: "read",
  argumentKeys: [],
  identifierArgs: [],
  identifierOutputs: [],
  schemaHash: "h".repeat(64),
  returnsFile: false,
});

const inner: Pick<AppCatalogPort, "listApps" | "describe"> = {
  listApps: () => Promise.resolve(entries),
  describe: ({ app }) => Promise.resolve(action(app)),
};

function port(status: string, oursUsable: boolean) {
  const gate: Pick<
    PortGate,
    "call" | "marketStatus" | "available" | "releaseListed"
  > = {
    marketStatus: () => Promise.resolve(status),
    available: () => Promise.resolve(oursUsable),
    call: (_port, _action, ctl, invoke) =>
      // SAFETY: the two methods these tests reach are the only ones the stand-in serves.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A partial port for the gate's callback.
      invoke(inner as never, "fake", ctl, () => undefined, false),
    releaseListed: () => Promise.reject(new Error("not in these tests")),
  };
  return gatedAppsPort(gate);
}

const ctl = { market: "us", signal: new AbortController().signal };
const notOffered = (error: Error) =>
  error instanceof PortError && error.code === appErrorCodes.notOffered;

describe("the apps port behind the gate", () => {
  it("never reaches an app whose id starts as Google's, even one a reviewed list names", async () => {
    const apps = port("internal", false);
    expect((await apps.listApps(ctl)).map(({ app }) => app)).not.toContain(
      "google_newsuite"
    );
    await expect(
      apps.describe({ app: "google_newsuite", action: "SOME_ACTION" }, ctl)
    ).rejects.toSatisfy(notOffered);
  });

  it("reaches an app of ours through the catalogue only at internal while ours cannot be used", async () => {
    const listed = async (status: string, oursUsable: boolean) =>
      (await port(status, oursUsable).listApps(ctl)).map(({ app }) => app);
    expect(await listed("internal", false)).toEqual([
      "hubspot",
      "airtable",
      "zendesk",
      "freshdesk",
    ]);
    expect(await listed("internal", true)).toEqual([
      "airtable",
      "zendesk",
      "freshdesk",
    ]);
    expect(await listed("beta", false)).toEqual(["airtable"]);
    await expect(
      port("internal", true).describe(
        { app: "hubspot", action: "SOME_ACTION" },
        ctl
      )
    ).rejects.toSatisfy(notOffered);
    await expect(
      port("internal", false).describe(
        { app: "hubspot", action: "SOME_ACTION" },
        ctl
      )
    ).resolves.toMatchObject({ app: "hubspot" });
  });

  // DCAT1: the wider list reaches the service at internal alone, whatever the caller names.
  it("reaches an app on the internal list at internal only", async () => {
    await Promise.all(
      ["beta", "live", "waitlist"].flatMap((status) =>
        ["zendesk", "freshdesk"].map((app) =>
          expect(
            port(status, false).describe({ app, action: "SOME_ACTION" }, ctl)
          ).rejects.toSatisfy(notOffered)
        )
      )
    );
    await expect(
      port("internal", false).describe(
        { app: "freshdesk", action: "SOME_ACTION" },
        ctl
      )
    ).resolves.toMatchObject({ app: "freshdesk" });
  });
});

// OLK3: Outlook's own mail actions stay withheld as files, and an attachment's bytes that a read
// offered would hand back are refused, so "files can't go through this connection" stays true.
describe("Outlook's actions through the catalogue", () => {
  const key = ["cmp", "test", "x".repeat(16)].join("_");
  const owner = `u_${"d".repeat(64)}`;
  const founders = {
    ...strictAppCallPolicy,
    retention: "founders-test" as const,
  };

  function outlookPort() {
    const fake = new FakeComposio({ main: key });
    fake.tools.set("OUTLOOK_GET_USER_MESSAGES_ATTACHMENTS", {
      slug: "OUTLOOK_GET_USER_MESSAGES_ATTACHMENTS",
      version: "20251201_00",
      tags: ["readOnlyHint"],
    });
    const signIn = fake.addAuthConfig({
      toolkit: { slug: "outlook" },
      auth_scheme: "OAUTH2",
      is_composio_managed: true,
    });
    const account = fake.addAccount({
      user_id: owner,
      app: "outlook",
      authConfig: signIn.id,
    });
    const apps = composioAppsDefinition.create({
      env: { COMPOSIO_API_KEY: key },
      fetch: fake.fetch,
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
    });
    return { fake, apps, account };
  }

  it("still refuses Outlook's own message list as a file, before any request", async () => {
    const { fake, apps, account } = outlookPort();
    await expect(
      apps.run(
        {
          owner,
          accountId: account.id,
          app: "outlook",
          action: "OUTLOOK_LIST_MESSAGES",
          version: "1",
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error: Error) =>
        error instanceof PortError && error.code === appErrorCodes.fileWithheld
    );
    expect(fake.requests).toHaveLength(0);
  });

  it("refuses an attachment read whose answer carries the file's bytes", async () => {
    const { fake, apps, account } = outlookPort();
    fake.answer = () => ({
      data: {
        value: [{ id: "att1", name: "menu.pdf", contentBytes: "JVBERi0x" }],
      },
    });
    await expect(
      apps.run(
        {
          owner,
          accountId: account.id,
          app: "outlook",
          action: "OUTLOOK_GET_USER_MESSAGES_ATTACHMENTS",
          version: "1",
          kind: "read",
          arguments: { message_id: "AAMk1" },
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error: Error) =>
        error instanceof PortError && error.code === appErrorCodes.fileRefused
    );
    // It ran once at the service, and nothing of what came back was handed over.
    expect(fake.executions).toHaveLength(1);
  });

  // RLY54: a tool run's answer size reaches its span through the call's control, as a read of
  // their own mail does, and nothing it said.
  it("tells the call's control how large the answer it read was", async () => {
    const { fake, apps, account } = outlookPort();
    fake.answer = () => ({
      data: {
        value: Array.from({ length: 200 }, (_, at) => ({
          id: `att${String(at)}`,
          name: `a note ${String(at)}`,
        })),
      },
    });
    const sizes: number[] = [];
    await apps.run(
      {
        owner,
        accountId: account.id,
        app: "outlook",
        action: "OUTLOOK_GET_USER_MESSAGES_ATTACHMENTS",
        version: "1",
        kind: "read",
        arguments: { message_id: "AAMk1" },
        policy: founders,
      },
      { ...ctl, noteAnswerBytes: (bytes) => sizes.push(bytes) }
    );
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeGreaterThan(5_000);
    expect(sizes[0]).toBeLessThan(1024 * 1024);
  });
});
