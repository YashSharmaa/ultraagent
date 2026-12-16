import { describe, expect, it, vi } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeComposio, fakeComposioHost } from "@tests/helpers/fake-composio";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { PortError, VendorStatusError } from "@core/ports/common";
import { appErrorCodes, strictAppCallPolicy } from "@core/ports/apps";
import type { AppCallPolicy, AppSpendHold } from "@core/ports/apps";
import { AnswerTooLargeError } from "@core/ports/read-body";
import { composioAppsDefinition } from "./definition";
import { carriesStagedFile, kindOf } from "./port";
import { appCallPricing, appCallRoutes, routeOf } from "./prices";
import { readbackMismatch, sessionBody, sessionKey } from "./session";
import { catalogueAction, schemaFacts, toolSchema } from "./snapshot";
import { storedCatalogue } from "./stored";
import { ComposioWire } from "./wire";

// The repository ships the snapshot empty: these run on a made-up one, read from the fake
// service's made-up toolkits by the snapshot's own code.
vi.mock("./catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("./catalogue/files", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
);

// Test keys built at run time, never literals.
const key = ["cmp", "test", "x".repeat(16)].join("_");
const now = Date.parse("2026-11-21T03:00:00.000Z");
const ownerA = `u_${"a".repeat(64)}`;
const ownerB = `u_${"b".repeat(64)}`;
const founders: AppCallPolicy = {
  ...strictAppCallPolicy,
  retention: "founders-test",
};
const catalogue = await storedCatalogue();
const airtable = catalogue.toolkits.find(
  (toolkit) => toolkit.app === "airtable"
);
const actionIn = (slug: string) => {
  const found = airtable?.actions.find((action) => action.action === slug);
  if (!found) throw new Error(`${slug} is not in the snapshot`);
  return found;
};
const listBases = actionIn("AIRTABLE_LIST_BASES");
const createRecords = actionIn("AIRTABLE_CREATE_RECORDS");

function setup(options: { readonly answerBytes?: number } = {}) {
  const fake = new FakeComposio({ main: key });
  const port = composioAppsDefinition.create({
    env: { COMPOSIO_API_KEY: key },
    fetch: fake.fetch,
    now: () => now,
    routeFor: () => ({ model: "none" }),
    vendorCalls: {
      inFlight: 4,
      attempts: 4,
      firstWaitMs: 1000,
      longestWaitMs: 10_000,
      answerBytes: options.answerBytes,
    },
  });
  const config = fake.addAuthConfig({ toolkit: { slug: "airtable" } });
  const account = fake.addAccount({
    user_id: ownerA,
    app: "airtable",
    authConfig: config.id,
  });
  const accounted: { route?: string | undefined; state: string }[] = [];
  const ctl = {
    market: "us",
    signal: new AbortController().signal,
    account: (usage: { route?: string | undefined; state: string }) =>
      accounted.push(usage),
  };
  return { fake, port, config, account, ctl, accounted };
}

const isCode = (code: string) => (error: Error) =>
  error instanceof PortError && error.code === code;

const sessionBodySchema = z.record(z.string(), jsonValueSchema);
const price = (route: string) =>
  appCallPricing({ kind: "app-call", route, calls: 1, state: "finished" });
const sessionBodies = (fake: FakeComposio) =>
  fake.requests
    .filter(
      (request) =>
        request.method === "POST" &&
        request.path.endsWith("/tool_router/session")
    )
    .map((request) => sessionBodySchema.parse(request.body));

describeAdapterContract("composio", {
  definition: composioAppsDefinition,
  env: { COMPOSIO_API_KEY: key },
  expectedHost: fakeComposioHost,
  market: "us",
  now,
  respond: (() => {
    const fake = new FakeComposio({ main: key });
    return (request) =>
      fake.handle(
        new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body:
            request.method === "GET" || request.method === "DELETE"
              ? undefined
              : request.body,
        })
      );
  })(),
  // Session calls carry the vendor's required `user_id` (our opaque ref), which the contract's
  // identity-key rule would name, so the exercise covers the calls that carry no owner; the owner
  // on the wire is held by its own test below.
  exercise: async (port, contractCtl) => {
    await port.listApps(contractCtl);
    await port.actionsOf({ app: "airtable" }, contractCtl);
    await port.describe(
      { app: "airtable", action: "AIRTABLE_LIST_BASES" },
      contractCtl
    );
  },
});

