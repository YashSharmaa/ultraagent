/**
 * A founder's sign-in for changes on the operator console (the registry design's D1, step 2;
 * decision PRG117), on the account channel's real routes and real SQL for the attempts and the
 * ledger. Only a form an `/ops` page drew can ask (its sitting's ticket); the code goes only to a
 * founder's own chat, in its own words, the same answer for anyone else; the right code, for that
 * sitting, writes the sign-in to the ledger and then sets the founder's cookie on `/ops`, bound to
 * the sitting. Faked at their owning modules: whose a number is, which account is a founder, the
 * chat that is sent the code, the composition's ledger key and the addresses.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import { auditEvents } from "@db/schema/audit";
import { verification } from "@db/schema/auth";
import { readAuditKeyring } from "@db/services/audit/keys";
import type { AuditKeyring } from "@db/services/audit/keys";
import { openSignInAttempt } from "@db/services/web-sign-in";
import type * as AccountWeb from "@agent/lib/account/web";
import type * as Origin from "@shared/environment/origin";
import {
  readFounderAccess,
  sittingTicketOf,
} from "@shared/identity/founder-access";
import {
  mintOperatorSession,
  readOperatorSession,
} from "@shared/identity/operator-access";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const appOrigin = "https://app.example.test";
const token = "operator-token-for-a-test-0123456789";
/** The server's own sign-in secret, which the console's token never gives (PRG125). */
const serverSecret = "a-server-sign-in-secret-for-a-test-0123456789";
const founderNumber = "+61412345678";
const testerNumber = "+61412345679";
const founder = "0123456789abcdef";

/** What each test sets: who the numbers belong to, and the codes the chats were sent. */
interface State {
  owners: Map<string, string>;
  founders: Map<string, string>;
  sent: { userId: string; code: string; door: string | undefined }[];
}
const state = vi.hoisted((): State => ({
  owners: new Map(),
  founders: new Map(),
  sent: [],
}));

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));

vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => Promise.resolve(true),
}));

vi.mock("@shared/environment/origin", async (original) => ({
  ...(await original<typeof Origin>()),
  applicationOrigin: () => appOrigin,
  publicWebOrigin: () => undefined,
}));

const keys = new Map([
  ["AUDIT_MASTER_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["AUDIT_SIGNING_KEY", Buffer.alloc(32, 2).toString("base64")],
]);
/** The composition's ledger key, as each test sets it. */
interface Ledger {
  keyring: AuditKeyring | undefined;
}
const ledger = vi.hoisted((): Ledger => ({ keyring: undefined }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
  },
  ledgerKeyring: () => ledger.keyring,
}));

vi.mock("@compose/door", () => ({ openDoor: () => Promise.resolve({}) }));

vi.mock("@agent/lib/account/web", async (original) => ({
  ...(await original<typeof AccountWeb>()),
  numberOwnerOf: (e164: string) => Promise.resolve(state.owners.get(e164)),
  sendSignInCode: (input: { userId: string; code: string; door?: string }) => {
    state.sent.push({
      userId: input.userId,
      code: input.code,
      door: input.door,
    });
    return Promise.resolve(true);
  },
}));

vi.mock("@agent/lib/founders", () => ({
  founderRefOfAccount: (userId: string) =>
    Promise.resolve(state.founders.get(userId)),
}));

/** A route as a channel hands it to the framework: the account's read only the request. */
interface Route {
  readonly method: string;
  readonly path: string;
  handler(
    request: Request,
    args: Readonly<Record<string, never>>
  ): Promise<Response>;
}

const { default: account } = await import("@agent/channels/account");
// SAFETY: a channel's definition carries its routes as the framework reads them (the link-shape
// test parses the same `routes`), and the account's handlers read the request and nothing else.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const routes = (account as unknown as { readonly routes: readonly Route[] })
  .routes;

function route(path: string) {
  const found = routes.find(
    (each) => each.method === "POST" && each.path === path
  );
  if (!found) throw new Error(`No POST ${path}`);
  return found;
}

function post(
  path: string,
  form: Readonly<Record<string, string>>,
  options: { readonly cookie?: string; readonly origin?: string } = {}
) {
  const headers = new Headers({
    origin: options.origin ?? appOrigin,
    "sec-fetch-site":
      options.origin === undefined ? "same-origin" : "cross-site",
    "content-type": "application/x-www-form-urlencoded",
  });
  if (options.cookie !== undefined) headers.set("cookie", options.cookie);
  return route(path).handler(
    new Request(`${appOrigin}${path}`, {
      method: "POST",
      headers,
      body: new URLSearchParams(form).toString(),
    }),
    {}
  );
}

