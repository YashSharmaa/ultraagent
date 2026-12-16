/** The fake stream a handoff is built against: it draws, clears its CAPTCHA at a tap, and counts fields. */
import { describe, expect, it } from "vitest";
import { LiveInputRefusedError } from "@core/ports/browser-live";
import { simulatedBrowserDefinition } from "./definition";

const ctl = { market: "dev", signal: new AbortController().signal };
const request = {
  width: 390,
  height: 844,
  dpr: 2,
  mobile: true,
  reason: "captcha",
} as const;

describe("the simulated live view", () => {
  it("hands over and back, with frames, signals and a field count", async () => {
    const port = simulatedBrowserDefinition.create({
      env: {},
      fetch,
      now: Date.now,
      routeFor: () => ({ model: "none" }),
    });
    await expect(port.openLiveView("b1", request, ctl)).rejects.toThrow(
      "a live view the agent still holds"
    );
    await port.control("b1", "person", ctl);
    const view = await port.openLiveView("b1", request, ctl);
    if (view.kind !== "stream") throw new Error("no stream");
    const frames = view.stream.frames()[Symbol.asyncIterator]();
    expect((await frames.next()).value).toMatchObject({
      seq: 1,
      width: 780,
      height: 1688,
    });
    const signals = view.stream.signals()[Symbol.asyncIterator]();
    expect((await signals.next()).value).toMatchObject({ captcha: true });
    await view.stream.tap(100, 100);
    expect((await signals.next()).value).toMatchObject({ captcha: false });
    await view.stream.insertText("anything");
    expect(view.stream.personFilled()).toBe(1);
    await expect(view.stream.tap(-1, 5)).rejects.toBeInstanceOf(
      LiveInputRefusedError
    );
    await expect(
      view.stream.insertText("x".repeat(513))
    ).rejects.toBeInstanceOf(LiveInputRefusedError);
    await view.stream.close();
    await port.control("b1", "agent", ctl);
    // Closed, the stream ends once what was drawn last is read.
    const rest: number[] = [];
    for await (const frame of view.stream.frames()) rest.push(frame.seq);
    expect(rest.length).toBeLessThanOrEqual(1);
  });
});