describe("composio apps on the wire", () => {
  it("sends only the opaque owner ref, and refuses anything else before any request", async () => {
    const { fake, port, account, ctl } = setup();
    await expect(
      port.run(
        {
          owner: "+15550100123",
          accountId: account.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.ownerMismatch));
    expect(fake.requests).toHaveLength(0);
    const ran = await port.run(
      {
        owner: ownerA,
        accountId: account.id,
        app: "airtable",
        action: listBases.action,
        version: listBases.version,
        kind: "read",
        arguments: {},
        policy: founders,
      },
      ctl
    );
    expect(ran.ok).toBe(true);
    for (const body of sessionBodies(fake)) expect(body.user_id).toBe(ownerA);
    expect(JSON.stringify(fake.requests)).not.toContain("+1555");
  });

  it("sets every session default on the wire, and pins the one account", async () => {
    const { fake, port, account, ctl } = setup();
    await port.run(
      {
        owner: ownerA,
        accountId: account.id,
        app: "airtable",
        action: listBases.action,
        version: listBases.version,
        kind: "read",
        arguments: {},
        policy: founders,
      },
      ctl
    );
    const [body] = sessionBodies(fake);
    expect(body).toMatchObject({
      toolkits: { enable: ["airtable"] },
      connected_accounts: { airtable: [account.id] },
      tags: {
        enable: ["readOnlyHint"],
        disable: ["createHint", "updateHint", "destructiveHint"],
      },
      instant: false,
      workbench: { enable: false },
      search: { enable: false },
      execute: { enable_multi_execute: false },
      manage_connections: { enable: false, enable_connection_removal: false },
      multi_account: { enable: false },
      proxy_execute: { enable: false },
    });
    expect(body).not.toHaveProperty("hooks");
    expect(body).not.toHaveProperty("preload");
  });

  it("refuses a session whose readback differs, before anything runs", async () => {
    const { fake, port, account, ctl } = setup();
    fake.tamper = (config) => ({ ...config, instant: true });
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: account.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.sessionMismatch));
    expect(fake.executions).toHaveLength(0);
    expect(fake.sessions.size).toBe(0);
  });

  it("never runs one owner's read on a session made for another, and reads a cached session back each time", async () => {
    const { fake, port, config, account, ctl } = setup();
    const other = fake.addAccount({
      user_id: ownerB,
      app: "airtable",
      authConfig: config.id,
    });
    const read = (owner: string, accountId: string) =>
      port.run(
        {
          owner,
          accountId,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      );
    await read(ownerA, account.id);
    await read(ownerB, other.id);
    await read(ownerA, account.id);
    const sessionsUsed = fake.executions.map((execution) => execution.session);
    expect(new Set(sessionsUsed).size).toBe(2);
    expect(sessionsUsed[0]).toBe(sessionsUsed[2]);
    const readbacks = fake.requests.filter(
      (request) =>
        request.method === "GET" &&
        /\/tool_router\/session\/[^/]+$/u.test(request.path)
    );
    // One readback when each was made, and one more before the cached session's second use.
    expect(readbacks).toHaveLength(3);
    // A session that reads back as someone else's is refused and dropped.
    fake.tamper = (sessionConfig) => ({ ...sessionConfig, user_id: ownerB });
    await expect(read(ownerA, account.id)).rejects.toSatisfy(
      isCode(appErrorCodes.sessionMismatch)
    );
    expect(fake.executions).toHaveLength(3);
  });

  it("refuses an account another owner holds, from its readback and from the service's own check", async () => {
    const { fake, port, config, ctl } = setup();
    const theirs = fake.addAccount({
      user_id: ownerB,
      app: "airtable",
      authConfig: config.id,
    });
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: theirs.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.ownerMismatch));
    const mine = fake.addAccount({
      user_id: ownerA,
      app: "airtable",
      authConfig: config.id,
    });
    fake.plant({
      method: "POST",
      pathPattern: /^\/tool_router\/session$/u,
      status: 400,
      code: 4306,
    });
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: mine.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.ownerMismatch));
    fake.plant({
      method: "POST",
      pathPattern: /\/execute$/u,
      status: 400,
      code: 1812,
    });
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: mine.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.ownerMismatch));
    expect(fake.executions).toHaveLength(0);
  });

  it("maps a hint changed since the snapshot to not_read, by the service's own filter", async () => {
    const { fake, port, account, ctl } = setup();
    fake.setTags(listBases.action, ["createHint", "openWorldHint"]);
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: account.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.notRead));
    expect(fake.executions).toHaveLength(0);
  });

  it("refuses a read of an action that is not shown to read, before any request", async () => {
    const { fake, port, account, ctl } = setup();
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: account.id,
          app: "airtable",
          action: createRecords.action,
          version: createRecords.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.notRead));
    expect(fake.requests).toHaveLength(0);
  });

  it("runs a write in a session holding that one slug, deletes it after, and never retries", async () => {
    const { fake, port, account, ctl } = setup();
    const write = {
      owner: ownerA,
      accountId: account.id,
      app: "airtable",
      action: createRecords.action,
      version: createRecords.version,
      kind: "write" as const,
      arguments: { baseId: "appFAKE0001", tableIdOrName: "Leads", records: [] },
      schemaHash: createRecords.schemaHash,
      policy: founders,
    };
    expect((await port.run(write, ctl)).ok).toBe(true);
    const [body] = sessionBodies(fake);
    expect(body?.tools).toEqual({
      airtable: { enable: [createRecords.action] },
    });
    expect(body).not.toHaveProperty("tags");
    expect(fake.sessions.size).toBe(0);
    fake.plant({ method: "POST", pathPattern: /\/execute$/u, status: 502 });
    await expect(port.run(write, ctl)).rejects.toSatisfy(
      isCode(appErrorCodes.unavailable)
    );
    expect(
      fake.requests.filter((request) => request.path.endsWith("/execute"))
    ).toHaveLength(2);
    expect(fake.sessions.size).toBe(0);
  });

  // LAH2: a change the app was asked to make, answered 200 neither done nor failed, reached the
  // app: it reads as one with no clear answer, never as refused before it reached it, and is sent
  // once. A read answered the same way keeps its refusal.
  it.each([
    [{ data: {}, result_type: "input_required" }],
    [{ data: {}, result_type: "in_progress" }],
    [{ data: {}, result_type: "completed", error: "partly done" }],
  ])("reads a write answered %o as unclear, sent once", async (answer) => {
    const { fake, port, account, ctl } = setup();
    fake.answer = () => answer;
    const write = {
      owner: ownerA,
      accountId: account.id,
      app: "airtable",
      action: createRecords.action,
      version: createRecords.version,
      kind: "write" as const,
      arguments: { baseId: "appFAKE0001", tableIdOrName: "Leads", records: [] },
      schemaHash: createRecords.schemaHash,
      policy: founders,
    };
    expect(await port.run(write, ctl)).toEqual({
      ok: false,
      vendorStatus: 200,
      error: appErrorCodes.unavailable,
    });
    expect(
      fake.requests.filter((request) => request.path.endsWith("/execute"))
    ).toHaveLength(1);
  });

  it("refuses a write whose schema changed since it was shown", async () => {
    const { fake, port, account, ctl } = setup();
    const write = {
      owner: ownerA,
      accountId: account.id,
      app: "airtable",
      action: createRecords.action,
      version: createRecords.version,
      kind: "write" as const,
      arguments: {},
      policy: founders,
    };
    await expect(
      port.run({ ...write, schemaHash: "0".repeat(64) }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.schemaChanged));
    fake.setTags(createRecords.action, ["createHint", "destructiveHint"]);
    await expect(
      port.run({ ...write, schemaHash: createRecords.schemaHash }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.schemaChanged));
    expect(fake.executions).toHaveLength(0);
  });

  it("honours a 429's Retry-After and refuses input_required and a staged file", async () => {
    const { fake, port, account, ctl } = setup();
    const read = {
      owner: ownerA,
      accountId: account.id,
      app: "airtable",
      action: listBases.action,
      version: listBases.version,
      kind: "read" as const,
      arguments: {},
      policy: founders,
    };
    fake.plant({
      method: "POST",
      pathPattern: /\/execute$/u,
      status: 429,
      retryAfter: 7,
      remaining: 2,
    });
    await expect(port.run(read, ctl)).rejects.toBeInstanceOf(VendorStatusError);
    await expect(port.run(read, ctl)).rejects.toMatchObject({
      code: appErrorCodes.rate,
      retryAfterMs: 7000,
    });
    fake.answer = () => ({ data: {}, result_type: "input_required" });
    expect(await port.run(read, ctl)).toEqual({
      ok: false,
      vendorStatus: 200,
      error: appErrorCodes.policyRefused,
    });
    fake.answer = () => ({
      data: { file: { s3url: "https://storage.example/f", name: "a.pdf" } },
    });
    await expect(port.run(read, ctl)).rejects.toSatisfy(
      isCode(appErrorCodes.fileRefused)
    );
  });

  // RLY9 and RLY61: a read past the cap is read on as it streams and its first part kept, which is
  // all the model was ever shown (CMX4), said as cut; the whole of it is still checked for a staged
  // file and a file's bytes; past the read's own scan limit, and for any change, it fails as too
  // large, billed as answered, and none of it is handed over.
  it("keeps a read's first part past the cap, says it is cut, checks all of it, and fails a change or an endless answer as too large", async () => {
    const { fake, port, account, ctl, accounted } = setup({
      answerBytes: 64 * 1024,
    });
    const read = {
      owner: ownerA,
      accountId: account.id,
      app: "airtable",
      action: listBases.action,
      version: listBases.version,
      kind: "read" as const,
      arguments: {},
      policy: founders,
    };
    const bases = Array.from({ length: 10_000 }, (_, at) => ({
      id: `b${String(at)}`,
    }));
    fake.answer = () => ({ data: { bases } });
    const ran = await port.run(read, ctl);
    if (!ran.ok) throw new Error("The read did not answer.");
    expect(ran.oversize).toBe(true);
    const shown = JSON.stringify(ran.data);
    // The part the model is shown is all there, exactly as the whole would have begun.
    expect(shown.length).toBeGreaterThan(founders.maxResultChars);
    let shared = 0;
    const whole = JSON.stringify({ bases });
    while (shown[shared] === whole[shared] && shared < shown.length)
      shared += 1;
    expect(shared).toBeGreaterThan(founders.maxResultChars);
    expect(shown.length).toBeLessThan(4 * founders.maxResultChars);
    expect(accounted.at(-1)?.state).toBe("finished");
    // A staged file or a file's bytes far past the part kept is still found.
    fake.answer = () => ({
      data: { bases, last: { file: { s3url: "https://storage.example/f" } } },
    });
    await expect(port.run(read, ctl)).rejects.toSatisfy(
      isCode(appErrorCodes.fileRefused)
    );
    fake.answer = () => ({
      data: { bases, last: { content_bytes: "QUJD" } },
    });
    await expect(port.run(read, ctl)).rejects.toSatisfy(
      isCode(appErrorCodes.fileRefused)
    );
    // Past its own scan limit, too large.
    fake.answer = () => ({ data: { bases } });
    await expect(
      port.run(
        { ...read, policy: { ...founders, readScanBytes: 96 * 1024 } },
        ctl
      )
    ).rejects.toSatisfy(
      (error: Error) =>
        error instanceof AnswerTooLargeError &&
        error.code === appErrorCodes.tooLarge
    );
    expect(accounted.at(-1)?.state).toBe("finished");
    // A change is read whole or not at all.
    await expect(
      port.run(
        {
          ...read,
          action: createRecords.action,
          version: createRecords.version,
          kind: "write",
          arguments: {
            baseId: "appFAKE0001",
            tableIdOrName: "Leads",
            records: [],
          },
          schemaHash: createRecords.schemaHash,
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error: Error) =>
        error instanceof AnswerTooLargeError &&
        error.code === appErrorCodes.tooLarge
    );
    fake.answer = () => ({ data: { bases: [{ id: "b1" }] } });
    expect(await port.run(read, ctl)).toMatchObject({
      ok: true,
      oversize: false,
    });
  });

  it("keeps a refusal's status when its body is past the cap, and reads no further", async () => {
    let pulled = 0;
    const wire = new ComposioWire(
      key,
      () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                pulled += 16 * 1024;
                controller.enqueue(new Uint8Array(16 * 1024).fill(0x20));
              },
            }),
            { status: 503 }
          )
        ),
      32 * 1024
    );
    const answer = await wire.send("GET", "/x", {
      signal: new AbortController().signal,
    });
    expect(answer.status).toBe(503);
    expect(answer.body).toBeUndefined();
    expect(pulled).toBeLessThanOrEqual(64 * 1024);
  });

  it("never offers or runs an action with a file in it", async () => {
    const { fake, port, account, ctl } = setup();
    const actions = await port.actionsOf({ app: "airtable" }, ctl);
    expect(actions.map((action) => action.action)).not.toContain(
      "AIRTABLE_UPLOAD_ATTACHMENT"
    );
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: account.id,
          app: "airtable",
          action: "AIRTABLE_UPLOAD_ATTACHMENT",
          version: "x",
          kind: "write",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.fileWithheld));
    expect(fake.requests).toHaveLength(0);
    const upload = fake.tools.get("AIRTABLE_UPLOAD_ATTACHMENT");
    expect(
      schemaFacts(upload?.input_parameters, upload?.output_parameters).file
    ).toBe(true);
    // The snapshot withholds it from the record the fake service holds, as it would a live one.
    expect(await catalogueAction(toolSchema.parse(upload))).toEqual({
      withheld: "file",
    });
    expect(
      await catalogueAction(toolSchema.parse(fake.tools.get(listBases.action)))
    ).toEqual({ kept: listBases });
    expect(carriesStagedFile({ a: [{ s3key: "k" }] })).toBe(true);
    expect(carriesStagedFile("https://files.composio.dev/x")).toBe(true);
    expect(carriesStagedFile({ url: "https://airtable.com/x" })).toBe(false);
  });

  it("refuses the shared one-tap sign-in under the proof, and runs it for the founders' test", async () => {
    const { fake, port, ctl } = setup();
    const shared = fake.addAuthConfig({
      toolkit: { slug: "airtable" },
      is_composio_managed: true,
      auth_scheme: "OAUTH2",
    });
    const account = fake.addAccount({
      user_id: ownerA,
      app: "airtable",
      authConfig: shared.id,
    });
    const read = {
      owner: ownerA,
      accountId: account.id,
      app: "airtable",
      action: listBases.action,
      version: listBases.version,
      kind: "read" as const,
      arguments: {},
    };
    // Strict: a shared sign-in is refused before the proof is even run, and nothing executes.
    await expect(
      port.run({ ...read, policy: strictAppCallPolicy }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.sharedAppRefused));
    expect(fake.executions).toHaveLength(0);
    expect((await port.run({ ...read, policy: founders }, ctl)).ok).toBe(true);
    const disabled = fake.addAuthConfig({
      toolkit: { slug: "airtable" },
      status: "DISABLED",
    });
    const off = fake.addAccount({
      user_id: ownerA,
      app: "airtable",
      authConfig: disabled.id,
    });
    await expect(
      port.run({ ...read, accountId: off.id, policy: founders }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.reconnect));
  });

  // CMX7: a read is never re-checked at run time, so describe's own check against the live schema
  // is what holds a read whose action changed since the snapshot.
  it("refuses to describe an action whose live schema differs from the snapshot", async () => {
    const { fake, port, ctl } = setup();
    await expect(
      port.describe({ app: "airtable", action: listBases.action }, ctl)
    ).resolves.toMatchObject({ kind: "read" });
    fake.setTags(listBases.action, ["readOnlyHint", "destructiveHint"]);
    await expect(
      port.describe({ app: "airtable", action: listBases.action }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.schemaChanged));
  });

  // CMX5: a one-tap link never opens a key form at the service: a key is typed on our own page.
  it("starts a one-tap sign-in only on a sign-in config, never on a key config", async () => {
    const { fake, port, config, ctl } = setup();
    expect(config.auth_scheme).toBe("API_KEY");
    await expect(
      port.startConnect(
        { owner: ownerA, app: "airtable", policy: founders },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.notOffered));
    const shared = fake.addAuthConfig({
      toolkit: { slug: "airtable" },
      is_composio_managed: true,
      auth_scheme: "OAUTH2",
    });
    await port.startConnect(
      { owner: ownerA, app: "airtable", policy: founders },
      ctl
    );
    const links = fake.requests.filter((request) =>
      request.path.endsWith("/connected_accounts/link")
    );
    expect(
      links.map((request) => sessionBodySchema.parse(request.body))
    ).toEqual([{ auth_config_id: shared.id, user_id: ownerA }]);
  });

  // The round-2 diagnosis's y4 fold-in (SXSF-13): a link is made only for a way the service has an
  // enabled config of, as a press then needs one, so a sign-in nobody enabled is never linked.
  it("lists only the ways an enabled config is set up for, under the call's own policy", async () => {
    const { fake, port, ctl } = setup();
    const waysOf = async (policy: AppCallPolicy) =>
      (await port.connectWays({ apps: ["airtable"], policy }, ctl)).find(
        (one) => one.app === "airtable"
      )?.ways;
    expect(await waysOf(founders)).toEqual(["key"]);
    fake.addAuthConfig({
      toolkit: { slug: "airtable" },
      is_composio_managed: true,
      auth_scheme: "OAUTH2",
      status: "DISABLED",
    });
    expect(await waysOf(founders)).toEqual(["key"]);
    fake.addAuthConfig({
      toolkit: { slug: "airtable" },
      is_composio_managed: true,
      auth_scheme: "OAUTH2",
    });
    // In the snapshot's own order: the sign-in at the app's vendor first (decision SXSF-12).
    expect(await waysOf(founders)).toEqual(["oauth-managed", "key"]);
    // Under the proof the shared one-tap app is never a way (CMB1a).
    expect(await waysOf(strictAppCallPolicy)).toEqual(["key"]);
  });

  // Step F's cold check (SXSF-19): every place an offer is described asks, so one listing answers
  // for every app asked; an app not on the list is left out, and one with no way has none.
  it("answers for many apps from one listing of the service's setups", async () => {
    const { fake, port, ctl } = setup();
    fake.addAuthConfig({
      toolkit: { slug: "jira" },
      is_composio_managed: true,
      auth_scheme: "OAUTH2",
      status: "DISABLED",
    });
    const before = fake.requests.length;
    expect(
      await port.connectWays(
        { apps: ["airtable", "jira", "gmail"], policy: founders },
        ctl
      )
    ).toEqual([
      { app: "airtable", ways: ["key"] },
      { app: "jira", ways: [] },
    ]);
    expect(
      fake.requests
        .slice(before)
        .filter(
          (request) =>
            request.method === "GET" && request.path.endsWith("/auth_configs")
        )
    ).toHaveLength(1);
    expect(await port.connectWays({ apps: [], policy: founders }, ctl)).toEqual(
      []
    );
  });

  it("reserves the price before a call and settles what it used after", async () => {
    const { fake, port, account, ctl, accounted } = setup();
    const moves: string[] = [];
    const hold = (allow: boolean): AppSpendHold => ({
      reserve: async (micros) => {
        moves.push(
          `reserve ${String(micros)} at ${String(fake.executions.length)}`
        );
        return allow;
      },
      settle: (reserved, used) =>
        moves.push(`settle ${String(reserved)} ${String(used)}`),
    });
    const read = {
      owner: ownerA,
      accountId: account.id,
      app: "airtable",
      action: listBases.action,
      version: listBases.version,
      kind: "read" as const,
      arguments: {},
      policy: founders,
    };
    await expect(
      port.run({ ...read, hold: hold(false) }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.spendCeiling));
    expect(fake.executions).toHaveLength(0);
    await port.run({ ...read, hold: hold(true) }, ctl);
    fake.plant({
      method: "POST",
      pathPattern: /\/execute$/u,
      status: 400,
      code: 4310,
    });
    await expect(
      port.run({ ...read, hold: hold(true) }, ctl)
    ).rejects.toSatisfy(isCode(appErrorCodes.policyRefused));
    expect(moves).toEqual([
      "reserve 300 at 0",
      "reserve 300 at 0",
      "settle 300 300",
      "reserve 300 at 1",
      "settle 300 0",
    ]);
    expect(accounted).toEqual([
      { kind: "app-call", route: "own", calls: 1, state: "finished" },
    ]);
  });

  it("prices each class from the list, and leaves an unknown class unknown", () => {
    expect(price("own")).toBe(300);
    expect(price("own.zdr")).toBe(400);
    expect(price("managed-premium")).toBe(2000);
    expect(price("managed-top")).toBe(10_000);
    expect(price("managed-other.zdr")).toBe(600);
    expect(price("proxy")).toBeUndefined();
    // Re-read 2026-11-27 (OLK6): a relayed call is its class's rate plus the proxy add-on.
    expect(price("managed-other.proxy")).toBe(700);
    expect(price("own.proxy")).toBe(500);
    expect(price("own.proxy.zdr")).toBe(600);
    expect(price("own.zdr.proxy")).toBeUndefined();
    expect(price("own.proxy.proxy")).toBeUndefined();
    // The grammar the ledger refused (v0.33.19, CMC1) is no route of ours any more.
    expect(price("managed-other+proxy")).toBeUndefined();
    expect(price("own+zdr")).toBeUndefined();
    expect(
      appCallPricing({ kind: "model", route: "own", state: "finished" })
    ).toBeUndefined();
  });

  // The 2026-11-28 fault (CMC1): `+` is no code character, so `cost_daily`'s check refused every
  // relayed call's row. `tests/observability/cost-meter.test.ts` holds each form to the check itself.
  it("makes every route from code characters alone, and prices every one it makes", () => {
    const made = (
      ["own", "managed-premium", "managed-top", "managed-other"] as const
    )
      .flatMap((priceClass) =>
        [false, true].flatMap((zdr) =>
          [false, true].map((proxy) => routeOf(priceClass, zdr, proxy))
        )
      )
      .toSorted();
    expect(made).toEqual([...appCallRoutes()].toSorted());
    for (const route of made) {
      expect(route).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u);
      expect(price(route)).toBeGreaterThan(0);
    }
  });

  it("revokes, then deletes with revoke_on_delete, and resolves only once the delete is answered", async () => {
    const { fake, port, account, ctl } = setup();
    const ref = { owner: ownerA, accountId: account.id, app: "airtable" };
    fake.revokeStatus = 400;
    fake.deleteStatus = 500;
    await expect(port.disconnect(ref, ctl)).rejects.toSatisfy(
      isCode(appErrorCodes.unavailable)
    );
    expect(fake.accounts.has(account.id)).toBe(true);
    fake.deleteStatus = 200;
    expect(await port.disconnect(ref, ctl)).toEqual({ revoke: "unsupported" });
    expect(fake.deleted).toEqual([{ id: account.id, revokeOnDelete: true }]);
    // Already gone: answered, and nothing to take back.
    expect(await port.disconnect(ref, ctl)).toEqual({ revoke: "failed" });
  });

  it("never disconnects an account another owner holds", async () => {
    const { fake, port, account, ctl } = setup();
    await expect(
      port.disconnect(
        { owner: ownerB, accountId: account.id, app: "airtable" },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.ownerMismatch));
    expect(fake.deleted).toHaveLength(0);
    expect(fake.revoked).toHaveLength(0);
  });

  it("forgets an owner: pages through every status and deletes each with revoke, and no one else's", async () => {
    const { fake, port, config, ctl } = setup();
    for (let index = 0; index < 120; index += 1) {
      fake.addAccount({
        user_id: ownerA,
        app: "airtable",
        authConfig: config.id,
        status:
          index % 3 === 0
            ? "INITIATED"
            : index % 3 === 1
              ? "EXPIRED"
              : "ACTIVE",
      });
    }
    const theirs = fake.addAccount({
      user_id: ownerB,
      app: "airtable",
      authConfig: config.id,
    });
    // Even a list that comes back with someone else's account in it deletes only the owner's.
    fake.listIgnoresOwner = true;
    expect(await port.forgetOwner({ owner: ownerA }, ctl)).toEqual({
      deleted: 121,
      failed: 1,
    });
    expect([...fake.accounts.keys()]).toEqual([theirs.id]);
    expect(fake.deleted.every((entry) => entry.revokeOnDelete)).toBe(true);
    const lists = fake.requests.filter(
      (request) =>
        request.method === "GET" && request.path.endsWith("/connected_accounts")
    );
    expect(lists.length).toBeGreaterThan(1);
    for (const list of lists) {
      const query = new URLSearchParams(list.query);
      expect(query.get("user_ids")).toBe(ownerA);
      expect(query.get("statuses")?.split(",")).toEqual(
        expect.arrayContaining([
          "ACTIVE",
          "INITIATED",
          "EXPIRED",
          "FAILED",
          "INACTIVE",
        ])
      );
    }
  });

  it("connects by key with only the app's own fields, which reach the service and no error", async () => {
    const { fake, port, ctl } = setup();
    const token = ["pat", "x".repeat(20)].join("");
    await expect(
      port.connectWithKey(
        {
          owner: ownerA,
          app: "airtable",
          fields: { other: token },
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.badRequest));
    // A field the app does not declare is refused even beside the right one.
    await expect(
      port.connectWithKey(
        {
          owner: ownerA,
          app: "airtable",
          fields: { generic_api_key: token, other: token },
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.badRequest));
    expect(fake.requests).toHaveLength(0);
    const { accountId } = await port.connectWithKey(
      {
        owner: ownerA,
        app: "airtable",
        fields: { generic_api_key: token },
        policy: founders,
      },
      ctl
    );
    expect(fake.accounts.get(accountId)?.heldFields).toEqual({
      generic_api_key: token,
    });
    fake.plant({
      method: "POST",
      pathPattern: /^\/connected_accounts$/u,
      status: 400,
      code: 400,
    });
    let refused = "nothing thrown";
    try {
      await port.connectWithKey(
        {
          owner: ownerA,
          app: "airtable",
          fields: { generic_api_key: token },
          policy: founders,
        },
        ctl
      );
    } catch (error) {
      refused =
        error instanceof PortError
          ? `${error.code} ${error.message} ${JSON.stringify(error)}`
          : "not a port error";
    }
    expect(refused).toContain(appErrorCodes.badRequest);
    expect(refused).not.toContain(token);
  });

  it("deletes an account completed for an app not on the list", async () => {
    const { fake, port, ctl } = setup();
    const config = fake.addAuthConfig({
      toolkit: { slug: "gmail" },
      is_composio_managed: true,
    });
    const account = fake.addAccount({
      user_id: ownerA,
      app: "gmail",
      authConfig: config.id,
      status: "INITIATED",
    });
    await expect(
      port.completeConnect(
        { owner: ownerA, sessionUri: `session:${account.id}` },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.notOffered));
    expect(fake.deleted).toEqual([{ id: account.id, revokeOnDelete: true }]);
  });

  it("asks for the result check only where the settings turn it on, and the free plan refuses it", async () => {
    const { fake, port, account, ctl } = setup();
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: account.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: { ...founders, injectionCheckOnResults: true },
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.policyRefused));
    expect(sessionBodies(fake)[0]?.hooks).toEqual([
      {
        id: "results-injection",
        type: "after_execute",
        applies_to: "all",
        handler: { type: "prompt_injection_check", action: "block" },
      },
    ]);
    fake.paidPlan = true;
    expect(
      (
        await port.run(
          {
            owner: ownerA,
            accountId: account.id,
            app: "airtable",
            action: listBases.action,
            version: listBases.version,
            kind: "read",
            arguments: {},
            policy: { ...founders, injectionCheckOnResults: true },
          },
          ctl
        )
      ).ok
    ).toBe(true);
  });
});