function sitting() {
  const read = readOperatorSession(
    mintOperatorSession(Date.now())?.value,
    Date.now()
  );
  if (!read) throw new Error("The console should be on.");
  return read;
}

const back = "question/signs-as-them";
const where = (response: Response) => response.headers.get("location");
const cookieNamed = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${name}=`));
const valueOf = (cookie: string | undefined) =>
  /^[^=]+=([^;]*)/u.exec(cookie ?? "")?.[1];

async function signInRows() {
  return testDb
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.type, "operator.founder_signin"));
}

/** Asks for a code for a number, from a page of this sitting, and hands back the attempt cookie. */
async function askFor(number: string, held = sitting()) {
  const response = await post("/account/ops/signin", {
    number,
    ticket: sittingTicketOf(held) ?? "",
    back,
  });
  const attempt = valueOf(cookieNamed(response, "console_sign_in_attempt"));
  return { response, held, cookie: `console_sign_in_attempt=${attempt ?? ""}` };
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  vi.stubEnv("BETTER_AUTH_SECRET", serverSecret);
  ledger.keyring = readAuditKeyring((name) => keys.get(name), true).keyring;
  state.owners = new Map([
    [founderNumber, "founder-account"],
    [testerNumber, "tester-account"],
  ]);
  state.founders = new Map([["founder-account", founder]]);
  state.sent = [];
  await testDb.delete(verification);
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
});

afterEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
});

afterAll(async () => {
  await pglite.close();
});

describe("a founder's sign-in for the console's changes", () => {
  it("sends the code to a founder's own chat, in the console's own words, and back to the page", async () => {
    const { response } = await askFor(founderNumber);
    expect(response.status).toBe(303);
    expect(where(response)).toBe(`/ops/prompts/${back}?founder=code`);
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toMatchObject({
      userId: "founder-account",
      door: "console",
    });
    expect(state.sent[0]?.code).toMatch(/^\d{6}$/u);
    const cookie = cookieNamed(response, "console_sign_in_attempt");
    expect(cookie).toMatch(/Path=\/account\/ops/u);
    expect(cookie).toMatch(/HttpOnly/u);
    expect(cookie).toMatch(/SameSite=Strict/u);
  });

  it("answers anyone else's number the same, and sends nothing", async () => {
    const tester = await askFor(testerNumber);
    const nobody = await askFor("+61412000000");
    for (const { response } of [tester, nobody]) {
      expect(where(response)).toBe(`/ops/prompts/${back}?founder=code`);
      expect(cookieNamed(response, "console_sign_in_attempt")).toBeDefined();
    }
    expect(state.sent).toEqual([]);
  });

  it("sends no code without a sitting's ticket, a ticket changed, or one from another token", async () => {
    for (const ticket of [
      "",
      "t1.1.2.3",
      `${sittingTicketOf(sitting()) ?? ""}x`,
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a browser would.
      const response = await post("/account/ops/signin", {
        number: founderNumber,
        ticket,
        back,
      });
      expect(where(response)).toBe(`/ops/prompts/${back}?founder=expired`);
    }
    const stale = sittingTicketOf(sitting()) ?? "";
    vi.stubEnv("OPS_ACCESS_TOKEN", "another-operator-token-0123456789abc");
    const response = await post("/account/ops/signin", {
      number: founderNumber,
      ticket: stale,
      back,
    });
    expect(where(response)).toBe(`/ops/prompts/${back}?founder=expired`);
    expect(state.sent).toEqual([]);
    expect(await testDb.select().from(verification)).toEqual([]);
  });

  it("is refused from another site, and does not exist with the console off", async () => {
    const held = sitting();
    const elsewhere = await post(
      "/account/ops/signin",
      { number: founderNumber, ticket: sittingTicketOf(held) ?? "", back },
      { origin: "https://elsewhere.example" }
    );
    expect(elsewhere.status).toBe(403);
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    const off = await post("/account/ops/code", { code: "123456", back });
    expect(off.status).toBe(404);
    expect(state.sent).toEqual([]);
  });

  it("sets the founder's cookie on /ops, for that sitting, once the sign-in is on the ledger", async () => {
    const { held, cookie } = await askFor(founderNumber);
    const [sent] = state.sent;
    const response = await post(
      "/account/ops/code",
      { code: sent?.code ?? "", ticket: sittingTicketOf(held) ?? "", back },
      { cookie }
    );
    expect(response.status).toBe(303);
    expect(where(response)).toBe(`/ops/prompts/${back}?founder=in`);
    const founderCookie = cookieNamed(response, "ops_founder");
    expect(founderCookie).toMatch(/Path=\/ops;/u);
    expect(founderCookie).toMatch(/HttpOnly/u);
    expect(founderCookie).toMatch(/Secure/u);
    expect(founderCookie).toMatch(/SameSite=Strict/u);
    expect(founderCookie).not.toContain(token);
    expect(founderCookie).not.toContain(sent?.code ?? "no code");
    expect(
      readFounderAccess(valueOf(founderCookie), held.id, Date.now())
    ).toMatchObject({ founder });
    expect(
      readFounderAccess(valueOf(founderCookie), sitting().id, Date.now())
    ).toBeUndefined();
    // The attempt is spent, and its cookie goes.
    expect(cookieNamed(response, "console_sign_in_attempt")).toMatch(
      /Max-Age=0/u
    );
    const [row, ...more] = await signInRows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({ actorKind: "operator" });
    expect(row?.actorRef).toMatch(/^[a-f0-9]+$/u);
    expect(JSON.stringify(row)).not.toContain(founder);
  });

  it("sets no founder's cookie on a server without its own sign-in secret, the right code or not", async () => {
    const { held, cookie } = await askFor(founderNumber);
    const [sent] = state.sent;
    const ticket = sittingTicketOf(held) ?? "";
    // The founder's values take the server's secret as well as the console's token (PRG125).
    vi.stubEnv("BETTER_AUTH_SECRET", undefined);
    const response = await post(
      "/account/ops/code",
      { code: sent?.code ?? "", ticket, back },
      { cookie }
    );
    expect(where(response)).toBe(`/ops/prompts/${back}?founder=expired`);
    expect(cookieNamed(response, "ops_founder")).toBeUndefined();
    expect(await signInRows()).toEqual([]);
  });

  it("opens only the sitting that asked: another sitting's ticket makes the code wrong", async () => {
    const { cookie } = await askFor(founderNumber);
    const [sent] = state.sent;
    const response = await post(
      "/account/ops/code",
      {
        code: sent?.code ?? "",
        ticket: sittingTicketOf(sitting()) ?? "",
        back,
      },
      { cookie }
    );
    expect(where(response)).toBe(`/ops/prompts/${back}?founder=wrong&left=4`);
    expect(cookieNamed(response, "ops_founder")).toBeUndefined();
    expect(await signInRows()).toEqual([]);
  });

  it("takes no account's own sign-in code at this door, even in its own cookie", async () => {
    const held = sitting();
    const theirs = await openSignInAttempt(testDb, {
      numberHash: "number-hash",
      userId: "founder-account",
      now: Date.now(),
    });
    const response = await post(
      "/account/ops/code",
      { code: theirs.code, ticket: sittingTicketOf(held) ?? "", back },
      { cookie: `console_sign_in_attempt=${theirs.token}` }
    );
    expect(where(response)).toBe(`/ops/prompts/${back}?founder=gone`);
    expect(cookieNamed(response, "ops_founder")).toBeUndefined();
  });

  it("gives nobody a say who is not a founder now, or with no ledger key to name them", async () => {
    const first = await askFor(founderNumber);
    state.founders = new Map();
    const unlisted = await post(
      "/account/ops/code",
      {
        code: state.sent[0]?.code ?? "",
        ticket: sittingTicketOf(first.held) ?? "",
        back,
      },
      { cookie: first.cookie }
    );
    expect(where(unlisted)).toBe(`/ops/prompts/${back}?founder=refused`);
    expect(cookieNamed(unlisted, "ops_founder")).toBeUndefined();

    state.founders = new Map([["founder-account", founder]]);
    const second = await askFor(founderNumber);
    ledger.keyring = undefined;
    const unnamed = await post(
      "/account/ops/code",
      {
        code: state.sent[1]?.code ?? "",
        ticket: sittingTicketOf(second.held) ?? "",
        back,
      },
      { cookie: second.cookie }
    );
    expect(where(unnamed)).toBe(`/ops/prompts/${back}?founder=refused`);
    expect(cookieNamed(unnamed, "ops_founder")).toBeUndefined();
    expect(await signInRows()).toEqual([]);
  });

  it("sends a browser only back to the console's own pages", async () => {
    const response = await post("/account/ops/signin", {
      number: founderNumber,
      ticket: "",
      back: "https://elsewhere.example/steal",
    });
    expect(where(response)).toBe("/ops/prompts?founder=expired");
  });
});
