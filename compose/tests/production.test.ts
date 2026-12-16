import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/control-plane", () => ({
  listControlPlaneOverrides: () => Promise.resolve([]),
  insertControlPlaneDecisions: () => Promise.resolve(),
}));
const compliance = vi.hoisted(() => {
  const none: readonly {
    readonly obligation: string;
    readonly by: string;
    readonly evidence: string;
    readonly expiresOn: string;
  }[] = [];
  return { signoffs: none };
});
vi.mock("@db/services/compliance", () => ({
  listSignoffs: () => Promise.resolve(compliance.signoffs),
}));

// Each case loads the composition root afresh (`boot`), whose first load takes 2.6 s alone and
// went past the 5 s default in two of four full parallel runs, so every case has the time that
// loading needs (decision B2Y2).
vi.setConfig({ testTimeout: 30_000 });

/** The module reads whether it is production once, as it loads. */
async function boot() {
  vi.resetModules();
  const { bootControlPlane } = await import("@compose/production");
  return bootControlPlane();
}

const silent = () => undefined;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(silent);
  vi.spyOn(console, "warn").mockImplementation(silent);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("CONTROL_PLANE_OVERRIDES", "");
  vi.stubEnv("OPENAI_API_KEY", "present");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("what a production server refuses to start without", () => {
  it("the key that keeps subject hashes from being a phone book", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30");
    await expect(boot()).rejects.toThrow("SUBJECT_HASH_KEY");
  });

  it("the setting that lets another replica pick up a dead one's turn", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "a-key");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "");
    await expect(boot()).rejects.toThrow(
      "WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS"
    );
  });

  it("the switch that keeps the framework's CLI from reporting on this host", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "a-real-key");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30");
    vi.stubEnv("EVE_TELEMETRY_DISABLED", "");
    await expect(boot()).rejects.toThrow("EVE_TELEMETRY_DISABLED");
  });

  it("the keys that let the ledger write a row", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "a-real-key");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30");
    vi.stubEnv("EVE_TELEMETRY_DISABLED", "1");
    vi.stubEnv("AUDIT_MASTER_KEY", "");
    vi.stubEnv("AUDIT_SIGNING_KEY", "");
    vi.stubEnv("AUDIT_VERIFY_KEY", "");
    await expect(boot()).rejects.toThrow("AUDIT_MASTER_KEY");
  });

  it("a ledger key of the wrong size, without saying what it was", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "a-real-key");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30");
    vi.stubEnv("EVE_TELEMETRY_DISABLED", "1");
    vi.stubEnv("AUDIT_MASTER_KEY", "dG9vLXNob3J0");
    vi.stubEnv("AUDIT_SIGNING_KEY", Buffer.alloc(32, 3).toString("base64"));
    const refused = await boot().then(
      () => "started",
      (cause: unknown) => String(cause)
    );
    expect(refused).toContain("AUDIT_MASTER_KEY must be base64 for 32 bytes");
    expect(refused).not.toContain("dG9vLXNob3J0");
  });

  it("anything to do with Vercel, which it does not run on", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("SUBJECT_HASH_KEY", "a-key");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30");
    vi.stubEnv("EVE_TELEMETRY_DISABLED", "1");
    vi.stubEnv("MESSAGING_SWEEP_SECRET", "a-secret");
    await expect(boot()).rejects.toThrow("docs/deployment.md");
  });

  it("what the links it sends start with, and what seals a vault", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "a-key");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30");
    vi.stubEnv("EVE_TELEMETRY_DISABLED", "1");
    vi.stubEnv("MESSAGING_SWEEP_SECRET", "a-secret");
    vi.stubEnv("BETTER_AUTH_URL", "http://agent.example");
    vi.stubEnv("SECRET_ENCRYPTION_KEY", "");
    const refused = await boot().then(
      () => "started",
      (cause: unknown) => String(cause)
    );
    expect(refused).toContain("BETTER_AUTH_URL has to be https");
    expect(refused).toContain("SECRET_ENCRYPTION_KEY");
  });

  it("what its replicas show each other", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "a-key");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30");
    vi.stubEnv("EVE_TELEMETRY_DISABLED", "1");
    vi.stubEnv("MESSAGING_SWEEP_SECRET", "");
    await expect(boot()).rejects.toThrow("MESSAGING_SWEEP_SECRET");
  });

  it("asks nothing of a development server", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SUBJECT_HASH_KEY", "");
    vi.stubEnv("WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "");
    await expect(boot()).resolves.toBeDefined();
  });
});