describe("the catalogue snapshot", () => {
  it("holds no Google app, and every offered action's identifiers, links and hints follow the schema rules", () => {
    expect(
      catalogue.toolkits.some(
        (toolkit) => toolkit.app.startsWith("google") || toolkit.app === "gmail"
      )
    ).toBe(false);
    expect(listBases.tags).toEqual(["readOnlyHint"]);
    expect(kindOf(listBases)).toBe("read");
    expect(kindOf(createRecords)).toBe("write");
    expect(kindOf({ ...listBases, urlArgs: ["webhook_url"] })).toBe("write");
    expect(actionIn("AIRTABLE_GET_RECORD").identifierArgs).toEqual([
      "baseId",
      "recordId",
    ]);
    // A table given by id or by name is free text, so it is never filled from a read.
    expect(createRecords.identifierArgs).not.toContain("tableIdOrName");
  });

  it("never marks an address, a link or a recipient as an identifier, and withholds a file anywhere", () => {
    const facts = schemaFacts(
      {
        type: "object",
        properties: {
          deal_id: { type: "integer" },
          person_id: { type: "string", format: "email" },
          recipient_id: { type: "string" },
          to: { type: "string" },
          callback_url: { type: "string" },
          homepage: { type: "string", format: "uri" },
          note: { type: "string" },
        },
      },
      {
        type: "object",
        properties: { data: { $ref: "#/$defs/Row" } },
        $defs: {
          Row: {
            type: "object",
            properties: { id: { type: "string" }, email: { type: "string" } },
          },
        },
      }
    );
    expect(facts.identifierArgs).toEqual(["deal_id"]);
    expect(facts.urlArgs).toEqual(["callback_url", "homepage"]);
    expect(facts.identifierOutputs).toEqual(["id"]);
    expect(facts.file).toBe(false);
    expect(
      schemaFacts(
        {
          type: "object",
          properties: { body: { type: "string", contentEncoding: "base64" } },
        },
        undefined
      ).file
    ).toBe(true);
    expect(
      schemaFacts(undefined, {
        type: "object",
        properties: { report: { type: "object", file_downloadable: true } },
      }).file
    ).toBe(true);
  });

  // The fresh-eyes check of 2026-11-21 (CMX1): the shipped file still named 12 recipient keys
  // (SALESFORCE_SEND_MASS_EMAIL's `recipient_ids` among them) as identifiers.
  it("agrees with the schema rules on every shipped action's identifier arguments", () => {
    const stale = catalogue.toolkits.flatMap((toolkit) =>
      toolkit.actions.flatMap((action) =>
        action.identifierArgs
          .filter(
            (arg) =>
              !schemaFacts(
                { type: "object", properties: { [arg]: { type: "string" } } },
                undefined
              ).identifierArgs.includes(arg)
          )
          .map((arg) => `${action.action}.${arg}`)
      )
    );
    expect(stale).toEqual([]);
  });
});

