/**
 * The simulation lane's own waits (e2e-sim, "telegram: a killed run is cleared by the next"): a
 * wait on a run ends as soon as the run does, saying what it printed, and a job is over only when
 * its last process is, not when the wrapper that a hangup ends at once is. Real processes, made up
 * here, at $0.
 */
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { groupAlive, jobEnded, until } from "../channels";

/** A process in a job of its own, as the lane starts dev:telegram, with what it prints kept. */
function started(script: string) {
  const child = spawn("/bin/sh", ["-c", script], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running = {
    child,
    output: "",
    exited: new Promise<number | null>((resolve) => {
      child.once("exit", (code) => {
        resolve(code);
      });
    }),
  };
  child.stdout.on("data", (chunk: Buffer) => {
    running.output += chunk.toString("utf8");
  });
  return running;
}

describe("a wait on a run (e2e-sim)", () => {
  it("ends when the run ends, with its exit code and its words, not at its timeout", async () => {
    const run = started("echo 'A run is live from here.'; exit 2");
    const began = Date.now();
    await expect(
      until(
        () => run.output.includes("reading updates for"),
        () => `it to be ready, after:\n${run.output}`,
        20_000,
        run
      )
    ).rejects.toThrow(/code 2[\s\S]*after:\nA run is live from here\./u);
    expect(Date.now() - began).toBeLessThan(5000);
  });

  it("still ends as soon as what it waits for is there", async () => {
    const run = started("echo 'reading updates for @bot'; sleep 5");
    await expect(
      until(
        () => run.output.includes("reading updates for"),
        "it to be ready",
        5000,
        run
      )
    ).resolves.toBeUndefined();
    process.kill(-(run.child.pid ?? 0), "SIGKILL");
    await run.exited;
  });
});

describe("a job ends with its last process (e2e-sim)", () => {
  it("waits past the wrapper for a process of the job still stopping", async () => {
    // The wrapper goes at once, as tsx does on a hangup; what it started stops a second later.
    const run = started("sleep 1.5 & exit 0");
    await run.exited;
    expect(groupAlive(run)).toBe(true);
    const began = Date.now();
    expect(await jobEnded(run)).toBe(true);
    expect(Date.now() - began).toBeGreaterThan(800);
    expect(groupAlive(run)).toBe(false);
  });
});
