/** The run's sampler on a made-up process table: groups, Chromium wherever it is, and CPU from time used. */
import { describe, expect, it } from "vitest";
import type { ProcessRow } from "../../../compose/browser-service.ts";
import { createSampler } from "../sampler";

const megabyte = 1024 * 1024;

function row(
  pid: number,
  ppid: number,
  args: string,
  megabytes: number,
  cpuMs: number
): ProcessRow {
  return { pid, ppid, args, memoryBytes: megabytes * megabyte, cpuMs };
}

describe("the stress run's sampler", () => {
  it("sums each thing it started, Chromium apart, and CPU as a share of one CPU since the last look", async () => {
    let at = 0;
    let busy = 0;
    const sample = createSampler({
      readProcesses: () =>
        Promise.resolve([
          row(10, 1, "node .output/server/index.mjs", 300, busy),
          row(20, 1, "node tsx scripts/browser-service.ts", 40, 0),
          row(21, 20, "node scripts/browser-service.ts", 120, 0),
          row(22, 21, "chromium --user-data-dir=/tmp/browser-a", 150, busy / 2),
          row(23, 22, "chromium --type=renderer", 200, busy / 2),
          row(30, 1, "postgres -D data", 60, 0),
          row(31, 30, "postgres: checkpointer", 20, 0),
          row(99, 1, "something else entirely", 900, 0),
        ]),
      now: () => at,
      roots: () => ({ server: 10, "browser-service": 20, postgres: 30 }),
    });
    await sample();
    at = 5000;
    busy = 2500;
    const samples = await sample();
    const of = (group: string) => samples.find((one) => one.group === group);
    expect(of("server")).toMatchObject({
      processes: 1,
      memoryBytes: 300 * megabyte,
      cpuPercent: 50,
    });
    expect(of("browser-service")).toMatchObject({
      processes: 2,
      memoryBytes: 160 * megabyte,
    });
    expect(of("chromium")).toMatchObject({
      processes: 2,
      memoryBytes: 350 * megabyte,
      cpuPercent: 50,
    });
    expect(of("postgres")).toMatchObject({
      processes: 2,
      memoryBytes: 80 * megabyte,
    });
    expect(JSON.stringify(samples)).not.toContain("browser-a");
  });
});
