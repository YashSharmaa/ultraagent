import { describe, expect, it, vi } from "vitest";
import { ControlPlaneSource } from "@compose/control-plane-source";
import type { OverrideEntry } from "@core/control-plane/overrides";
import { testNow, testPlane } from "@tests/helpers/control-plane";

const file = testPlane();

function clock() {
  let now = testNow;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function source(
  options: {
    readonly db?: () => Promise<readonly OverrideEntry[]>;
    readonly env?: () => string | undefined;
    readonly now?: () => number;
    readonly refreshMs?: number;
  } = {}
) {
  return new ControlPlaneSource({
    file,
    declarations: [],
    readEnvOverrides: options.env ?? (() => undefined),
    readDbOverrides: options.db,
    now: options.now ?? (() => testNow),
    refreshMs: options.refreshMs ?? 5000,
  });
}

describe("ControlPlaneSource", () => {
  it("waits for the database on the first read", async () => {
    const instance = source({
      db: () => Promise.resolve([{ path: "markets.us.status", value: "off" }]),
    });
    expect((await instance.effective()).plane.markets.us?.status).toBe("off");
  });

  it("does not read the database again inside the window", async () => {
    const db = vi.fn<() => Promise<readonly OverrideEntry[]>>(() =>
      Promise.resolve([])
    );
    const time = clock();
    const instance = source({ db, now: time.now });
    await instance.effective();
    await instance.effective();
    time.advance(4999);
    await instance.effective();
    expect(db).toHaveBeenCalledTimes(1);
  });

  it("answers from cache while refreshing, so a slow database cannot slow a turn", async () => {
    const time = clock();
    const second = Promise.withResolvers<readonly OverrideEntry[]>();
    let calls = 0;
    const instance = source({
      now: time.now,
      db: () => {
        calls += 1;
        return calls === 1 ? Promise.resolve([]) : second.promise;
      },
    });
    await instance.effective();
    time.advance(6000);
    // Answers immediately although the second read has not returned.
    expect((await instance.effective()).plane.markets.us?.status).toBe("live");
    expect(calls).toBe(2);
    second.resolve([{ path: "markets.us.status", value: "off" }]);
    await instance.refresh();
    expect((await instance.effective()).plane.markets.us?.status).toBe("off");
  });

  // A kill set while nobody was writing in has to hold for whoever writes in next.
  it("does not answer the first person after a quiet spell from an old plane", async () => {
    const time = clock();
    let rows: readonly OverrideEntry[] = [];
    const instance = source({ now: time.now, db: () => Promise.resolve(rows) });
    await instance.effective();
    rows = [{ path: "markets.us.status", value: "off" }];
    time.advance(60 * 60 * 1000);
    expect((await instance.effective()).plane.markets.us?.status).toBe("off");
  });

  it("waits only a moment for that, if the database is slow", async () => {
    const time = clock();
    const second = Promise.withResolvers<readonly OverrideEntry[]>();
    let calls = 0;
    const instance = source({
      now: time.now,
      db: () => {
        calls += 1;
        return calls === 1 ? Promise.resolve([]) : second.promise;
      },
    });
    await instance.effective();
    time.advance(60 * 60 * 1000);
    const before = performance.now();
    expect((await instance.effective()).plane.markets.us?.status).toBe("live");
    expect(performance.now() - before).toBeLessThan(2000);
    second.resolve([{ path: "markets.us.status", value: "off" }]);
    await instance.refresh();
    expect((await instance.effective()).plane.markets.us?.status).toBe("off");
  });

  it("shares one read between concurrent callers", async () => {
    const db = vi.fn<() => Promise<readonly OverrideEntry[]>>(() =>
      Promise.resolve([])
    );
    const instance = source({ db });
    await Promise.all([
      instance.effective(),
      instance.effective(),
      instance.refresh(),
    ]);
    expect(db).toHaveBeenCalledTimes(1);
  });

  it("keeps its cache on the instance, not the module", async () => {
    const first = source({
      db: () => Promise.resolve([{ path: "markets.us.status", value: "off" }]),
    });
    const second = source({ db: () => Promise.resolve([]) });
    await Promise.all([first.effective(), second.effective()]);
    expect((await first.effective()).plane.markets.us?.status).toBe("off");
    expect((await second.effective()).plane.markets.us?.status).toBe("live");
  });

  // STC10: validating the plane is synchronous, so an unchanged refresh must not do it again.
  it("builds nothing again when a refresh reads the same layers", async () => {
    let rows: readonly OverrideEntry[] = [
      { path: "markets.us.status", value: "off" },
    ];
    const instance = source({ db: () => Promise.resolve(rows) });
    const first = await instance.refresh();
    const same = await instance.refresh();
    expect(same.plane).toBe(first.plane);
    rows = [];
    const changed = await instance.refresh();
    expect(changed.plane).not.toBe(first.plane);
    expect(changed.plane.markets.us?.status).not.toBe("off");
  });

  it("applies the env layer with no database at all", async () => {
    const instance = source({ env: () => '{"markets.us.status":"off"}' });
    expect((await instance.effective()).plane.markets.us?.status).toBe("off");
  });

  // Exploit: an unreadable row must not switch a stored kill back on.
  it("keeps the last good plane when a later database layer is invalid", async () => {
    const time = clock();
    let rows: readonly OverrideEntry[] = [
      { path: "markets.us.status", value: "off" },
    ];
    const instance = source({ db: () => Promise.resolve(rows), now: time.now });
    await instance.effective();

    rows = [
      { path: "markets.us.status", value: "off" },
      { path: "markets.us.status.nonsense", value: true },
    ];
    await instance.refresh();
    const effective = await instance.effective();
    expect(effective.plane.markets.us?.status).toBe("off");
    expect(effective.rejected.map((layer) => layer.source)).toEqual(["db"]);
  });

  it("keeps the last good plane through a database outage, and reports it", async () => {
    let healthy = true;
    const instance = source({
      db: () =>
        healthy
          ? Promise.resolve([{ path: "markets.us.status", value: "off" }])
          : Promise.reject(new Error("connection refused")),
    });
    await instance.effective();
    healthy = false;
    await instance.refresh();
    expect((await instance.effective()).plane.markets.us?.status).toBe("off");
    expect(instance.sourceIssues).toEqual([
      "Could not read database overrides.",
    ]);
  });

  it("serves nothing on a cold start with no database, until a read works", async () => {
    let healthy = false;
    const instance = source({
      db: () =>
        healthy
          ? Promise.resolve([])
          : Promise.reject(new Error("connection refused")),
    });
    await expect(instance.effective()).rejects.toThrow(
      "control plane is unavailable"
    );
    expect(instance.latest).toBeUndefined();
    healthy = true;
    expect((await instance.effective()).plane.markets.us?.status).toBe("live");
  });

  it("serves nothing on a cold start with an env layer it cannot read", async () => {
    const instance = source({ env: () => "{broken" });
    await expect(instance.effective()).rejects.toThrow(
      "control plane is unavailable"
    );
  });

  it("lets the operator's tool see what it can, and say so", async () => {
    const instance = new ControlPlaneSource({
      file,
      declarations: [],
      now: () => 0,
      readEnvOverrides: () => "{broken",
      readDbOverrides: () => Promise.reject(new Error("connection refused")),
      whenUnreadable: "show-what-is-readable",
    });
    const effective = await instance.effective();
    expect(effective.plane).toBe(file);
    expect(effective.rejected[0]?.unreadable).toBe(true);
    expect(instance.sourceIssues).toHaveLength(2);
  });
});
