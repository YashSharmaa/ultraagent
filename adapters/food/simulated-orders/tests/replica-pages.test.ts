/**
 * The replica's site, for a browser recipe (route 2): its anchors are there on a good day, and
 * each fault shows on the page where a recipe must stop and say so (ODC9). Model-free.
 */
import { afterAll, describe, expect, it } from "vitest";
import {
  OnDemandReplica,
  missingAnchors,
} from "@tests/helpers/on-demand-replica";

import type { ReplicaFault } from "@tests/helpers/on-demand-replica";

const replica = new OnDemandReplica();

function shows(fault: ReplicaFault, path: string, anchor: string) {
  const clean = new OnDemandReplica();
  expect(missingAnchors(clean.page(path).html, [anchor])).toEqual([anchor]);
  clean.faults.add(fault);
  expect(missingAnchors(clean.page(path).html, [anchor])).toEqual([]);
}
afterAll(() => replica.close());

describe("the replica site", () => {
  it("serves search, store and checkout with every anchor a recipe uses, on loopback", async () => {
    const origin = await replica.serve();
    expect(new URL(origin).hostname).toBe("127.0.0.1");
    const home = await (await fetch(`${origin}/`)).text();
    expect(missingAnchors(home, ["search", "search-input", "address"])).toEqual(
      []
    );
    const store = await (await fetch(`${origin}/store/st-curry`)).text();
    expect(
      missingAnchors(store, ["item", "item-name", "item-price", "add", "cart"])
    ).toEqual([]);
    const checkout = await (await fetch(`${origin}/checkout`)).text();
    expect(missingAnchors(checkout, ["fees", "total", "place-order"])).toEqual(
      []
    );
    expect(checkout).toContain('data-commit="true"');
  });

  it("shows each fault where a recipe must stop", () => {
    expect.hasAssertions();
    shows("item_unavailable", "/store/st-curry", "sold-out");
    shows("store_closed", "/store/st-curry", "store-closed");
    shows("surge", "/checkout", "surge");
    shows("out_of_range", "/checkout", "out-of-range");
    shows("payment_declined", "/checkout", "payment-error");
  });
});
