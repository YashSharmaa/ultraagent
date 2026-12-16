/**
 * The doctor checks the guard host against the screen's queue (decision BOV15): with
 * `features.screenQueue` on anywhere, the guard at `LOCAL_GUARD_URL` must have at least
 * `contentScreenConfig.guardSlots` slots, or the queue caps nothing. As shipped (the queue off
 * everywhere) nothing is asked. A fake guard host; no database.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { contentScreenConfig } from "@config/settings";
import { runCtl } from "../commands";
import { guardHostSlots, localGuardUnnamed } from "../guard-slots";

const queueOn = JSON.stringify({ "markets.us.features.screenQueue": true });

/** A guard host that says it has `slots` slots, or answers nothing, and counts what it was asked. */
function guardHost(slots: number | undefined) {
  const asked: string[] = [];
  const fetcher: typeof fetch = (input) => {
    asked.push(new Request(input).url);
    return Promise.resolve(
      slots === undefined
        ? new Response("not here", { status: 404 })
        : Response.json({ total_slots: slots })
    );
  };
  return { asked, fetcher };
}

async function doctor(
  env: Readonly<Record<string, string>>,
  fetcher: typeof fetch
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(["doctor"], {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => env[name],
    production: false,
    actor: "test-operator",
    database: undefined,
    fetch: fetcher,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => Date.parse("2026-11-19T12:00:00Z"),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("the doctor and the guard's slots (BOV15)", () => {
  it("fails where the queue is on and the guard has fewer slots than it sends at once", async () => {
    const host = guardHost(contentScreenConfig.guardSlots - 2);
    const result = await doctor(
      {
        CONTROL_PLANE_OVERRIDES: queueOn,
        LOCAL_GUARD_URL: "http://guard.invalid:9",
      },
      host.fetcher
    );
    expect(result.err).toContain("content_screen.guard_slots:");
    expect(result.err).toContain(
      `--parallel ${String(contentScreenConfig.guardSlots)}`
    );
    expect(result.code).toBe(1);
    expect(host.asked).toEqual(["http://guard.invalid:9/props"]);
  });

  it("fails where the queue is on and the guard does not say how many slots it has", async () => {
    const host = guardHost(undefined);
    const result = await doctor(
      {
        CONTROL_PLANE_OVERRIDES: queueOn,
        LOCAL_GUARD_URL: "http://guard.invalid:9",
      },
      host.fetcher
    );
    expect(result.err).toContain("content_screen.guard_slots_unknown:");
    expect(result.code).toBe(1);
  });

  it("guard: a guard with enough slots raises nothing", async () => {
    const host = guardHost(contentScreenConfig.guardSlots);
    const result = await doctor(
      {
        CONTROL_PLANE_OVERRIDES: queueOn,
        LOCAL_GUARD_URL: "http://guard.invalid:9",
      },
      host.fetcher
    );
    expect(result.err).not.toContain("content_screen.guard_slots");
    expect(host.asked).toHaveLength(1);
  });

  it("guard: with the queue off (as shipped), the guard is never asked", async () => {
    const host = guardHost(1);
    const result = await doctor(
      { LOCAL_GUARD_URL: "http://guard.invalid:9" },
      host.fetcher
    );
    expect(result.err).not.toContain("content_screen.guard_slots");
    expect(host.asked).toEqual([]);
  });
});

const env =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name];

describe("the switch back with no guard host named (KG3)", () => {
  it("is said where LOCAL_HELPER_MODELS=1 names no LOCAL_GUARD_URL", () => {
    expect(localGuardUnnamed(env({ LOCAL_HELPER_MODELS: "1" }))).toContain(
      "content_screen.local_guard_unnamed"
    );
  });

  it("is quiet with the switch off, or a host named", () => {
    expect(localGuardUnnamed(env({}))).toBeUndefined();
    expect(
      localGuardUnnamed(env({ LOCAL_HELPER_MODELS: "0" }))
    ).toBeUndefined();
    expect(
      localGuardUnnamed(
        env({
          LOCAL_HELPER_MODELS: "1",
          LOCAL_GUARD_URL: "http://127.0.0.1:63801",
        })
      )
    ).toBeUndefined();
  });
});

describe("a local guard host's slots, as it says them (BOV15)", () => {
  it("reads the slots the host says it has, and nothing from one that does not say", async () => {
    const asked: string[] = [];
    const host =
      (
        answer: Readonly<Record<string, number | string>>,
        ok = true
      ): typeof fetch =>
      (input) => {
        asked.push(
          input instanceof Request
            ? input.url
            : input instanceof URL
              ? input.href
              : input
        );
        return Promise.resolve(
          new Response(JSON.stringify(answer), { status: ok ? 200 : 500 })
        );
      };
    expect(
      await guardHostSlots("http://127.0.0.1:48190/", host({ total_slots: 4 }))
    ).toBe(4);
    expect(asked).toEqual(["http://127.0.0.1:48190/props"]);
    expect(
      await guardHostSlots("http://127.0.0.1:48190", host({ model: "x" }))
    ).toBeUndefined();
    expect(
      await guardHostSlots("http://127.0.0.1:48190", host({}, false))
    ).toBeUndefined();
    expect(
      await guardHostSlots("http://127.0.0.1:48190", () =>
        Promise.reject(new Error("down"))
      )
    ).toBeUndefined();
  });
});
