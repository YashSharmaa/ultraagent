/**
 * A recipe command's output is read to the end and let go (`recipe-machine.ts`): nothing of it is
 * kept, so a command that prints millions of small frames costs no memory that grows with them
 * (cold check of batch 47, F2: a drain that kept one placeholder a frame grew by about 25 MB a
 * million frames). A stand-in in the compute port's own interface, with nothing but the calls a
 * run makes.
 */
import { describe, expect, it } from "vitest";
import { openRecipeMachine } from "@agent/lib/compute/recipe-machine";
import { defaultMachineLimits } from "@core/ports/compute";
import type { ComputePort, MachineSpec } from "@core/ports/compute";

const frames = 4_000_000;
const sampleEvery = 250_000;

function unsupported() {
  return Promise.reject(new Error("Not used by this run."));
}

/** One-byte frames, with the heap's growth over its start noted as they go. */
async function* manySmallFrames(peak: { grewBy: number }) {
  const frame = new Uint8Array(1);
  const startedAt = process.memoryUsage().heapUsed;
  for (let sent = 0; sent < frames; sent += 1) {
    if (sent % sampleEvery === 0) {
      peak.grewBy = Math.max(
        peak.grewBy,
        process.memoryUsage().heapUsed - startedAt
      );
    }
    yield frame;
  }
}

async function* nothing() {
  // A stream that ends at once.
}

function standInCompute(peak: { grewBy: number }): ComputePort {
  return {
    capabilities: unsupported,
    ensure(spec: MachineSpec) {
      return Promise.resolve({
        id: spec.name,
        name: spec.name,
        state: "running",
        createdAt: Date.now(),
        deadlineAt: Date.now() + spec.limits.wallMs,
        fresh: true,
        boundary: "gvisor",
        egress: "deny-all",
        limits: spec.limits,
        queuedMs: 0,
      });
    },
    find: unsupported,
    exec() {
      return Promise.resolve({
        id: "exec-1",
        stdout: manySmallFrames(peak),
        stderr: nothing(),
        wait: () =>
          Promise.resolve({
            exitCode: 0,
            outcome: "ok" as const,
            durationMs: 5,
            stdoutBytes: frames,
            stderrBytes: 0,
            droppedBytes: 0,
          }),
        kill: () => Promise.resolve(),
      });
    },
    read: unsupported,
    write: unsupported,
    remove: unsupported,
    suspend: unsupported,
    destroy: () => Promise.resolve(),
    templateExists: unsupported,
    saveProject: unsupported,
    submit: unsupported,
    job: unsupported,
    cancel: unsupported,
    list: unsupported,
    health: unsupported,
  };
}

describe("a recipe command's output", () => {
  it("is read to the end with memory flat however many frames arrive", async () => {
    const peak = { grewBy: 0 };
    const opened = await openRecipeMachine({
      compute: standInCompute(peak),
      template: `sha256:${"a".repeat(64)}`,
      limits: defaultMachineLimits,
      runKey: "run-drain",
      ctl: { market: "in", signal: new AbortController().signal },
    });
    if (opened.outcome !== "open") throw new Error("No machine opened.");
    const ended = await opened.machine.run({ command: "print-a-lot" });
    await opened.close();
    expect(ended).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    // Kept a placeholder a frame, 4 million frames grew the heap by 68 to 93 MB; read and let go,
    // by 5 to 11 MB, what the young generation holds before it is swept.
    expect(peak.grewBy).toBeLessThan(40 * 1024 * 1024);
  }, 60_000);
});
