/**
 * Outlook through the app-connection service (OLK1 onward), on fakes only: our own Outlook
 * adapters' Graph requests carried by the relay on an Outlook the service holds. The route table
 * is proved equal to what the adapters send, both ways; a held account reaches its relay adapter
 * and nothing else, and nothing else ever reaches a relay adapter; files and over-wide changes
 * never leave; the stand-in is served only where ours cannot be; and the relay is reachable from
 * the connections gate alone. A real composition, the real registry and the real config, with a
 * fake service and a fake Graph behind it. No request leaves the process.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { composioAppsDefinition } from "@adapters/apps/composio/definition";
import {
  outlookRouteOf,
  outlookRoutes,
} from "@adapters/apps/composio/relay/outlook-routes";
import { outlookCalendarRelayDefinition } from "@adapters/calendar/outlook-calendar/definition";
import { outlookMailRelayDefinition } from "@adapters/mail/outlook-mail/definition";
import { pinned } from "@compose/gated-ports/connector-terms";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { jsonObjectSchema } from "@core/control-plane/types";
import { appErrorCodes } from "@core/ports/apps";
import type { AppSpendHold } from "@core/ports/apps";
import { PortError } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import { readEverySignoff } from "@tests/helpers/compliance";
import { FakeComposio, fakeComposioHost } from "@tests/helpers/fake-composio";
import {
  everyCalendarCall,
  everyMailCall,
  graphCalendar,
  graphMail,
  recordingRelay,
} from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";

// The repository ships the app catalogue empty: this runs on a made-up one, read from the fake
// service's made-up toolkits by the snapshot's own code.
vi.mock("@adapters/apps/composio/catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("@adapters/apps/composio/catalogue/files", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
);

// Keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const owner = `u_${"c".repeat(64)}`;
const ctl = { market: "us", signal: new AbortController().signal };

const isCalendar = (url: string) =>
  /\/(?:calendarView|events|calendar|calendars)(?:\/|$|\?)/u.test(
    new URL(url).pathname
  );

async function seen(request: Request): Promise<SeenRequest> {
  const text = await request.text();
  return {
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: text === "" ? undefined : text,
  };
}

const answerFor = (request: SeenRequest) =>
  isCalendar(request.url) ? graphCalendar(request) : graphMail(request);

/** A composition at `us`, with the service's fake, a fake Graph, and our own Microsoft app or not. */
function world(
  options: { readonly ours?: boolean; readonly status?: string } = {}
) {
  const fake = new FakeComposio({ main: key });
  fake.proxyTarget = async (request) => answerFor(await seen(request));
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
  const env = new Map<string, string>([
    ["COMPOSIO_API_KEY", key],
    ["GOOGLE_OAUTH_CLIENT_ID", "made-up-google-client"],
    ["GOOGLE_OAUTH_CLIENT_SECRET", "made-up-google-secret"],
    ...(options.ours === true
      ? ([
          ["MICROSOFT_OAUTH_CLIENT_ID", "made-up-microsoft-client"],
          ["MICROSOFT_OAUTH_CLIENT_SECRET", "made-up-microsoft-secret"],
        ] as const)
      : []),
  ]);
  const byToken: SeenRequest[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.now(),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const { host } = new URL(request.url);
      if (host === fakeComposioHost) return fake.handle(request);
      if (host === "graph.microsoft.com") {
        const entry = await seen(request);
        byToken.push(entry);
        return answerFor(entry);
      }
      // Google answers nothing but trouble here, so a fall-over would show.
      return new Response(JSON.stringify({ error: { code: 503 } }), {
        status: 503,
      });
    },
    readEnv: (name) => env.get(name),
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve([
        { path: "markets.us.status", value: options.status ?? "internal" },
      ]),
  });
  const stack = composition.stackFor("us", { asDeployment: true });
  const reserved: number[] = [];
  const hold: AppSpendHold = {
    reserve: (micros) => {
      reserved.push(micros);
      return Promise.resolve(true);
    },
    settle: () => undefined,
  };
  const held: ConnectorAccess = {
    accessToken: "",
    provider: "microsoft",
    heldAt: { app: "outlook", owner, accountId: account.id, hold },
  };
  return { fake, stack, held, byToken, reserved };
}

