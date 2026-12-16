import { describe, expect, it } from "vitest";
import { carriesGeneratedMark, markAsGenerated } from "../gated-ports/marking";

const onePixel = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
  ),
  (char) => char.charCodeAt(0)
);

describe("marking a generated picture", () => {
  it("marks a generated picture where software can read it, and leaves the pixels alone", () => {
    expect(carriesGeneratedMark(onePixel)).toBe(false);
    const marked = markAsGenerated(onePixel);
    expect(marked && carriesGeneratedMark(marked)).toBe(true);
    expect(marked?.slice(0, 33)).toEqual(onePixel.slice(0, 33));
    expect(marked?.slice(-(onePixel.length - 33))).toEqual(onePixel.slice(33));
    expect(markAsGenerated(new Uint8Array([1, 2, 3]))).toBeUndefined();
  });
});