// The relay (OLK3): our own Outlook adapters' Graph requests on an Outlook the service holds.
/** What the relay route was sent, of everything the fake service was asked. */
const proxyCalls = (fake: FakeComposio) =>
  fake.requests.filter((request) => request.path.endsWith("/proxy_execute"));

/** A query string from its pairs, as an adapter builds one. */
const query = (pairs: Record<string, string>) =>
  new URLSearchParams(pairs).toString();

/** `enable` and `disable` as the service's readback writes them. */
function renamed(value: JsonValue | undefined): JsonObject {
  const record = z.record(z.string(), jsonValueSchema).safeParse(value);
  return record.success
    ? Object.fromEntries(
        Object.entries(record.data).map(([name, entry]) => [
          name === "enable"
            ? "enabled"
            : name === "disable"
              ? "disabled"
              : name,
          entry,
        ])
      )
    : {};
}

/** A session made to `spec` read back as the service writes it, changed as a test needs. */
function readback(
  spec: Parameters<typeof sessionBody>[0],
  change: (config: JsonObject) => JsonObject = (config) => config
) {
  const sent = sessionBody(spec);
  const config = {
    user_id: spec.owner,
    toolkits: renamed(sent.toolkits),
    connected_accounts: sent.connected_accounts ?? {},
    tools: Object.fromEntries(
      Object.entries(
        z.record(z.string(), jsonValueSchema).safeParse(sent.tools).data ?? {}
      ).map(([app, entry]) => [app, renamed(entry)])
    ),
    tags: renamed(sent.tags),
    instant: false,
    workbench: { enable: false },
    search: { enable: false },
    execute: { enable_multi_execute: false },
    manage_connections: { enabled: false },
    multi_account: { enable: false },
    proxy_execute: sent.proxy_execute ?? { enable: false },
  } satisfies JsonObject;
  return readbackMismatch(spec, "trs_1", {
    session_id: "trs_1",
    config: change(config),
  });
}

