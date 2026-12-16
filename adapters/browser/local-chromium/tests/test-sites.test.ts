/**
 * A browser held to test sites (decision RV1): every address it is asked for, and every request
 * it would make, has to be a test site, whatever the name resolves to.
 */
import { describe, expect, it } from "vitest";
import type { PinnedEgress } from "@core/ports/common";
import { checkAddress } from "../egress";

const egress: PinnedEgress = {
  resolve: () => Promise.resolve([{ address: "93.184.215.14", family: 4 }]),
  fetch: () => Promise.reject(new Error("not in this test")),
};

describe("a browser held to test sites", () => {
  it("opens a test site and refuses a real one", async () => {
    expect((await checkAddress(egress, "https://shop.example/a", [])).ok).toBe(
      true
    );
    const real = await checkAddress(egress, "https://www.qantas.com/", []);
    expect(real.ok).toBe(false);
    expect(real.ok ? "" : real.detail).toContain("test sites only");
    expect(
      (await checkAddress(egress, "https://cdn.ours.com/x", ["ours.com"])).ok
    ).toBe(true);
  });

  it("calls the inside of a network that, held to test sites or not", async () => {
    const answers = await Promise.all(
      [[], undefined].map((held) =>
        checkAddress(egress, "http://10.0.0.7/", held)
      )
    );
    for (const inside of answers) {
      expect(inside.ok ? "" : inside.detail).toBe("that is a private address");
    }
  });

  it("opens a real site when not held, as before", async () => {
    expect((await checkAddress(egress, "https://www.qantas.com/")).ok).toBe(
      true
    );
  });
});
