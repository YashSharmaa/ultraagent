/**
 * The helper jobs are billed on our key since round l12 (LG1, LM3, LO4), so they stop at a
 * person's ceiling as every other paid port does (AFB1), except the guard: its verdict is reading
 * for danger, which goes past the ceiling as the safety readings do (`pastTheCeiling`), so a person
 * at their ceiling never has what they read handed over unscreened for want of a cent (L2, LL3).
 */
import { describe, expect, it } from "vitest";
import { isSpendGuardedPort } from "@compose/gate";
import type { PortGate } from "@compose/gate";
import {
  gatedContentScreenPort,
  guardQueues,
} from "@compose/gated-ports/content-screen";
import { testCtl } from "@tests/helpers/mandate-rails";

describe("the helper jobs at a person's ceiling (LL3)", () => {
  it("stops memory search and the page reader there, as every paid port", () => {
    expect(isSpendGuardedPort("memory-search")).toBe(true);
    expect(isSpendGuardedPort("ocr")).toBe(true);
    expect(isSpendGuardedPort("content-screen")).toBe(true);
  });

  it("lets the guard's own reading go past it, as reading for danger does", async () => {
    const asked: unknown[] = [];
    const gate: Pick<PortGate, "call"> = {
      call: (_port, action) => {
        asked.push(action);
        return Promise.reject(new Error("not served in this test"));
      },
    };
    const screen = gatedContentScreenPort(gate, guardQueues(1));
    await expect(
      screen.screen(
        { text: "made-up page text", source: "web_page" },
        testCtl("dev")
      )
    ).rejects.toThrow("not served in this test");
    expect(asked).toEqual([expect.objectContaining({ pastTheCeiling: true })]);
  });
});
