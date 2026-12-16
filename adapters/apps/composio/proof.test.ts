import { describe, expect, it, vi } from "vitest";
import { FakeComposio } from "@tests/helpers/fake-composio";
import { PortError } from "@core/ports/common";
import { answerBytesDefault } from "@core/ports/read-body";
import { appErrorCodes, strictAppCallPolicy } from "@core/ports/apps";
import type { AppCallPolicy } from "@core/ports/apps";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { composioAppsDefinition } from "./definition";
import {
  RetentionProof,
  canaryCall,
  judgeLog,
  noContentOutlines,
  outlineOf,
} from "./proof";
import { ComposioWire } from "./wire";

// The repository ships the snapshot empty: the port here reads a made-up one.
vi.mock("./catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("./catalogue/files", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
);

const key = ["cmp", "test", "x".repeat(16)].join("_");
const controlKey = ["cmp", "control", "x".repeat(16)].join("_");
const owner = `u_${"a".repeat(64)}`;
const start = Date.parse("2026-11-21T03:00:00.000Z");
const signal = new AbortController().signal;
const ctl = { market: "us", signal };

/** The shape a test records for a no-content log; the real one is recorded on a paid plan. */
const recorded = outlineOf({ success: true });

function proofWith(
  fake: FakeComposio,
  options: { control?: boolean; clock?: { now: number } } = {}
) {
  const clock = options.clock ?? { now: start };
  const proof = new RetentionProof({
    wire: new ComposioWire(key, fake.fetch, answerBytesDefault),
    control:
      options.control === false
        ? undefined
        : new ComposioWire(controlKey, fake.fetch, answerBytesDefault),
    now: () => clock.now,
    recordedNoContent: [recorded],
  });
  return { proof, clock };
}

const isCode = (code: string) => (error: Error) =>
  error instanceof PortError && error.code === code;

const objectSchema = z.record(z.string(), jsonValueSchema);
const textAt = (value: JsonValue | undefined, field: string) =>
  z.string().parse(objectSchema.parse(value)[field]);

const counted: number[] = [];
const account = (calls: number) => counted.push(calls);

