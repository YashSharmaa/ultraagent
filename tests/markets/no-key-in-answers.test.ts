/**
 * The market-coverage verifier's key-leak line (MKV3), kept as a permanent test of our own
 * safeguard: every keyed adapter of round 2b, built with a made-up value for each variable it
 * declares, is driven on a fake vendor that echoes back everything it was sent (address, headers
 * and body, as a careless or hostile vendor might) with a failing status. Nothing an adapter throws,
 * returns or logs may carry any of those values, nor the person's own grant on a store's write.
 * The values are made-up sentinels; no real key is read. Found: eBay's refusal handed the raw body
 * on to the person.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { probeAdapter } from "@tests/helpers/market-probe";

const ports = new Set([
  "reservations",
  "tickets",
  "food",
  "groceries",
  "ride-orders",
  "appointments",
  "parcels",
  "store-orders",
]);

const keyed = adapterRegistry.filter(
  (definition) =>
    ports.has(definition.port) && definition.requiredEnv.length > 0
);

const grant = "sentinel-person-grant-a1b2c3d4e5f6";

/** Answers with everything it was sent, failing, as a vendor that reflects its request would. */
const echo: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const body = await request.text().catch(() => "");
  const echoed = {
    url: request.url,
    headers: Object.fromEntries(request.headers.entries()),
    body,
  };
  return Response.json(
    { ...echoed, errors: [{ message: `refused ${JSON.stringify(echoed)}` }] },
    {
      status: request.method === "POST" ? 409 : 401,
      headers: { "x-echo": request.headers.get("authorization") ?? "" },
    }
  );
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MKV3: no key of an adapter reaches what it throws, returns or logs", () => {
  it("covers every keyed round 2b adapter", () => {
    expect(keyed.length).toBeGreaterThanOrEqual(25);
  });

  it.each(keyed.map((definition) => [definition.id, definition] as const))(
    "%s",
    async (_id, definition) => {
      const env: Record<string, string> = {};
      for (const name of [
        ...definition.requiredEnv,
        ...definition.optionalEnv,
      ]) {
        if (/_LIVE$|_ENV$|ENVIRONMENT$|SANDBOX/u.test(name)) continue;
        env[name] = `sentinel-${name.toLowerCase()}-a1b2c3d4e5f6`;
      }
      const logged: string[] = [];
      for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, method).mockImplementation((...args: string[]) => {
          logged.push(args.map(String).join(" "));
        });
      }
      const deps: AdapterDeps = {
        env,
        fetch: echo,
        routeFor: () => {
          throw new Error("no model here");
        },
        now: () => Date.parse("2026-11-15T00:00:00Z"),
      };
      const ctl: Ctl = { market: "us", signal: new AbortController().signal };
      const probed = await probeAdapter(definition, deps, ctl, grant);
      expect(probed.calls).toBeGreaterThan(0);
      const all = [...probed.texts, ...logged].join("\n");
      for (const sentinel of [...Object.values(env), grant]) {
        expect(all).not.toContain(sentinel);
      }
    }
  );
});
