/**
 * The brands no handle may take include every airline the escalation ladder and the trip data name
 * (am-close, AMH7): `core/agent-mail/handle.ts` keeps a fixed list, as the layer law has it read
 * nothing from config but the product's name, so this holds the list to the data. An airline added
 * to `airlineSites` without its name on the list fails here.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { airlineSites } from "@config/trips";
import { handleRefusal, requestedHandle } from "@core/agent-mail/handle";

describe("airlines in the trip data (AMH7)", () => {
  it("are each refused as a handle, run together or with dots between their words", () => {
    const allowed = [];
    for (const { name } of airlineSites.values()) {
      for (const handle of [
        requestedHandle(name).replaceAll(".", ""),
        requestedHandle(name),
      ]) {
        if (handleRefusal(handle, controlPlane.product.name) !== "brand") {
          allowed.push(handle);
        }
      }
    }
    expect(allowed).toEqual([]);
  });
});
