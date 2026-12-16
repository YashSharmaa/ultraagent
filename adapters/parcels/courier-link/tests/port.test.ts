/** Each courier's tracking page, for made-up numbers, and nothing read or claimed. */
import { describe, expect, it } from "vitest";
import { courierIds } from "@core/ports/parcels";
import { courierPage, createCourierLinkPort } from "../port";

const ctl = { market: "us" as const, signal: new AbortController().signal };

describe("courier links", () => {
  it("gives every courier a page on its own site, with the number and nothing else", async () => {
    const hosts = new Set<string>();
    const readings = await Promise.all(
      courierIds.map((carrier) =>
        createCourierLinkPort().track(
          { carrier, trackingNumber: "ab 1234-5678 90" },
          ctl
        )
      )
    );
    for (const reading of readings) {
      expect(reading.stage).toBe("unknown");
      expect(reading.events).toEqual([]);
      expect(reading.link).toContain("AB1234567890");
      hosts.add(new URL(reading.link ?? "").hostname);
    }
    expect(hosts.size).toBe(courierIds.length);
  });

  it("refuses anything that is not a tracking number", () => {
    expect(() => courierPage("ups", "1Z99&redirect=evil")).toThrow(
      "not a tracking number"
    );
    expect(() => courierPage("ups", "../x")).toThrow("not a tracking number");
  });
});
