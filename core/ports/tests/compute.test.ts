/**
 * The compute port's own rules, which every backend inherits: a template is an image pinned by
 * digest, a machine's environment is a closed list with no room for a secret, a call's variables
 * never look like one, caps have floors and ceilings, and thread counts follow the CPU quota.
 */
import { describe, expect, it } from "vitest";
import {
  ByteQueue,
  callEnvSchema,
  defaultMachineLimits,
  isMachineName,
  isPinnedTemplate,
  jobDirectoryOf,
  machineLimitsSchema,
  machineSpecSchema,
  threadVariablesFor,
} from "../compute";

const digest = `sha256:${"a".repeat(64)}`;
const name = "0123456789abcdef0123456789abcdef";

describe("a machine's template", () => {
  it.each([
    `registry.example/sandbox@${digest}`,
    `registry.example:5000/team/sandbox:v1@${digest}`,
    digest,
  ])("takes %s, pinned by digest", (template) => {
    expect(isPinnedTemplate(template)).toBe(true);
  });

  it.each([
    "registry.example/sandbox:latest",
    "python:3.13",
    `registry.example/sandbox@sha256:${"a".repeat(63)}`,
    `REGISTRY/sandbox@${digest}`,
    `registry.example/sandbox@${digest} --privileged`,
  ])("refuses %s, which is not one fixed set of bytes", (template) => {
    expect(isPinnedTemplate(template)).toBe(false);
  });
});

describe("a machine's spec", () => {
  const spec = {
    name,
    template: `registry.example/sandbox@${digest}`,
    limits: defaultMachineLimits,
  };

  it("is deny-all with an empty environment when it says nothing", () => {
    const parsed = machineSpecSchema.parse(spec);
    expect(parsed.egress).toBe("deny-all");
    expect(parsed.env).toEqual({});
  });

  it("takes only names on the closed list into a machine's environment (HX6)", () => {
    expect(
      machineSpecSchema.safeParse({
        ...spec,
        env: { AI_AGENT: "eve", TZ: "UTC" },
      }).success
    ).toBe(true);
    for (const env of [
      { OPENAI_API_KEY: "x" },
      { PATH: "/tmp" },
      { LD_PRELOAD: "x" },
    ]) {
      expect(machineSpecSchema.safeParse({ ...spec, env }).success).toBe(false);
    }
  });

  it("names a machine by a keyed hash, never a session id", () => {
    expect(isMachineName(name)).toBe(true);
    expect(isMachineName("session-1")).toBe(false);
    expect(
      machineSpecSchema.safeParse({ ...spec, name: "session-1" }).success
    ).toBe(false);
  });

  it("refuses caps past what any machine may have", () => {
    for (const limits of [
      { ...defaultMachineLimits, cpus: 64 },
      { ...defaultMachineLimits, pids: 100_000 },
      { ...defaultMachineLimits, wallMs: 1000 },
      { ...defaultMachineLimits, memoryMb: 16 },
    ]) {
      expect(machineLimitsSchema.safeParse(limits).success).toBe(false);
    }
  });
});

describe("a call's variables", () => {
  it("are plain names, and never a secret's", () => {
    expect(
      callEnvSchema.safeParse({ TERM: "dumb", MY_FLAG: "1" }).success
    ).toBe(true);
    for (const env of [
      { GITHUB_TOKEN: "x" },
      { AWS_SECRET_ACCESS_KEY: "x" },
      { DB_PASSWORD: "x" },
      { "lower-case": "x" },
    ]) {
      expect(callEnvSchema.safeParse(env).success).toBe(false);
    }
  });
});

describe("thread counts", () => {
  it("follow the CPU quota, so a library starts no thread it cannot run (SR4)", () => {
    expect(threadVariablesFor(1).OMP_NUM_THREADS).toBe("1");
    expect(threadVariablesFor(0.5).POLARS_MAX_THREADS).toBe("1");
    expect(threadVariablesFor(4).OPENBLAS_NUM_THREADS).toBe("4");
  });
});

describe("a detached job's folder", () => {
  it("is under the project, named by its id, and refuses an id that climbs out", () => {
    expect(jobDirectoryOf("run-abc123")).toBe("/workspace/.jobs/run-abc123");
    expect(() => jobDirectoryOf("../etc")).toThrow(/Invalid string/u);
  });
});

describe("a byte queue", () => {
  it("loses nothing when bytes come before anyone reads", async () => {
    const queue = new ByteQueue();
    for (let index = 0; index < 200; index += 1)
      queue.push(new Uint8Array([index % 256]));
    queue.end();
    let count = 0;
    for await (const chunk of queue) count += chunk.byteLength;
    expect(count).toBe(200);
  });

  it("throws to its reader when it ends with an error", async () => {
    const queue = new ByteQueue();
    queue.end(new Error("cut"));
    await expect(queue[Symbol.asyncIterator]().next()).rejects.toThrow("cut");
  });
});
