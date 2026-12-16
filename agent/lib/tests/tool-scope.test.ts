import { describe, expect, it } from "vitest";
import { holdsOrUnknown } from "../tool-scope";

describe("a tool's precondition, read before a model call", () => {
  it("takes the answer the read gives", async () => {
    await expect(holdsOrUnknown(() => Promise.resolve(false))).resolves.toBe(
      false
    );
    await expect(holdsOrUnknown(() => Promise.resolve(true))).resolves.toBe(
      true
    );
  });

  it("offers the tool when the read fails", async () => {
    await expect(
      holdsOrUnknown(() => Promise.reject(new Error("down")))
    ).resolves.toBe(true);
  });

  it("offers the tool rather than hold the call on a slow read", async () => {
    const started = Date.now();
    const answer = await holdsOrUnknown(
      () =>
        new Promise<boolean>((resolve) => {
          setTimeout(() => {
            resolve(false);
          }, 5000).unref();
        })
    );
    expect(answer).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