const isCode = (code: string) => (error: Error) =>
  error instanceof PortError && error.code === code;

const proxied = (fake: FakeComposio) =>
  fake.requests.filter((request) => request.path.endsWith("/proxy_execute"));

describe("the relay's route table, against what our own adapters send (OLK3)", () => {
  it("admits every request each adapter method makes, and every row is one of them", async () => {
    const deps = {
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" as const }),
      fetch: () => Promise.reject(new TypeError("never")),
    };
    const mail = recordingRelay(graphMail);
    await everyMailCall(
      outlookMailRelayDefinition.create(deps),
      { accessToken: "", provider: "microsoft", relay: mail.relay },
      ctl
    );
    const calendar = recordingRelay(graphCalendar);
    await everyCalendarCall(
      outlookCalendarRelayDefinition.create(deps),
      { accessToken: "", provider: "microsoft", relay: calendar.relay },
      ctl
    );
    const used = new Set<string>();
    for (const request of [...mail.handed, ...calendar.handed]) {
      const route = outlookRouteOf(request);
      expect(route, `${request.method} ${request.url}`).toBeDefined();
      if (route !== undefined) used.add(route.id);
    }
    expect([...used].toSorted()).toEqual(
      outlookRoutes.map((route) => route.id).toSorted()
    );
    expect(new Set(outlookRoutes.map((route) => route.id)).size).toBe(
      outlookRoutes.length
    );
  });
});

