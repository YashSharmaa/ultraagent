/**
 * The memory and activity page (decision MS1), on the real routes, the real tool, the real ledger
 * and real SQL. Only a confirmed session's own memory is shown or changed, a key from another
 * person's page changes nothing, a form from another site is refused, an action reads with how
 * its approval went, and health information goes in only after a yes in chat.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as EveTools from "eve/tools";
import type { ToolContext } from "eve/tools";
import { eq } from "drizzle-orm";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import type { JsonObject } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { memoryDocuments } from "@db/schema/messaging";
import { consentRecords } from "@db/schema/rights";
import { webGrants } from "@db/schema/web-grants";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { accessScopeForUser } from "@shared/identity/access-scope";
import type { AccessScope } from "@shared/identity/access-scope";
import { subjectHash } from "@shared/identity/subject-hash";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import { freshDatabase } from "./fixtures";

const { client, database, migrated } = freshDatabase();

interface SessionState {
  scope: AccessScope | "unconfirmed" | "none";
  userId: string;
}

interface FarSide {
  readonly said: string[];
}

const session = vi.hoisted((): SessionState => ({
  scope: "none",
  userId: "",
}));
const far = vi.hoisted((): FarSide => ({ said: [] }));

vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => ({ value: "123456" }) }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("@web/auth/request-scope", () => {
  class UnauthenticatedError extends Error {}
  class UnconfirmedError extends UnauthenticatedError {
    readonly userId: string;
    constructor(userId: string) {
      super();
      this.userId = userId;
    }
  }
  return {
    confirmCodeCookie: "oi_confirm_code",
    UnauthenticatedError,
    UnconfirmedError,
    requireRequestScope: () => {
      if (session.scope === "none") {
        return Promise.reject(new UnauthenticatedError());
      }
      if (session.scope === "unconfirmed") {
        return Promise.reject(new UnconfirmedError(session.userId));
      }
      return Promise.resolve(session.scope);
    },
  };
});
vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("@compose/door", () => ({
  openDoor: () =>
    Promise.resolve({
      tell: (_conversation: ConversationRef, text: string) => {
        far.said.push(text);
        return Promise.resolve([{ mode: "native", id: "sent-1" }]);
      },
    }),
}));
vi.mock("@compose/production", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  productionComposition: {
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    ledger: {
      record: () => Promise.resolve(true),
      require: () => Promise.resolve(),
    },
    telemetry: {
      newTraceId: () => "0".repeat(32),
      span: () => undefined,
      metric: () => undefined,
    },
    world: () => Promise.resolve({}),
    stackFor: () => ({}),
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

const { POST: change } = await import("@app/memory/entries/route");
const { GET: exportCopy } = await import("@app/memory/export/route");
const { default: MemoryPage } = await import("@app/memory/page");
const { default: memoryTools } = await import("@agent/tools/memory_page");
const { CodeView } = await import("@app/vault/confirm/code-view");
const { AppConfirm } = await import("@app/memory/app-confirm");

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

const header = "<!-- eve-memory-file-v1 lastAllocatedIndex=3 -->\n";
const document = `${header}0: has a dog called Biscuit\n1: [rule] any invoice over $5,000 goes to my accountant first\n2: [inferred] likes window seats\n3: in Lisbon this week [until 2020-01-01]\n`;
const copy = controlPlane.copy.memoryPage;

let userId = "";
let externalId = "";
let conversationId = "";
let scope: AccessScope;
let otherScope: AccessScope;

async function aPerson(market = "dev") {
  const id = `person-${crypto.randomUUID()}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: id,
    market,
    method: "channel_sender",
    syntheticEmail: `${id}@channel.invalid`,
  });
  return { userId: identity.userId, externalId: id };
}

function posted(
  form: Readonly<Record<string, string>>,
  origin = "https://example.com"
) {
  return change(
    new Request("https://example.com/memory/entries", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin,
      },
      body: new URLSearchParams(form).toString(),
    })
  );
}

const theirDocument = async () =>
  (
    await database
      .select({ content: memoryDocuments.content })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.key, "doc-theirs"))
  )[0]?.content ?? "";

beforeAll(async () => {
  await migrated();
});

beforeEach(async () => {
  far.said.length = 0;
  await database.delete(memoryDocuments);
  await database.delete(webGrants);
  ({ userId, externalId } = await aPerson());
  const other = await aPerson();
  scope = accessScopeForUser(`better-auth:${userId}`);
  otherScope = accessScopeForUser(`better-auth:${other.userId}`);
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId,
    market: "dev",
  });
  await database.insert(memoryDocuments).values([
    { key: "doc-theirs", content: document, workspaceId: scope.workspaceId },
    {
      key: "doc-other",
      content: `${header}0: someone else's secret\n`,
      workspaceId: otherScope.workspaceId,
    },
  ]);
  session.scope = scope;
  session.userId = userId;
});

afterAll(async () => {
  await client.close();
});

describe("the link to the page", () => {
  it("goes to them, lands on the memory page, and no model gets a token", async () => {
    const auth = {
      current: messagingAuth({
        userId,
        channel: "simulator",
        conversationId,
        conversation: { channel: "simulator", conversationId: "thread" },
        market: "dev",
        route: "tools",
        turnKey: "turn-memory",
        inboundId: 1n,
        subjectHash: "subject",
      }),
      initiator: null,
    };
    const tools = z
      .record(z.string(), z.unknown())
      .parse(await evaluateDynamic(memoryTools, dynamicContextFor({ auth })));
    const tool = z
      .object({
        endsTurn: z.custom<(answer: { said: boolean }) => boolean>(),
        execute:
          z.custom<
            (
              input: JsonObject,
              context: ToolContext
            ) => Promise<{ said: boolean; note: string }>
          >(),
      })
      .parse(tools.request_memory_page);
    const answer = await tool.execute({}, toolContextFor({ auth }));
    const token = /\/grant\/(?<token>[\w-]{43})/u.exec(far.said[0] ?? "")
      ?.groups?.token;
    if (!token) throw new Error(`No link in: ${String(far.said[0])}`);
    expect(JSON.stringify(answer)).not.toContain(token);
    expect(tool.endsTurn(answer)).toBe(true);
    expect(far.said[0]).toContain("what I remember");
    const rows = await database.select().from(webGrants);
    expect(rows.map((row) => row.target)).toEqual(["/memory"]);
  });

  it("is listed in the control plane as a tool that reaches nobody else", () => {
    expect(controlPlane.tools.request_memory_page).toEqual({
      effectClass: "reversible",
      reads: "own",
      slots: {},
    });
  });
});

describe("the page", () => {
  const render = async (done?: string) =>
    renderToStaticMarkup(
      await MemoryPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve(done === undefined ? {} : { done }),
      })
    );

  it("shows their entries with what each is, and nothing of anyone else's or what ran out", async () => {
    const page = await render();
    expect(page).toContain("has a dog called Biscuit");
    expect(page).toContain(
      "any invoice over $5,000 goes to my accountant first"
    );
    expect(page).toContain(copy.kindRule);
    expect(page).toContain(copy.kindInferred);
    expect(page).not.toContain("someone else&#x27;s secret");
    expect(page).not.toContain("Lisbon");
    expect(page).toContain('action="/memory/entries"');
    expect(page).not.toContain("{{name}}");
  });

  // The design review's findings 2 to 4 (the fix stage, UIV8): one near-black pill at most, a
  // delete in quiet words and never on a red ground, no section named as the headline, the lede in
  // the headline's own voice, and one way of writing a day.
  it("keeps the near-black pill off its rows: Save is an outline, Delete quiet words on no red ground", async () => {
    const page = await render();
    expect(page).not.toContain('data-variant="default"');
    expect(page).not.toContain('data-variant="destructive"');
    expect(page).toMatch(
      /data-variant="outline"[^>]*value="save"|value="save"[^>]*data-variant="outline"/u
    );
  });

  it("names no section as its headline, and speaks as I, as the headline does", async () => {
    const page = await render();
    const headline = /<h1[^>]*>(?<words>[^<]+)<\/h1>/u.exec(page)?.groups
      ?.words;
    const sections = [...page.matchAll(/<h2[^>]*>(?<words>[^<]+)<\/h2>/gu)].map(
      ({ groups }) => groups?.words
    );
    expect(headline).toBeDefined();
    expect(sections).not.toContain(headline);
    expect(copy.intro).toMatch(/^This is what I remember about you/u);
    expect(copy.intro).not.toMatch(/\bit has done\b|\{\{name\}\} remembers/u);
  });

  it("writes a day the one way the page writes days, never as a stored date", async () => {
    await database
      .update(memoryDocuments)
      .set({
        content: `<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: the board deck is due Friday [until 2099-03-04]\n`,
      })
      .where(eq(memoryDocuments.key, "doc-theirs"));
    const page = await render();
    expect(page).toContain("the board deck is due Friday");
    expect(page).toContain(copy.until.replaceAll("{{date}}", "Mar 4, 2099"));
    expect(page).not.toContain("2099-03-04");
  });

  it("shows what was done, with how its approval went, from the ledger alone", async () => {
    const subject = subjectHash("simulator", externalId);
    const at = Date.parse("2026-11-07T10:00:00Z");
    /* oxlint-disable eslint/no-await-in-loop -- Each row goes on the end of its chain, in order. */
    for (const [type, offset] of [
      ["approval.requested", 0],
      ["approval.granted", 1000],
      ["send.third_party", 2000],
    ] as const) {
      await appendAuditEvent(
        database,
        {
          type,
          actor: { kind: "agent" },
          subject,
          approvalId: "approval-1",
          at: at + offset,
        },
        { keyring, now: () => at + offset }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const page = await render();
    expect(page).toContain("Sent a message to someone else for you.");
    expect(page).toContain("You said yes on");
    // The approval is on the action it covers, not a line of its own.
    expect(page).not.toContain("You approved something.");
  });

  it("shows only its own words for a result, whatever the address says", async () => {
    expect(await render("saved")).toContain(
      copy.results.saved.replaceAll("'", "&#x27;")
    );
    expect(await render("<script>")).toBe(await render());
  });

  it("shows the code to send, and nothing remembered, on a session not yet confirmed", async () => {
    session.scope = "unconfirmed";
    const element = await MemoryPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    // Beside the code view, the step that lets Telegram's signed opening stand in for the code
    // inside its app (decision PR5). The code view is still the way in everywhere else.
    const parts = z
      .object({
        props: z.object({
          children: z.array(
            z.object({ type: z.unknown(), props: z.unknown() })
          ),
        }),
      })
      .parse(element).props.children;
    expect(parts.map((part) => part.type)).toEqual([AppConfirm, CodeView]);
    const shown = z
      .object({ props: z.object({ userId: z.string(), next: z.string() }) })
      .parse(parts.find((part) => part.type === CodeView));
    expect(shown.props).toEqual({ userId, next: "/memory" });
    const page = renderToStaticMarkup(await CodeView(shown.props));
    expect(page).toContain("LINK 123 456");
    expect(page).toContain("To open this page here");
    expect(page).not.toContain("Biscuit");
  });
});