describe("the zero-retention proof", () => {
  it("records no no-content shape yet, so the strict mode cannot pass on today's free plan", () => {
    expect(noContentOutlines).toEqual([]);
  });

  it("refuses every strict call with no control project, and runs nothing on a person's account", async () => {
    const fake = new FakeComposio({ main: key });
    fake.zdr = true;
    const port = composioAppsDefinition.create({
      env: { COMPOSIO_API_KEY: key },
      fetch: fake.fetch,
      now: () => start,
      routeFor: () => ({ model: "none" }),
    });
    const config = fake.addAuthConfig({ toolkit: { slug: "airtable" } });
    const mine = fake.addAccount({
      user_id: owner,
      app: "airtable",
      authConfig: config.id,
    });
    await expect(
      port.run(
        {
          owner,
          accountId: mine.id,
          app: "airtable",
          action: "AIRTABLE_LIST_BASES",
          version: "x",
          kind: "read",
          arguments: {},
          policy: strictAppCallPolicy,
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.retentionUnproven));
    // With no policy at all, the strict mode is the default.
    await expect(
      port.run(
        {
          owner,
          accountId: mine.id,
          app: "airtable",
          action: "AIRTABLE_LIST_BASES",
          version: "x",
          kind: "read",
          arguments: {},
        },
        ctl
      )
    ).rejects.toSatisfy(isCode(appErrorCodes.retentionUnproven));
    expect(fake.executions).toHaveLength(0);
    expect(await port.retentionProof({}, ctl)).toMatchObject({
      proven: false,
      reason: "no_control_project",
    });
  });

  it("passes only on the recorded no-content shape with the control showing content", async () => {
    const fake = new FakeComposio({ main: key, control: controlKey });
    fake.zdr = true;
    const { proof } = proofWith(fake);
    expect(await proof.status(strictAppCallPolicy, ctl, account)).toEqual({
      proven: true,
      at: start,
    });
    // The canary went to the public tool alone, under the made-up owner, in a session deleted after.
    expect(fake.executions.map((execution) => execution.tool)).toEqual([
      canaryCall.action,
      canaryCall.action,
    ]);
    expect(fake.sessions.size).toBe(0);
    const owners = fake.requests
      .filter(
        (request) =>
          request.path.endsWith("/tool_router/session") &&
          request.method === "POST"
      )
      .map((request) => objectSchema.parse(request.body).user_id);
    expect(new Set(owners)).toEqual(new Set([canaryCall.owner]));
  });

  it("is unproven when the control project shows no content, since the check could not tell them apart", async () => {
    const fake = new FakeComposio({ main: key, control: controlKey });
    fake.zdr = true;
    fake.controlKeeps = false;
    const { proof } = proofWith(fake);
    expect(await proof.status(strictAppCallPolicy, ctl, account)).toMatchObject(
      { proven: false }
    );
  });

  it("trips on a canary whose log kept content, and stays tripped", async () => {
    const fake = new FakeComposio({ main: key, control: controlKey });
    const { proof } = proofWith(fake);
    expect(await proof.status(strictAppCallPolicy, ctl, account)).toEqual({
      proven: false,
      reason: "tripped:canary_content",
    });
    fake.zdr = true;
    expect(await proof.status(strictAppCallPolicy, ctl, account)).toMatchObject(
      { proven: false, reason: "tripped:canary_content" }
    );
    expect(proof.tripped).toBe("canary_content");
  });

  it("is unproven when the log is missing, and runs the canary again once it is due", async () => {
    const fake = new FakeComposio({ main: key, control: controlKey });
    fake.zdr = true;
    fake.loseLogs = true;
    const { proof, clock } = proofWith(fake);
    expect(await proof.status(strictAppCallPolicy, ctl, account)).toEqual({
      proven: false,
      reason: "log_missing",
    });
    fake.loseLogs = false;
    clock.now += 1000;
    expect(await proof.status(strictAppCallPolicy, ctl, account)).toMatchObject(
      { proven: true }
    );
  });

  it("refuses a pass older than its window", async () => {
    const fake = new FakeComposio({ main: key, control: controlKey });
    fake.zdr = true;
    const { proof, clock } = proofWith(fake);
    const policy: AppCallPolicy = {
      ...strictAppCallPolicy,
      proof: {
        ...strictAppCallPolicy.proof,
        canaryEveryMs: 3_600_000,
        staleAfterMs: 600_000,
      },
    };
    expect((await proof.status(policy, ctl, account)).proven).toBe(true);
    clock.now += 600_000;
    expect(await proof.status(policy, ctl, account)).toEqual({
      proven: false,
      at: start,
      reason: "stale",
    });
  });

  it("trips when a real call's log kept content, and makes the canary due when its log cannot be read", async () => {
    const fake = new FakeComposio({ main: key, control: controlKey });
    fake.zdr = true;
    const { proof } = proofWith(fake);
    expect((await proof.status(strictAppCallPolicy, ctl, account)).proven).toBe(
      true
    );
    const wire = new ComposioWire(key, fake.fetch, answerBytesDefault);
    const sessionId = textAt(
      await wire.ok("POST", "/tool_router/session", {
        body: { user_id: owner, toolkits: { enable: ["hackernews"] } },
        signal,
      }),
      "session_id"
    );
    const run = async () =>
      textAt(
        await wire.ok("POST", `/tool_router/session/${sessionId}/execute`, {
          body: {
            tool_slug: canaryCall.action,
            arguments: { username: "someone-else" },
          },
          signal,
        }),
        "log_id"
      );
    const expectation = (logId: string) => ({
      logId,
      action: canaryCall.action,
      sessionId,
      status: "success" as const,
      telltales: ["someone-else"],
    });
    fake.loseLogs = true;
    const lost = await run();
    expect(await proof.afterCheck(expectation(lost), signal)).toBe("unproven");
    fake.loseLogs = false;
    expect(proof.tripped).toBeUndefined();
    expect((await proof.status(strictAppCallPolicy, ctl, account)).proven).toBe(
      true
    );
    fake.zdr = false;
    const kept = await run();
    expect(await proof.afterCheck(expectation(kept), signal)).toBe("content");
    expect(proof.tripped).toBe("after_check_content");
    expect(await proof.status(strictAppCallPolicy, ctl, account)).toMatchObject(
      { proven: false }
    );
  });

  it("reads the log every call up to the day's count, then one in the sample", () => {
    const fake = new FakeComposio({ main: key });
    const { proof } = proofWith(fake);
    const policy: AppCallPolicy = {
      ...strictAppCallPolicy,
      proof: {
        ...strictAppCallPolicy.proof,
        afterCheckEveryCallUpTo: 3,
        afterCheckSampleOneIn: 2,
      },
    };
    expect([1, 2, 3, 4, 5, 6].map(() => proof.afterCheckDue(policy))).toEqual([
      true,
      true,
      true,
      true,
      false,
      true,
    ]);
  });
});

describe("judging one log", () => {
  const logId = "log_1";
  const expected = {
    logId,
    action: canaryCall.action,
    sessionId: "trs_1",
    status: "success" as const,
    telltales: ["A made-up profile line."],
  };
  const log = (
    data: JsonValue | undefined,
    overrides: Readonly<Record<string, JsonValue>> = {}
  ): JsonValue => {
    const built: JsonObject = {
      id: logId,
      status: "success",
      metadata: { tool: { slug: canaryCall.action, version: "20261101_00" } },
      context: { session_id: "trs_1" },
    };
    if (data !== undefined) built.data = data;
    return Object.assign(built, overrides);
  };

  it("calls the free plan's log, as recorded on 2026-11-21, content", () => {
    const freePlan = log({
      success: true,
      request: { payload: { username: "pg" } },
      response: {
        status_code: null,
        body: {
          data: {
            about: "A made-up profile line.",
            karma: 4242,
            username: "pg",
          },
        },
      },
      logs: [],
    });
    expect(judgeLog(freePlan, expected, [recorded])).toBe("content");
  });

  it("never reads a missing, null or unrecorded content field as no content", () => {
    expect(judgeLog(log(undefined), expected, [recorded])).toBe("unproven");
    expect(judgeLog(log(null), expected, [recorded])).toBe("unproven");
    expect(judgeLog(log({}), expected, [recorded])).toBe("unproven");
    expect(judgeLog(log({ success: true }), expected)).toBe("unproven");
  });

  it("is unproven when the log is not the one the call made", () => {
    expect(
      judgeLog(log({ success: true }, { id: "log_2" }), expected, [recorded])
    ).toBe("unproven");
    expect(
      judgeLog(
        log({ success: true }, { context: { session_id: "trs_2" } }),
        expected,
        [recorded]
      )
    ).toBe("unproven");
    expect(
      judgeLog(
        log({ success: true }, { metadata: { tool: { slug: "OTHER" } } }),
        expected,
        [recorded]
      )
    ).toBe("unproven");
    expect(
      judgeLog(log({ success: true }, { status: "error" }), expected, [
        recorded,
      ])
    ).toBe("unproven");
    expect(judgeLog(log({ success: true }), expected, [recorded])).toBe(
      "no-content"
    );
  });

  it("calls a recorded shape content when what the call said appears anywhere in the log", () => {
    expect(
      judgeLog(
        log({ success: true }, { note: "A made-up profile line." }),
        expected,
        [recorded]
      )
    ).toBe("content");
  });
});
