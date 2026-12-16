/**
 * The market-coverage verifier's "a provider that is off answering" line (MKV4), kept as a
 * permanent test of our own safeguard: with no keys, every adapter round 2b's chains name in the
 * US, Australia and India is either unavailable or a link that sends nothing. Each one that is
 * available is built on a fetch that counts any call, and searched: nothing reaches a vendor, and
 * nothing it is built as can book, order, request, cancel or charge. And every processor's live
 * switch ships off, so a sandbox key is all a key can reach.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { afterSale, payMandates } from "@config/settings";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { probeAdapter } from "@tests/helpers/market-probe";

const ports = [
  "reservations",
  "tickets",
  "rides",
  "ride-orders",
  "food",
  "groceries",
  "appointments",
  "parcels",
  "store-orders",
] as const;

describe("MKV4: with no keys, nothing round 2b lists reaches a vendor", () => {
  it.each(["us", "au", "in"] as const)(
    "%s: every available adapter on its chains is a link that sends nothing",
    async (market) => {
      const overrides = controlPlane.markets[market]?.overrides;
      const listed = ports.flatMap((port) =>
        (overrides?.[port] ?? []).map((id) => ({ port, id }))
      );
      expect(listed.length).toBeGreaterThan(20);
      const available = listed.flatMap(({ port, id }) => {
        const definition = adapterRegistry.find((one) => one.id === id);
        expect(definition?.port).toBe(port);
        return definition?.availability({}).available === true
          ? [definition]
          : [];
      });
      expect(available.length).toBeGreaterThan(5);
      let calls = 0;
      const deps: AdapterDeps = {
        env: {},
        fetch: () => {
          calls += 1;
          return Promise.reject(new Error("no vendor may be reached"));
        },
        routeFor: () => {
          throw new Error("no model here");
        },
        now: () => Date.parse("2026-11-15T00:00:00Z"),
      };
      const ctl: Ctl = { market, signal: new AbortController().signal };
      const probed = await Promise.all(
        available.map(async (definition) => ({
          id: definition.id,
          needs: definition.requiredEnv,
          probe: await probeAdapter(definition, deps, ctl, ""),
        }))
      );
      expect(
        probed.filter((one) => one.needs.length > 0 || one.probe.writes)
      ).toEqual([]);
      expect(calls).toBe(0);
    }
  );

  it("every processor's live switch ships off, and only a courier's own link is on after a sale", () => {
    expect(Object.values(payMandates.live).every((on) => !on)).toBe(true);
    for (const market of ["us", "au", "in"] as const) {
      expect(afterSale.on[market]).toEqual(["courier-link"]);
      expect(afterSale.browserStores[market]).toEqual([]);
    }
  });
});