describe("a change from the page", () => {
  it("corrects an entry and keeps the old words as history", async () => {
    const response = await posted({
      intent: "save",
      document: "doc-theirs",
      index: "0",
      text: "has two dogs, Biscuit and Pip",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/memory?done=saved#memory");
    const now = await theirDocument();
    expect(now).toContain("0: has two dogs, Biscuit and Pip [was ");
    expect(now).toContain("has a dog called Biscuit]");
  });

  it("deletes one entry, a rule included, and leaves the rest", async () => {
    await posted({ intent: "delete", document: "doc-theirs", index: "1" });
    const now = await theirDocument();
    expect(now).not.toContain("invoice");
    expect(now).toContain("Biscuit");
    expect(now).toContain("window seats");
  });

  it("changes nothing of another person's, even with their key", async () => {
    const response = await posted({
      intent: "delete",
      document: "doc-other",
      index: "0",
    });
    expect(response.headers.get("location")).toBe(
      "/memory?done=missing#memory"
    );
    const [other] = await database
      .select({ content: memoryDocuments.content })
      .from(memoryDocuments)
      .where(eq(memoryDocuments.key, "doc-other"));
    expect(other?.content).toContain("someone else's secret");
  });

  it("refuses a form from another site, and a browser with no session", async () => {
    expect(
      (
        await posted(
          { intent: "delete", document: "doc-theirs", index: "0" },
          "https://elsewhere.example"
        )
      ).status
    ).toBe(403);
    session.scope = "unconfirmed";
    const unconfirmed = await posted({
      intent: "delete",
      document: "doc-theirs",
      index: "0",
    });
    expect(unconfirmed.headers.get("location")).toBe("/vault/expired");
    expect(await theirDocument()).toContain("Biscuit");
  });

  it("keeps health information out until they have said yes in chat", async () => {
    const health = {
      intent: "save",
      document: "doc-theirs",
      index: "0",
      text: "was diagnosed with diabetes last year",
    };
    const refused = await posted(health);
    expect(refused.headers.get("location")).toBe("/memory?done=health#memory");
    expect(await theirDocument()).not.toContain("diabetes");
    await database.insert(consentRecords).values({
      subjectHash: subjectHash("simulator", externalId),
      scope: "health_facts",
      action: "given",
      market: "dev",
      source: "approval",
      channel: "simulator",
    });
    await posted(health);
    expect(await theirDocument()).toContain("diabetes");
  });

  it("says a missing entry is missing, and a bad form is refused", async () => {
    const missing = await posted({
      intent: "save",
      document: "doc-theirs",
      index: "42",
      text: "anything",
    });
    expect(missing.headers.get("location")).toBe("/memory?done=missing#memory");
    const bad = await posted({ intent: "drop", document: "doc-theirs" });
    expect(bad.headers.get("location")).toBe("/memory?done=invalid#memory");
  });
});

describe("a copy", () => {
  it("is a file of their entries and actions, with no document key in it", async () => {
    const response = await exportCopy();
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="memory-\d{4}-\d{2}-\d{2}\.json"$/u
    );
    const text = await response.text();
    const body = z
      .object({
        remembered: z.array(z.object({ number: z.number(), text: z.string() })),
        done: z.array(z.unknown()),
      })
      .parse(JSON.parse(text));
    expect(body.remembered.map((entry) => entry.number)).toEqual([0, 1, 2]);
    expect(text).not.toContain("doc-theirs");
    expect(text).not.toContain("someone else");
    expect(fillName(controlPlane, copy.exportButton)).toBe("Download a copy");
  });

  it("is refused with no session", async () => {
    session.scope = "none";
    const response = await exportCopy();
    expect(response.headers.get("location")).toBe("/vault/expired");
  });
});
