/**
 * S18 of the workspace's scale tests (decision PO5): slow or
 * failing storage never starts a machine empty that would then write back over the good copy. A
 * Spaces-like bucket (`fake-s3.ts`) holds a project's sealed copy, made by the runner's real vault
 * through the real S3 adapter; the bucket then holds the restore for 30 seconds and answers 503
 * `SlowDown`. The runner's real service refuses the claim, leaves no machine on the engine, and
 * the bucket keeps exactly the copy it had, so the project's generation is unchanged. Once the
 * store answers again, the same claim puts the copy back whole. The engine runs nothing; made-up
 * files only.
 */
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { s3CompatibleDefinition } from "@adapters/blob/s3-compatible/definition";
import {
  fakeS3Bucket,
  fakeS3Credentials,
  fakeS3Region,
  startFakeS3,
} from "@adapters/blob/s3-compatible/tests/fake-s3";
import type { FakeS3 } from "@adapters/blob/s3-compatible/tests/fake-s3";
import { serveComputeRunner } from "@adapters/compute/compute-pod/service";
import type { ComputeService } from "@adapters/compute/compute-pod/service";
import { createRunnerPort } from "@adapters/compute/compute-runner/port";
import { boundaryProbeScript } from "@adapters/compute/compute-runner/scripts";
import { newAgeKeyPair } from "@compose/age";
import { computePodClient, engineUpgradeFor } from "@compose/compute-service";
import { blobSealedObjects, createProjectVault } from "@compose/project-vault";
import type { SealingVault } from "@compose/project-vault";
import { defaultMachineLimits, machineSpecSchema } from "@core/ports/compute";
import type { ComputePort } from "@core/ports/compute";
import { startFakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import type { FakeDockerEngine } from "@tests/helpers/fake-docker-engine";

const template = `registry.example/sandbox@sha256:${"5".repeat(64)}`;
const secret = "slow-storage-secret-0123456789abcdef0123";
const project = "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a";
const made: string[] = [];

let bucket: FakeS3;
let vault: SealingVault;
let engine: FakeDockerEngine;
let service: ComputeService;
let client: ComputePort;
const keys = newAgeKeyPair();

function folder() {
  const path = mkdtempSync(join(tmpdir(), "oi-slow-storage-"));
  made.push(path);
  return path;
}

async function* once(bytes: Uint8Array) {
  yield bytes;
}

/** The system's own tar of a folder, as a runner's copy of a workspace would be. */
function tarOf(root: string) {
  const run = spawnSync("/usr/bin/tar", ["-C", root, "-cf", "-", "."], {
    maxBuffer: 16 * 1024 * 1024,
    env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", COPYFILE_DISABLE: "1" },
  });
  expect(run.status).toBe(0);
  return run.stdout;
}

const sha256Of = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const ctl = () => ({ market: "in", signal: AbortSignal.timeout(120_000) });

/** A claim on a new machine that starts from generation 1's sealed copy. */
function claimOf(snapshot: string, sha256: string) {
  return machineSpecSchema.parse({
    name: randomBytes(16).toString("hex"),
    template,
    egress: "deny-all",
    limits: defaultMachineLimits,
    env: {},
    project: {
      id: project,
      generation: 1,
      snapshot,
      snapshotSha256: sha256,
      sealTo: keys.recipient,
      openWith: keys.identity,
    },
  });
}

beforeAll(async () => {
  bucket = await startFakeS3();
  const store = s3CompatibleDefinition.create({
    env: {
      BLOB_S3_ENDPOINT: bucket.origin,
      BLOB_S3_BUCKET: fakeS3Bucket,
      BLOB_S3_REGION: fakeS3Region,
      BLOB_S3_ACCESS_KEY_ID: fakeS3Credentials.accessKeyId,
      BLOB_S3_SECRET_ACCESS_KEY: fakeS3Credentials.secretAccessKey,
    },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });
  vault = createProjectVault({
    objects: blobSealedObjects(
      store,
      (signal) => ({ market: "none", signal }),
      64 * 1024 * 1024
    ),
    spoolDir: folder(),
    now: Date.now,
  });
  engine = await startFakeDockerEngine();
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call) =>
    call.command === boundaryProbeScript()
      ? {
          exitCode: 0,
          stdout: "kernel=4.19.0-gvisor\nuid=1000\nnet=lo \nbash=yes\n",
        }
      : undefined
  );
  const host = engine.origin.replace("http://", "tcp://");
  service = await serveComputeRunner({
    runner: createRunnerPort(
      { env: { COMPUTE_ENGINE_HOST: host }, fetch, now: Date.now },
      { upgrade: engineUpgradeFor(host) }
    ),
    secret,
    vault,
    node: "dev-vm",
    capacity: { memoryMb: 16_384, machines: 8 },
    superviseEveryMs: 3_600_000,
  });
  client = computePodClient(service.url, secret);
});

afterAll(async () => {
  await service.close();
  await engine.stop();
  await bucket.close();
  for (const path of made.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe("S18 slow or failing storage (PO5)", () => {
  it("refuses a claim whose copy is held 30 s and then answered 503 SlowDown, leaves no machine, keeps the copy and its generation, and puts it back whole once the store answers", async () => {
    // Generation 1 of their project, sealed by the runner's real vault into the bucket.
    const root = folder();
    mkdirSync(join(root, "out"));
    writeFileSync(
      join(root, "out/total.csv"),
      "month,total\n2026-10,4512.25\n"
    );
    const sealed = await vault.seal({
      project,
      generation: 1,
      sealTo: keys.recipient,
      tar: once(tarOf(root)),
      signal: AbortSignal.timeout(30_000),
    });
    const kept = bucket.objects.get(sealed.snapshot)?.bytes;
    if (!kept) throw new Error("The copy did not reach the bucket.");
    const keys0 = [...bucket.objects.keys()];

    // A bad day on the store: the restore's request held 30 s (past the adapter's 20 s), then
    // its tries answered 503 SlowDown.
    bucket.delayNext(1, 30_000);
    bucket.failNext(4, 503, "SlowDown");
    const creates = engine.createBodies().length;
    const started = Date.now();
    const claim = claimOf(sealed.snapshot, sealed.sha256);
    await expect(client.ensure(claim, ctl())).rejects.toThrow(
      /store|unavailable|blob|project/iu
    );
    const tookMs = Date.now() - started;
    // It waited on the store, past its first hold, and did not pretend.
    expect(tookMs).toBeGreaterThanOrEqual(19_000);
    // A machine was made for the claim and ended at once: none is left, empty or not.
    expect(engine.createBodies().length - creates).toBeLessThanOrEqual(1);
    expect(engine.byName(`compute-${claim.name}`)).toBeUndefined();
    // Nothing was written back: the bucket holds the one copy it had, byte for byte.
    expect([...bucket.objects.keys()]).toEqual(keys0);
    expect(sha256Of(bucket.objects.get(sealed.snapshot)?.bytes ?? kept)).toBe(
      sha256Of(kept)
    );
    expect(
      bucket.requests.filter(({ method }) => method === "PUT")
    ).toHaveLength(1);

    // The store answers again: the same copy comes back whole, on a machine of its own.
    const again = claimOf(sealed.snapshot, sealed.sha256);
    const machine = await client.ensure(again, ctl());
    expect(machine.project).toMatchObject({ generation: 1, restored: true });
    await client.destroy(machine.id, ctl());
  }, 90_000);
});
