/**
 * The operator console's one route that changes the prompt registry (the registry design's D1, step
 * 2; decisions PRG117 to PRG121), on the real route, the real shared changes and real SQL. A change
 * takes the operator's sitting, a founder signed in to that sitting, a form token drawn for that
 * change on that artifact, and a post from our own origin; it is written as `pnpm ctl prompt` writes
 * it, named for the founder; and the page is told what came of it, sealed for that sitting. The only
 * boundary faked is which database `@db` is, and the request's cookies.
 */
import { createHmac } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import { promptSeedFiles } from "@config/prompts/manifest";
import {
  promptActive,
  promptApprovals,
  promptAudit,
  promptVersions,
} from "@db/schema/registry";
import {
  founderFormTokenOf,
  mintFounderAccess,
} from "@shared/identity/founder-access";
import type { FounderChange } from "@shared/identity/founder-access";
import {
  mintOperatorSession,
  readOperatorSession,
} from "@shared/identity/operator-access";

const pglite = new PGlite();
const testDb = drizzle(pglite);

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = jar.get(name);
        return value === undefined ? undefined : { value };
      },
    }),
}));

const { POST } = await import("../change/[...id]/route");
const { openNotice } = await import("../../_lib/notice");
const { servingStateOf } = await import("@core/control-plane/registry/digest");
const { servingChangesOf } = await import("@db/services/registry-read");

const token = "operator-token-for-a-test-0123456789";
const origin = "https://example.com";
const id = "question/signs-as-them";
const founder = "0123456789abcdef";
const actor = `founder:${founder}`;
const seedText =
  promptSeedFiles.find((file) => file.path === `${id}.md`)?.text ?? "";
const clearer = seedText.replace(
  "Is the letter or message in `draft` one that the person in `person_asked` will sign and send under their own name?",
  "Will the person in `person_asked` sign the letter or message in `draft` and send it under their own name?"
);

let sittingId = "";

/** A sitting, and a founder signed in to it, as the cookies a browser would send. */
function signIn(options: { readonly founder?: boolean } = {}) {
  const now = Date.now();
  const minted = mintOperatorSession(now);
  const sitting = readOperatorSession(minted?.value, now);
  if (!minted || !sitting) throw new Error("The console should be on.");
  sittingId = sitting.id;
  jar.clear();
  jar.set("ops_session", minted.value);
  if (options.founder !== false) {
    const access = mintFounderAccess({ sitting, founder, now });
    if (!access) throw new Error("A founder's cookie should be made.");
    jar.set("ops_founder", access.value);
  }
}

const tokenFor = (change: FounderChange, artifactId = id) =>
  founderFormTokenOf({
    sitting: sittingId,
    founder,
    artifactId,
    change,
  }) ?? "";

function post(
  form: Readonly<Record<string, string>>,
  options: {
    readonly artifact?: string;
    readonly origin?: string | null;
    readonly site?: string;
  } = {}
) {
  const artifact = options.artifact ?? id;
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
    "sec-fetch-site": options.site ?? "same-origin",
  });
  if (options.origin !== null) headers.set("origin", options.origin ?? origin);
  return POST(
    new Request(`${origin}/ops/prompts/change/${artifact}`, {
      method: "POST",
      headers,
      body: new URLSearchParams(form).toString(),
    }),
    { params: Promise.resolve({ id: artifact.split("/") }) }
  );
}

/** What the page would be told: the notice sealed into the address it is sent back to. */
function noticeOf(response: Response, artifact = id) {
  const location = response.headers.get("location") ?? "";
  const url = new URL(location, origin);
  expect(url.pathname).toBe(`/ops/prompts/${artifact}`);
  return openNotice(url.searchParams.get("notice") ?? undefined, {
    sitting: sittingId,
    artifact,
    now: Date.now(),
  });
}

/** The label a page drawn now carries: the changes on record, then what serves (PRG127). */
async function servingNow() {
  const changes = await servingChangesOf(testDb, id);
  return servingStateOf(await testDb.select().from(promptActive), id, changes);
}

const propose = (text = clearer) =>
  post({
    intent: "propose",
    csrf: tokenFor("propose"),
    text,
    reason: "A clearer question",
  });

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  await testDb.delete(promptActive);
  await testDb.delete(promptApprovals);
  await testDb.delete(promptVersions);
  await testDb.delete(promptAudit);
  signIn();
});

afterEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
});

afterAll(async () => {
  await pglite.close();
});

describe("a founder's change on /ops/prompts/<id>", () => {
  it("proposes, approves, activates and rolls back, each named for the founder", async () => {
    // A browser sends a text area's lines with CR LF: the words are the seed's own LF lines.
    const proposed = await propose(clearer.replaceAll("\n", "\r\n"));
    expect(proposed.status).toBe(303);
    expect(noticeOf(proposed)).toMatchObject({
      outcome: "proposed",
      version: 2,
    });
    const [version] = await testDb.select().from(promptVersions);
    expect(version).toMatchObject({ proposedBy: actor, version: 2 });
    expect(version?.body).not.toContain("\r");

    const approved = await post({
      intent: "approve",
      csrf: tokenFor("approve"),
      version: "2",
      reason: "Reads better",
    });
    expect(noticeOf(approved)).toMatchObject({ outcome: "approved" });

    const activated = await post({
      intent: "activate",
      csrf: tokenFor("activate"),
      version: "2",
      scope: "population:founder",
      seen: await servingNow(),
      reason: "Founders first",
    });
    expect(noticeOf(activated)).toMatchObject({
      outcome: "activated",
      version: 2,
      scope: "population:founder",
    });

    const back = await post({
      intent: "rollback",
      csrf: tokenFor("rollback"),
      to: "seed",
      scope: "population:founder",
      seen: await servingNow(),
      reason: "Back for now",
    });
    expect(noticeOf(back)).toMatchObject({
      outcome: "rolled_back",
      scope: "population:founder",
    });
    const audit = await testDb
      .select({ actor: promptAudit.actor, action: promptAudit.action })
      .from(promptAudit)
      .where(eq(promptAudit.artifactId, id));
    expect(audit.map((row) => row.action).toSorted()).toEqual([
      "activated",
      "approved",
      "proposed",
      "rolled_back",
    ]);
    expect(audit.every((row) => row.actor === actor)).toBe(true);
  });

  it("tells the page what came of it in this sitting alone, never naming the sitting", async () => {
    const proposed = await propose();
    const location = proposed.headers.get("location") ?? "";
    expect(location).not.toContain(sittingId);
    expect(noticeOf(proposed)?.outcome).toBe("proposed");
    const value = new URL(location, origin).searchParams.get("notice") ?? "";
    for (const bound of [
      { sitting: "b".repeat(32), artifact: id, now: Date.now() },
      { sitting: sittingId, artifact: "question/other", now: Date.now() },
      { sitting: sittingId, artifact: id, now: Date.now() + 16 * 60 * 1000 },
    ]) {
      expect(openNotice(value, bound)).toBeUndefined();
    }
  });

  it("says why the rules refused a change, and writes nothing", async () => {
    const refused = await propose(
      seedText.replace('"value": 0.7', '"value": 0.5')
    );
    const notice = noticeOf(refused);
    expect(notice?.outcome).toBe("refused");
    expect(notice?.lines.join(" ")).toContain("the registry design's D9");
    expect(await testDb.select().from(promptVersions)).toHaveLength(0);
  });

  it("refuses an activation from a page drawn before what serves moved", async () => {
    await propose();
    await post({
      intent: "approve",
      csrf: tokenFor("approve"),
      version: "2",
      reason: "Reads better",
    });
    const drawn = await servingNow();
    await testDb.insert(promptActive).values({
      artifactId: id,
      scope: "all",
      mode: "seed",
      killed: true,
      updatedBy: "dhruv",
      reason: "Killed while the page was open",
    });
    const stale = await post({
      intent: "activate",
      csrf: tokenFor("activate"),
      version: "2",
      scope: "all",
      seen: drawn,
      reason: "Lift it",
    });
    expect(noticeOf(stale)?.lines.join(" ")).toContain(
      "changed after this page was drawn"
    );
    const [row] = await testDb.select().from(promptActive);
    expect(row).toMatchObject({ killed: true, mode: "seed" });
  });

  it("asks a founder to sign in first, and changes nothing without one", async () => {
    signIn({ founder: false });
    const response = await propose();
    expect(noticeOf(response)?.outcome).toBe("signin");
    // A founder's cookie made for another sitting is nobody's in this one.
    const minted = mintOperatorSession(Date.now());
    const other = readOperatorSession(minted?.value, Date.now());
    if (!other) throw new Error("The console should be on.");
    jar.set(
      "ops_founder",
      mintFounderAccess({ sitting: other, founder, now: Date.now() })?.value ??
        ""
    );
    expect(noticeOf(await propose())?.outcome).toBe("signin");
    expect(await testDb.select().from(promptVersions)).toHaveLength(0);
  });

  it("makes no change for a founder's cookie and form token the console's token alone can sign (PRG125)", async () => {
    // The cold check's forgery, step by step: a sitting the token holds, then a founder's cookie and a
    // form's token for references nobody's code made, each under a key derived from the token alone.
    const byTokenAlone = (purpose: string, body: string) =>
      createHmac("sha256", createHmac("sha256", token).update(purpose).digest())
        .update(body)
        .digest("base64url");
    const ends = Date.now() + 29 * 60 * 1000;
    const forms = [
      ["aaaaaaaaaaaaaaaa", "propose", { text: clearer }],
      ["bbbbbbbbbbbbbbbb", "approve", { version: "2" }],
    ] as const;
    for (const [madeUp, change, fields] of forms) {
      const body = `f1.${String(ends)}.${sittingId}.${madeUp}`;
      jar.set(
        "ops_founder",
        `${body}.${byTokenAlone("operator-founder-access-v1", body)}`
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const response = await post({
        intent: change,
        csrf: byTokenAlone(
          "operator-founder-form-v1",
          [sittingId, madeUp, id, change].join("\u0000")
        ),
        reason: "Looks fine",
        ...fields,
      });
      expect(noticeOf(response)?.outcome).toBe("signin");
    }
    expect(await testDb.select().from(promptVersions)).toHaveLength(0);
    expect(await testDb.select().from(promptApprovals)).toHaveLength(0);
    expect(await testDb.select().from(promptAudit)).toHaveLength(0);
  });

  it("takes no form whose token was drawn for another change, artifact or sitting", async () => {
    const forms = [
      { csrf: tokenFor("approve") },
      { csrf: tokenFor("propose", "question/other") },
      { csrf: "" },
    ];
    for (const form of forms) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const response = await post({
        intent: "propose",
        text: clearer,
        reason: "A clearer question",
        ...form,
      });
      expect(response.status).toBe(403);
    }
    const drawn = tokenFor("propose");
    signIn();
    const response = await post({
      intent: "propose",
      csrf: drawn,
      text: clearer,
      reason: "A clearer question",
    });
    expect(response.status).toBe(403);
    expect(await testDb.select().from(promptVersions)).toHaveLength(0);
  });

  it("takes a post from our own origin alone", async () => {
    for (const options of [
      { origin: "https://elsewhere.example", site: "cross-site" },
      { origin: null },
      { origin: "https://elsewhere.example" },
      { site: "same-site" },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const response = await post(
        {
          intent: "propose",
          csrf: tokenFor("propose"),
          text: clearer,
          reason: "A clearer question",
        },
        options
      );
      expect(response.status).toBe(403);
    }
    expect(await testDb.select().from(promptVersions)).toHaveLength(0);
  });

  it("offers no kill, names no artifact with no seed, and asks for a sitting", async () => {
    const kill = await post({
      intent: "kill",
      csrf: tokenFor("propose"),
      reason: "Stop it",
    });
    expect(kill.status).toBe(400);
    const unknown = await post(
      {
        intent: "propose",
        csrf: tokenFor("propose", "question/nothing-here"),
        text: clearer,
        reason: "A clearer question",
      },
      { artifact: "question/nothing-here" }
    );
    expect(unknown.status).toBe(404);
    jar.clear();
    const away = await propose();
    expect(away.status).toBe(303);
    expect(away.headers.get("location")).toBe("/ops/login");
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect((await propose()).status).toBe(404);
    expect(await testDb.select().from(promptVersions)).toHaveLength(0);
  });

  it("takes no activation or roll back that does not say what served when it was drawn", async () => {
    const response = await post({
      intent: "rollback",
      csrf: tokenFor("rollback"),
      to: "seed",
      scope: "all",
      reason: "Back",
    });
    expect(response.status).toBe(400);
    expect(await testDb.select().from(promptActive)).toHaveLength(0);
  });
});