describe("the relay", () => {
  const summaryFields =
    "id,conversationId,from,toRecipients,subject,receivedDateTime,internetMessageId,bodyPreview,categories,isRead,flag";
  const mailPrefer = 'outlook.body-content-type="text"';
  const graph = "https://graph.microsoft.com/v1.0/me";
  const searchUrl = `${graph}/messages?${new URLSearchParams({
    $top: "5",
    $select: summaryFields,
    $search: '"lunch"',
  }).toString()}`;
  const mailHeaders = { accept: "application/json", prefer: mailPrefer };

  function relaySetup(options: { readonly managed?: boolean } = {}) {
    const base = setup();
    const config = base.fake.addAuthConfig({
      toolkit: { slug: "outlook" },
      auth_scheme: "OAUTH2",
      is_composio_managed: options.managed ?? true,
    });
    const outlook = base.fake.addAccount({
      user_id: ownerA,
      app: "outlook",
      authConfig: config.id,
    });
    const reserved: number[] = [];
    const settled: [number, number][] = [];
    let allow: boolean | "plan" = true;
    const hold: AppSpendHold = {
      reserve: (micros) => {
        reserved.push(micros);
        return Promise.resolve(allow === true);
      },
      settle: (reservedMicros, usedMicros) => {
        settled.push([reservedMicros, usedMicros]);
      },
      refusedBy: () => (allow === "plan" ? "plan" : "spend"),
    };
    const graphSeen: { url: string; authorization: string | null }[] = [];
    base.fake.proxyTarget = (request) => {
      graphSeen.push({
        url: request.url,
        authorization: request.headers.get("authorization"),
      });
      return Response.json(
        { value: [{ id: "AAMk1", subject: "lunch" }] },
        { headers: { "retry-after": "3" } }
      );
    };
    const relay = (
      request: Partial<{
        app: string;
        method: string;
        url: string;
        headers: Readonly<Record<string, string>>;
        body: Record<string, JsonValue>;
        policy: AppCallPolicy;
      }> = {}
    ) =>
      base.port.relay(
        {
          owner: ownerA,
          accountId: outlook.id,
          app: "outlook",
          method: "GET",
          url: searchUrl,
          headers: mailHeaders,
          policy: founders,
          hold,
          ...request,
        },
        base.ctl
      );
    return {
      ...base,
      outlook,
      relay,
      reserved,
      settled,
      graphSeen,
      setAllow: (value: boolean | "plan") => {
        allow = value;
      },
    };
  }

  it("relays a mail search once, and hands back Graph's status, retry-after and body", async () => {
    const { fake, relay, graphSeen } = relaySetup();
    const answer = await relay();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("retry-after")).toBe("3");
    expect(await answer.json()).toEqual({
      value: [{ id: "AAMk1", subject: "lunch" }],
    });
    const [sent] = proxyCalls(fake);
    expect(proxyCalls(fake)).toHaveLength(1);
    expect(sent?.body).toEqual({
      toolkit_slug: "outlook",
      endpoint: `${graph}/messages`,
      method: "GET",
      parameters: [
        { name: "$top", value: "5", type: "query" },
        { name: "$select", value: summaryFields, type: "query" },
        { name: "$search", value: '"lunch"', type: "query" },
        { name: "accept", value: "application/json", type: "header" },
        { name: "prefer", value: mailPrefer, type: "header" },
      ],
    });
    // The request Graph got is the adapter's own, with the service's sign-in and none of ours.
    expect(fake.proxied).toEqual([
      { method: "GET", url: searchUrl, headers: mailHeaders, body: undefined },
    ]);
    expect(graphSeen[0]?.authorization).toMatch(
      /^Bearer held-by-the-service-/u
    );
  });

  // The cold check of 2026-11-27: a file on this route comes as `binary_data` alone, so a link in
  // someone's mail to the service's own site is their words, never a staged file.
  it("hands back Graph's own body whole when a mail in it holds a link to the service's own site", async () => {
    const { fake, relay } = relaySetup();
    const mail = {
      value: [
        {
          id: "AAMk2",
          subject: "Proxy notes",
          bodyPreview: "https://app.composio.dev/settings has the switch",
          body: {
            contentType: "text",
            content:
              "https://docs.composio.dev/docs/proxy-execute has the shape we need.",
          },
        },
      ],
    };
    fake.proxyTarget = () => Response.json(mail);
    const answer = await relay();
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual(mail);
  });

  it("refuses every request off the table, and sends nothing for any of them", async () => {
    const { fake, relay } = relaySetup();
    const offTable: Parameters<typeof relay>[0][] = [
      {
        url: `${graph}/messages?${query({ $top: "5", $select: summaryFields, $search: '"a"', $expand: "attachments" })}`,
      },
      {
        url: `${graph}/messages/AAMk1/attachments?${query({ $select: "id,name,contentBytes" })}`,
      },
      { url: `${graph}/messages/AAMk1/attachments` },
      { url: `${graph}/messages/AAMk1/attachments/att1` },
      {
        method: "POST",
        url: `${graph}/messages/AAMk1/attachments`,
        body: { name: "x.pdf", contentBytes: "JVBERi0x" },
      },
      { url: searchUrl.replace("/v1.0/me/", "/v1.0/users/x/") },
      { url: searchUrl.replace("graph.microsoft.com", "graph.example.com") },
      { headers: { ...mailHeaders, authorization: "Bearer ours" } },
      { headers: { ...mailHeaders, "x-extra": "1" } },
      {
        url: `${graph}/messages/a%2Fb?${query({ $select: "from,internetMessageHeaders" })}`,
      },
      {
        url: `${graph}/messages/..?${query({ $select: "from,internetMessageHeaders" })}`,
      },
      {
        url: `${graph}/messages?${query({ $top: "5", $select: summaryFields, $search: '"a"b"' })}`,
      },
      { url: `${searchUrl}#part` },
      { app: "airtable" },
    ];
    for (const request of offTable) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, each refused alone.
      await expect(relay(request)).rejects.toSatisfy(
        isCode(appErrorCodes.routeRefused)
      );
    }
    expect(fake.requests).toHaveLength(0);
  });

  it("refuses under the strict policy before anything is read or sent", async () => {
    const { fake, relay } = relaySetup();
    await expect(relay({ policy: strictAppCallPolicy })).rejects.toSatisfy(
      isCode(appErrorCodes.retentionUnproven)
    );
    expect(fake.requests).toHaveLength(0);
  });

  it("makes its session with proxy on, no tools or tags and the account pinned, and reads it back before each send", async () => {
    const { fake, relay, outlook } = relaySetup();
    await relay();
    await relay();
    const bodies = sessionBodies(fake);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      toolkits: { enable: ["outlook"] },
      connected_accounts: { outlook: [outlook.id] },
      proxy_execute: { enable: true },
      instant: false,
      workbench: { enable: false },
      search: { enable: false },
      execute: { enable_multi_execute: false },
      manage_connections: { enable: false, enable_connection_removal: false },
      multi_account: { enable: false },
    });
    expect(bodies[0]).not.toHaveProperty("tools");
    expect(bodies[0]).not.toHaveProperty("tags");
    const order = fake.requests
      .filter((request) => request.path.includes("/tool_router/session"))
      .map((request) =>
        request.path.endsWith("/proxy_execute")
          ? "send"
          : request.method === "GET"
            ? "readback"
            : request.method
      );
    expect(order).toEqual(["POST", "readback", "send", "readback", "send"]);
    // A readback that shows a tool list is refused, and nothing more is sent.
    fake.tamper = (config) => ({
      ...config,
      tools: { outlook: { enabled: ["OUTLOOK_LIST_MESSAGES"] } },
    });
    await expect(relay()).rejects.toSatisfy(
      isCode(appErrorCodes.sessionMismatch)
    );
    expect(proxyCalls(fake)).toHaveLength(2);
  });

  it("makes one session for requests sent at once, read back once as it is made", async () => {
    const { fake, relay } = relaySetup();
    await Promise.all([relay(), relay(), relay()]);
    expect(sessionBodies(fake)).toHaveLength(1);
    expect(proxyCalls(fake)).toHaveLength(3);
  });

  it("says the service's own refusals in closed codes, never as our key refused", async () => {
    const refusals: [number, string, string][] = [
      [401, "Unauthorized", appErrorCodes.proxyRefused],
      [403, "ToolRouterV2_ProxyExecutionDisabled", appErrorCodes.proxyRefused],
      [400, "ToolRouterV2_OriginMismatch", appErrorCodes.proxyRefused],
      [400, "ToolRouterV2_MissingAuthContext", appErrorCodes.proxyRefused],
      [402, "PaymentRequired", appErrorCodes.planLimit],
      [413, "PayloadTooLarge", appErrorCodes.badRequest],
      [422, "Unprocessable", appErrorCodes.reconnect],
    ];
    for (const [status, slug, code] of refusals) {
      const { fake, relay } = relaySetup();
      fake.proxyRefusal = { status, slug };
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each on a fresh instance.
      await expect(relay()).rejects.toSatisfy(isCode(code));
    }
    for (const [answer, code] of [
      ["binary", appErrorCodes.fileRefused],
      ["staged", appErrorCodes.fileRefused],
      ["inline", appErrorCodes.fileRefused],
      ["blocked", appErrorCodes.policyRefused],
    ] as const) {
      const { fake, relay } = relaySetup();
      fake.proxyAnswer = answer;
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each on a fresh instance.
      await expect(relay()).rejects.toSatisfy(isCode(code));
    }
    // Its refusals answer for the relay route alone, so the gate's account watch leaves them.
    const only = composioAppsDefinition.routeOnlyRefusals;
    expect(
      only?.(
        new URL(
          `https://${fakeComposioHost}/api/v3.1/tool_router/session/trs_1/proxy_execute`
        )
      )
    ).toBe(true);
    expect(
      only?.(
        new URL(
          `https://${fakeComposioHost}/api/v3.1/tool_router/session/trs_1/execute`
        )
      )
    ).toBe(false);
    expect(
      only?.(new URL(`https://${fakeComposioHost}/api/v3.1/auth_configs`))
    ).toBe(false);
  });

  it("refuses when the service will not relay on a filtered session, as its own refusal", async () => {
    const { fake, relay } = relaySetup();
    await relay();
    const [made] = [...fake.sessions.values()];
    if (!made) throw new Error("no session");
    // The service sees a tool list it was never sent: proxy is off there (403).
    fake.sessions.set(made.id, {
      ...made,
      config: { ...made.config, tags: { enabled: ["readOnlyHint"] } },
    });
    fake.tamper = (config) => ({ ...config, tags: {} });
    await expect(relay()).rejects.toSatisfy(isCode(appErrorCodes.proxyRefused));
  });

  it("reserves the relayed price before each send and settles it, and counts a send with no answer as used", async () => {
    const managed = relaySetup();
    await managed.relay();
    expect(managed.reserved).toEqual([700]);
    expect(managed.settled).toEqual([[700, 700]]);
    expect(managed.accounted).toEqual([
      {
        kind: "app-call",
        route: "managed-other.proxy",
        calls: 1,
        state: "finished",
      },
    ]);
    const own = relaySetup({ managed: false });
    await own.relay();
    expect(own.reserved).toEqual([500]);
    // A refused hold sends nothing, and says which ceiling.
    const capped = relaySetup();
    capped.setAllow("plan");
    await expect(capped.relay()).rejects.toSatisfy(
      isCode(appErrorCodes.planLimit)
    );
    capped.setAllow(false);
    await expect(capped.relay()).rejects.toSatisfy(
      isCode(appErrorCodes.spendCeiling)
    );
    expect(proxyCalls(capped.fake)).toHaveLength(0);
    // Sent and never answered: billed as used, accounted abandoned, never sent again.
    const lost = relaySetup();
    const answering = lost.fake.fetch;
    let sends = 0;
    const port = composioAppsDefinition.create({
      env: { COMPOSIO_API_KEY: key },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (request.url.endsWith("/proxy_execute")) {
          sends += 1;
          throw new TypeError("socket hang up");
        }
        return answering(request);
      },
      now: () => now,
      routeFor: () => ({ model: "none" }),
    });
    await expect(
      port.relay(
        {
          owner: ownerA,
          accountId: lost.outlook.id,
          app: "outlook",
          method: "GET",
          url: searchUrl,
          headers: mailHeaders,
          policy: founders,
          hold: {
            reserve: () => Promise.resolve(true),
            settle: (reservedMicros, usedMicros) => {
              lost.settled.push([reservedMicros, usedMicros]);
            },
          },
        },
        lost.ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.unavailable));
    expect(sends).toBe(1);
    expect(lost.settled).toEqual([[700, 700]]);
    expect(lost.accounted).toEqual([
      {
        kind: "app-call",
        route: "managed-other.proxy",
        calls: 1,
        state: "abandoned",
      },
    ]);
  });

  it("drops its sessions and what it read of the account on disconnect and on forgetting the owner", async () => {
    const { fake, port, relay, outlook, ctl } = relaySetup();
    await relay();
    const accountReads = () =>
      fake.requests.filter(
        (request) =>
          request.method === "GET" &&
          request.path.endsWith(`/connected_accounts/${outlook.id}`)
      ).length;
    expect(accountReads()).toBe(1);
    await relay();
    // Read once within the relay's own check window.
    expect(accountReads()).toBe(1);
    const sessionId = [...fake.sessions.keys()][0];
    await port.disconnect(
      { owner: ownerA, accountId: outlook.id, app: "outlook" },
      ctl
    );
    expect(
      fake.requests.some(
        (request) =>
          request.method === "DELETE" &&
          request.path.endsWith(`/tool_router/session/${sessionId ?? ""}`)
      )
    ).toBe(true);
    // Gone at the service, so the next relayed request reads the account again and is refused.
    await expect(relay()).rejects.toSatisfy(isCode(appErrorCodes.reconnect));
    expect(accountReads()).toBe(3);

    const second = relaySetup();
    await second.relay();
    await second.port.forgetOwner({ owner: ownerA }, second.ctl);
    expect(second.fake.sessions.size).toBe(0);
  });

  it("never runs a read or a change whose arguments or result carry a file's bytes", async () => {
    const { fake, port, account, ctl } = setup();
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: account.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: { attachment: { content_bytes: "JVBERi0x" } },
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.fileWithheld));
    expect(fake.requests).toHaveLength(0);
    fake.answer = () => ({
      data: { value: [{ name: "menu.pdf", contentBytes: "JVBERi0x" }] },
    });
    await expect(
      port.run(
        {
          owner: ownerA,
          accountId: account.id,
          app: "airtable",
          action: listBases.action,
          version: listBases.version,
          kind: "read",
          arguments: {},
          policy: founders,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.fileRefused));
  });

  it("holds a relay session's readback to proxy on with no tools or tags, and every other kind's to proxy off", () => {
    const relaySpec = {
      owner: ownerA,
      app: "outlook",
      accountId: "ca_1",
      readOnly: false,
      injectionCheck: false,
      relay: true,
    } as const;
    const readSpec = {
      owner: ownerA,
      app: "airtable",
      accountId: "ca_1",
      readOnly: true,
      injectionCheck: false,
    } as const;
    expect(sessionBody(relaySpec)).toMatchObject({
      proxy_execute: { enable: true },
    });
    expect(readback(relaySpec)).toBeUndefined();
    expect(
      readback(relaySpec, (config) => ({
        ...config,
        proxy_execute: { enable: false },
      }))
    ).toBe("proxy_execute");
    expect(
      readback(relaySpec, (config) => ({
        ...config,
        tools: { outlook: { enabled: ["OUTLOOK_LIST_MESSAGES"] } },
      }))
    ).toBe("tools");
    expect(
      readback(relaySpec, (config) => ({
        ...config,
        tags: { enabled: ["readOnlyHint"] },
      }))
    ).toBe("tags");
    expect(readback(readSpec)).toBeUndefined();
    expect(
      readback(readSpec, (config) => ({
        ...config,
        proxy_execute: { enable: true },
      }))
    ).toBe("proxy_execute");
    expect(
      readback(
        { ...readSpec, readOnly: false, tools: ["AIRTABLE_CREATE_RECORDS"] },
        (config) => ({ ...config, proxy_execute: { enable: true } })
      )
    ).toBe("proxy_execute");
    expect(sessionKey(relaySpec)).not.toBe(
      sessionKey({ ...relaySpec, relay: undefined })
    );
  });
});
