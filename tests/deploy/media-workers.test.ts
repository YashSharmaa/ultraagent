/**
 * The memory plan counts the media adapter's workers at their own ceiling (RLY56): the figure in
 * `scripts/stress/limits.ts` is the adapter's own count and sizes, so the two cannot drift apart.
 * A script may not import an adapter, so the two meet here.
 */
import { describe, expect, it } from "vitest";
import {
  maxWorkerHeapMb,
  mediaWorkersAtOnce,
  workerYoungMb,
} from "@adapters/media/local-media/worker";
import { mediaWorkersMb } from "../../scripts/stress/limits";

/** About what one worker's own isolate holds beside its heap: its code, stacks and handles. */
const isolateMb = 16;

describe("the media workers in the memory plan (RLY56)", () => {
  it("are the adapter's own count, each at its own old and young space and its isolate", () => {
    expect(mediaWorkersMb).toBe(
      mediaWorkersAtOnce * (maxWorkerHeapMb + workerYoungMb + isolateMb)
    );
  });
});
