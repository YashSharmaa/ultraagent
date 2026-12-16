import { afterAll, afterEach, vi } from "vitest";
import type * as PlaneModule from "@config/control-plane";
import { withoutModelKeys } from "./helpers/model-keys";
import { failOnRefusedHosts, installNetworkGuard } from "./helpers/no-network";

const testEnvironment = {
  BETTER_AUTH_SECRET: "test-auth-secret-0123456789abcdefghijklmnop",
  BETTER_AUTH_URL: "https://example.com",
  BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test",
  // On this machine, where nothing answers: a test that forgets to stand in for the database
  // fails at once rather than opening a connection to a host on the internet (R3Y3).
  DATABASE_URL: "postgresql://user:password@127.0.0.1:1/database",
  KERNEL_API_KEY: "test-kernel-key",
  SECRET_ENCRYPTION_KEY: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
};

for (const [name, value] of Object.entries(testEnvironment)) {
  vi.stubEnv(name, value);
}

// No test reaches a model vendor through the keys a shell happens to hold: on the real composition
// they would make real, paid calls with made-up words. A test that needs a key stubs its own, and
// only the live tests (`tests/live`), switched on with LIVE=1 from the shell, keep the shell's.
// Every model adapter's variables are deleted, not stubbed, so `vi.unstubAllEnvs()` cannot put the
// shell's back (B3X10, B3Y1).
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What the shell switched on.
if (process.env.LIVE !== "1") {
  // oxlint-disable-next-line eslint/no-restricted-properties -- The test process's own environment.
  withoutModelKeys(process.env);
}

// No unit test reaches the network (R3Y3): anything beyond this machine is refused, and a test that
// tried fails with the host named, even where its code caught the refusal and went on. The live
// tests (`LIVE=1`) keep it.
// oxlint-disable-next-line eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- What the shell switched on.
if (process.env.LIVE !== "1") {
  installNetworkGuard();
  afterEach(failOnRefusedHosts);
  afterAll(failOnRefusedHosts);
}

// The shipped control plane records no attestation: every deployment attests its own vendor
// accounts. The tests stand where a deployment that did so stands, with a made-up operator's
// records laid under the file's own (`tests/helpers/made-up-attestations.ts`). A test of what the
// file itself ships reads it with `vi.importActual`.
vi.mock("@config/control-plane", async (importOriginal) => {
  const actual = await importOriginal<typeof PlaneModule>();
  const { madeUpAttestations } = await import("./helpers/made-up-attestations");
  return {
    ...actual,
    default: {
      ...actual.default,
      attestations: { ...madeUpAttestations, ...actual.default.attestations },
    },
  };
});