describe("the connections gate on an Outlook the service holds (OLK2)", () => {
  it("serves a held account on its relay adapter, and its reads come back through the service", async () => {
    const { fake, stack, held, byToken, reserved } = world();
    const found = await stack.mail.search(
      { access: held, text: "lunch", maxResults: 5 },
      ctl
    );
    expect(found.map((message) => message.subject)).toEqual(["lunch"]);
    const events = await stack.calendar.listEvents(
      {
        access: held,
        calendarId: "primary",
        maxResults: 10,
        timeMin: "2026-11-10T00:00:00Z",
        timeMax: "2026-11-11T00:00:00Z",
      },
      ctl
    );
    expect(events.map((one) => one.summary)).toContain("Dentist");
    expect(proxied(fake)).toHaveLength(2);
    expect(byToken).toEqual([]);
    expect(reserved).toEqual([700, 700]);
    // A change asks the same adapter, through the same relay.
    await stack.mail.organize(
      { access: held, messageIds: ["AAMk1"], action: "archive" },
      ctl
    );
    expect(fake.proxied.at(-1)).toMatchObject({
      method: "POST",
      url: "https://graph.microsoft.com/v1.0/me/messages/AAMk1/move",
      body: { destinationId: "archive" },
    });
  });

  // The cold check of 2026-11-27: Graph's create answers with the message it made, its words and
  // all, so a link in those words to the service's own site was taken for a staged file after the
  // draft was made, the send never went, and each try left another draft.
  it("sends a mail whose words hold a link to the service's own site once, with one draft, and reads one too", async () => {
    const { fake, stack, held } = world();
    const words =
      "https://docs.composio.dev/docs/proxy-execute has the shape we need.";
    fake.proxyTarget = async (request) => {
      const entry = await seen(request);
      const { pathname } = new URL(entry.url);
      if (entry.method === "POST" && pathname === "/v1.0/me/messages") {
        const made = jsonObjectSchema.parse(JSON.parse(entry.body ?? "{}"));
        return Response.json(
          { ...made, id: "DRAFT9", conversationId: "conv-9", isDraft: true },
          { status: 201 }
        );
      }
      return answerFor(entry);
    };
    const sent = await stack.mail.send(
      {
        access: held,
        mail: {
          to: ["ana@example.com"],
          cc: [],
          bcc: [],
          subject: "Proxy",
          body: words,
          idempotencyId: "key-link",
        },
      },
      ctl
    );
    expect(sent.id).toBe("DRAFT9");
    expect(
      fake.proxied.map(
        (request) => `${request.method} ${new URL(request.url).pathname}`
      )
    ).toEqual([
      "GET /v1.0/me/messages",
      "POST /v1.0/me/messages",
      "POST /v1.0/me/messages/DRAFT9/send",
    ]);
    // A search whose newest mail begins with a link there reads whole as well.
    fake.proxyTarget = () =>
      Response.json({
        value: [
          {
            id: "AAMk7",
            conversationId: "conv-7",
            from: { emailAddress: { name: "Ana", address: "ana@example.com" } },
            subject: "The switch",
            receivedDateTime: "2026-11-26T10:00:00Z",
            bodyPreview: "https://app.composio.dev/settings has the switch",
            isRead: false,
          },
        ],
      });
    const found = await stack.mail.search(
      { access: held, text: "switch", maxResults: 5 },
      ctl
    );
    expect(found.map((message) => message.subject)).toEqual(["The switch"]);
  });

  // Google's own adapter tries a failing read four times with its waits before the gate may move
  // on, so this one runs for about ten seconds.
  it(
    "never sends our own Microsoft or Google access to a relay adapter",
    { timeout: 30_000 },
    async () => {
      expect(pinned("mail", "google").admits("outlook-mail-relay")).toBe(false);
      expect(
        pinned("calendar", "google").admits("outlook-calendar-relay")
      ).toBe(false);
      expect(pinned("mail", "microsoft").admits("outlook-mail-relay")).toBe(
        false
      );
      expect(pinned("mail", "microsoft").admits("outlook-mail")).toBe(true);
      // Ours registered: a token access is Graph by token, and nothing is relayed.
      const ours = world({ ours: true });
      await ours.stack.mail.search(
        {
          access: { accessToken: "made-up-token", provider: "microsoft" },
          text: "lunch",
          maxResults: 5,
        },
        ctl
      );
      expect(ours.byToken).toHaveLength(1);
      expect(proxied(ours.fake)).toHaveLength(0);
      // Google failing over may never fall to a relay adapter: the failure is Google's own.
      const google = world();
      const failure = await google.stack.mail
        .search(
          {
            access: { accessToken: "made-up-token" },
            text: "x",
            maxResults: 5,
          },
          ctl
        )
        .then(
          () => undefined,
          (cause: unknown) => cause
        );
      expect(failure).toBeInstanceOf(Error);
      expect(failure instanceof Error ? failure.message : "").not.toMatch(
        /Outlook/u
      );
      expect(proxied(google.fake)).toHaveLength(0);
    }
  );

  it("refuses a relay a caller set, and a held account on any port but mail and calendar", async () => {
    const { fake, stack, held } = world();
    let sends = 0;
    const relay = {
      send: () => {
        sends += 1;
        return Promise.resolve(new Response("{}"));
      },
    };
    await expect(
      stack.mail.search(
        {
          access: { accessToken: "", provider: "microsoft", relay },
          text: "lunch",
          maxResults: 5,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.unsupported"));
    await expect(
      stack.mail.search(
        { access: { ...held, relay }, text: "lunch", maxResults: 5 },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.unsupported"));
    await expect(
      stack.contacts.search({ access: held, text: "Ana", pageSize: 5 }, ctl)
    ).rejects.toSatisfy(isCode("connector.unsupported"));
    await expect(
      stack.files.list({ access: held, text: "plan", maxResults: 5 }, ctl)
    ).rejects.toSatisfy(isCode("connector.unsupported"));
    await expect(
      stack.teamChat.listConversations(
        { access: held, kinds: ["dm"], maxResults: 5 },
        ctl
      )
    ).rejects.toSatisfy(isCode("connector.unsupported"));
    expect(sends).toBe(0);
    expect(fake.requests).toHaveLength(0);
  });

  it("sends no file and no over-wide change through the relay, before any request", async () => {
    const { fake, stack, held } = world();
    const file = {
      filename: "invoice.pdf",
      mediaType: "application/pdf",
      bytes: new Uint8Array([37, 80, 68, 70]),
    };
    const mail = {
      to: ["ana@example.com"],
      cc: [],
      bcc: [],
      subject: "Invoice",
      body: "Attached.",
      idempotencyId: "key-file",
      attachments: [file],
    };
    await expect(
      stack.mail.draft({ access: held, mail }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.fileWithheld));
    await expect(
      stack.mail.send({ access: held, mail }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.fileWithheld));
    await expect(
      stack.mail.readAttachment?.(
        {
          access: held,
          messageId: "AAMk1",
          attachmentId: "att1",
          maxBytes: 1000,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.fileWithheld));
    await expect(
      stack.mail.organize(
        {
          access: held,
          messageIds: Array.from({ length: 21 }, (_, at) => `m${String(at)}`),
          action: "archive",
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.tooMany));
    expect(fake.requests).toHaveLength(0);
    expect(fake.proxied).toHaveLength(0);
  });

  it("serves the stand-in only at internal and only while our own Microsoft app cannot be used", async () => {
    const ours = world({ ours: true });
    await expect(
      ours.stack.mail.search(
        { access: ours.held, text: "lunch", maxResults: 5 },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.notOffered));
    expect(ours.fake.requests).toHaveLength(0);
    const beta = world({ status: "beta" });
    await expect(
      beta.stack.mail.search(
        { access: beta.held, text: "lunch", maxResults: 5 },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.notOffered));
    expect(beta.fake.requests).toHaveLength(0);
    // Where the stand-in is offered, the catalogue lists it as Outlook, by its own name.
    const here = world();
    const listed = await here.stack.apps.listApps(ctl);
    expect(listed.find((entry) => entry.app === "outlook")?.name).toBe(
      "Outlook"
    );
  });

  it("keeps the relay off the stack's apps port", () => {
    const { stack } = world();
    // @ts-expect-error -- `stack.apps` is the catalogue alone; the relay is the connections gate's (OLK3).
    expect(stack.apps.relay).toBeUndefined();
  });
});

/** A declaration's handling past what names it: its id, its port and its features. */
const own = ({
  adapterId: _id,
  port: _port,
  features: _features,
  ...rest
}: typeof composioAppsDefinition.handling) => rest;

describe("the relay adapters' declarations (OLK2)", () => {
  it("declare the connection service's own handling, behind both Outlook switches, with no key of their own", () => {
    for (const relay of [
      outlookMailRelayDefinition,
      outlookCalendarRelayDefinition,
    ]) {
      expect(own(relay.handling)).toEqual(own(composioAppsDefinition.handling));
      expect(Object.keys(relay.handling.features).toSorted()).toEqual([
        "outlookConnector",
        "outlookThroughApps",
      ]);
      expect(relay.requiredEnv).toEqual([]);
      expect(relay.relayedThrough).toBe("composio");
    }
    expect(outlookMailRelayDefinition.id).toBe("outlook-mail-relay");
    expect(outlookCalendarRelayDefinition.id).toBe("outlook-calendar-relay");
  });
});

/** Every source file under these folders, tests and fakes left out. */
function sources(...roots: readonly string[]): string[] {
  return roots.flatMap((root) =>
    readdirSync(root).flatMap((name) => {
      const path = join(root, name);
      if (statSync(path).isDirectory()) {
        return name === "node_modules" || name === "tests" ? [] : sources(path);
      }
      return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name)
        ? [path]
        : [];
    })
  );
}

describe("who can reach the relay (OLK3)", () => {
  it("is the connections gate alone, and nothing in the agent sets a relay", () => {
    const callers = sources(
      "adapters",
      "agent",
      "app",
      "compose",
      "config",
      "core",
      "db",
      "scripts",
      "shared",
      "web"
    )
      .filter((path) => /\.relay\(/u.test(readFileSync(path, "utf8")))
      .toSorted();
    // The adapter hands its own relay out on its port; the connections gate is its one caller.
    expect(callers).toEqual([
      "adapters/apps/composio/port.ts",
      "compose/gated-ports/connectors.ts",
    ]);
    const setters = sources("agent").filter((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .some(
          (line) =>
            !/^\s*(?:\*|\/\/)/u.test(line) &&
            /(?:^|[{,]\s*)relay\s*:/u.test(line.trim())
        )
    );
    expect(setters).toEqual([]);
  });

  it("uses its session for the proxy route alone, never to execute a tool", () => {
    const relay = readFileSync("adapters/apps/composio/relay/port.ts", "utf8");
    expect(relay).toContain("/proxy_execute");
    expect(relay).not.toMatch(/\/execute["`]/u);
    expect(relay).not.toMatch(/tool_slug/u);
  });
});
