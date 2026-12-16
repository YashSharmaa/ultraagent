import { describe, expect, it } from "vitest";
import { DecisionRecorder } from "@compose/decision-recorder";
import type { DecisionRow } from "@core/control-plane/types";

function row(reason: string): DecisionRow {
  return {
    market: "us",
    port: "llm",
    adapter: "a",
    rule: null,
    policyVersion: "cp-1",
    outcome: "deny",
    reason,
    at: new Date(0),
  };
}

describe("DecisionRecorder", () => {
  it("writes rows without the caller waiting", async () => {
    const written: string[] = [];
    const recorder = new DecisionRecorder(
      (rows) => {
        written.push(...rows.map((item) => item.reason));
        return Promise.resolve();
      },
      () => undefined
    );
    recorder.record([row("a")]);
    recorder.record([row("b")]);
    await recorder.flush();
    expect(written).toEqual(["a", "b"]);
  });

  it("keeps rows through a failed write and sends them next time", async () => {
    const written: string[] = [];
    const errors: unknown[] = [];
    let healthy = false;
    const recorder = new DecisionRecorder(
      (rows) => {
        if (!healthy) return Promise.reject(new Error("down"));
        written.push(...rows.map((item) => item.reason));
        return Promise.resolve();
      },
      (cause) => {
        errors.push(cause);
      }
    );
    recorder.record([row("a")]);
    await recorder.flush();
    expect(errors.length).toBeGreaterThan(0);
    expect(written).toEqual([]);

    healthy = true;
    recorder.record([row("b")]);
    await recorder.flush();
    expect(written).toEqual(["a", "b"]);
  });

  it("drops the oldest rows past a bound, so an outage cannot grow memory", async () => {
    const written: DecisionRow[] = [];
    let healthy = false;
    const recorder = new DecisionRecorder(
      (rows) => {
        if (!healthy) return Promise.reject(new Error("down"));
        written.push(...rows);
        return Promise.resolve();
      },
      () => undefined
    );
    recorder.record(
      Array.from({ length: 1500 }, (_, index) => row(`r${String(index)}`))
    );
    await recorder.flush();
    healthy = true;
    await recorder.flush();
    expect(written).toHaveLength(1000);
    expect(written[0]?.reason).toBe("r500");
    expect(written.at(-1)?.reason).toBe("r1499");
  });

  it("ignores an empty batch", async () => {
    let calls = 0;
    const recorder = new DecisionRecorder(
      () => {
        calls += 1;
        return Promise.resolve();
      },
      () => undefined
    );
    recorder.record([]);
    await recorder.flush();
    expect(calls).toBe(0);
  });
});