/** Stands in for the process: a real exit would end the test run. */
function exits() {
  return vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${String(code)}`);
  });
}

async function check(answers: (() => Promise<Response>)[]) {
  vi.resetModules();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => answers.shift()?.() ?? Promise.reject(new Error("no more")))
  );
  const { checkFlowRouteShut } = await import("@compose/production");
  await checkFlowRouteShut();
}

const answering = (status: number) => () =>
  Promise.resolve(new Response(null, { status }));

async function aCopy() {
  vi.resetModules();
  const loaded = await import("@compose/production");
  const flush = vi
    .spyOn(loaded.productionComposition, "flushObservability")
    .mockResolvedValue();
  return { loaded, flush };
}

describe("the plane a production server runs on", () => {
  afterEach(() => {
    compliance.signoffs = [];
  });

  // Without this a sign-off is on record and no market ever moves, so nothing looks wrong.
  it("holds the sign-offs on record", async () => {
    compliance.signoffs = [
      {
        obligation: "in-cert-in/point-of-contact",
        by: "Outside counsel",
        evidence: "https://example.com/memo",
        expiresOn: "2027-06-01",
      },
    ];
    vi.resetModules();
    const { productionComposition } = await import("@compose/production");
    const { signoffs } = await productionComposition.source.effective();
    expect(signoffs).toEqual(compliance.signoffs);
    expect((await productionComposition.world()).signoffs).toEqual(
      compliance.signoffs
    );
  });
});

describe("a process that loaded this module twice", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    globalThis.flushEveryComposition = undefined;
  });

  afterEach(() => {
    globalThis.flushEveryComposition = undefined;
  });

  it("writes out what either holds, from whichever heard the stop", async () => {
    const first = await aCopy();
    const second = await aCopy();
    expect(first.loaded).not.toBe(second.loaded);
    await second.loaded.flushObservabilityEverywhere();
    expect(first.flush).toHaveBeenCalledOnce();
    expect(second.flush).toHaveBeenCalledOnce();
  });

  it("one that cannot write does not cost the other its records", async () => {
    const first = await aCopy();
    const second = await aCopy();
    second.flush.mockRejectedValue(new Error("The database is down."));
    await expect(
      second.loaded.flushObservabilityEverywhere()
    ).resolves.toBeUndefined();
    expect(first.flush).toHaveBeenCalledOnce();
  });
});

describe("a server asking whether its own queue route is shut", () => {
  beforeEach(() => {
    vi.stubEnv("PORT", "4999");
    vi.stubEnv("NODE_ENV", "production");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stops a production server whose route answers", async () => {
    exits();
    await expect(check([answering(200)])).rejects.toThrow("exit 1");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("deployment.flow_route_open")
    );
  });

  it("leaves a server alone whose route is shut", async () => {
    const exit = exits();
    await check([answering(404)]);
    expect(exit).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("keeps asking until the server is listening", async () => {
    const exit = exits();
    await check([
      () => Promise.reject(new TypeError("fetch failed")),
      answering(404),
    ]);
    expect(exit).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("names the problem and carries on, outside production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const exit = exits();
    await check([answering(200)]);
    expect(exit).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("deployment.flow_route_open")
    );
  });

  it("asks where a built server listens when nobody said", async () => {
    vi.stubEnv("PORT", undefined);
    await check([answering(404)]);
    expect(fetch).toHaveBeenCalledWith(
      new URL("http://127.0.0.1:3000/.well-known/workflow/v1/flow"),
      expect.anything()
    );
  });
});
