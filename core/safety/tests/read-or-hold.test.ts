import { describe, expect, it } from "vitest";
import { readOrHold } from "../read-or-hold";

// A read that decides whether something goes (SAF1): only what it proves absent, or what it read,
// may lead to a delete; a read that throws or times out holds.
describe("a read in three states", () => {
  it("says present with what it read", async () => {
    expect(await readOrHold(() => Promise.resolve({ id: "a" }))).toEqual({
      state: "present",
      value: { id: "a" },
    });
  });

  it("says absent only where the read itself found nothing", async () => {
    expect(await readOrHold(() => Promise.resolve(undefined))).toEqual({
      state: "absent",
    });
  });

  it("says unread, with why, where the read throws or times out", async () => {
    const down = new Error("store down");
    expect(await readOrHold(() => Promise.reject(down))).toEqual({
      state: "unread",
      cause: down,
    });
    const timedOut = await readOrHold(() =>
      Promise.reject(
        Object.assign(new Error("timed out"), { name: "TimeoutError" })
      )
    );
    expect(timedOut.state).toBe("unread");
  });
});
