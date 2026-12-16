import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PortError } from "../../ports/common";
import type { MediaPort, NormalizeImageRequest } from "../../ports/media";
import { glanceAt } from "../glance";
import { mediaLimits } from "../limits";

const ctl = { market: "dev", signal: new AbortController().signal };
const photo = new Uint8Array(readFileSync("tests/fixtures/media/photo.png"));

function mediaThat(
  answer: (request: NormalizeImageRequest) => Promise<Uint8Array>
): Pick<MediaPort, "normalizeImage"> & {
  readonly asked: NormalizeImageRequest[];
} {
  const asked: NormalizeImageRequest[] = [];
  return {
    asked,
    normalizeImage: async (request) => {
      asked.push(request);
      return {
        bytes: await answer(request),
        mediaType: "image/jpeg",
        width: 512,
        height: 512,
        droppedFrames: 0,
      };
    },
  };
}

describe("a glance at a picture", () => {
  it("is a small copy, under limits of its own, from what the bytes say it is", async () => {
    const small = new Uint8Array([1, 2, 3]);
    const media = mediaThat(() => Promise.resolve(small));
    expect(await glanceAt(photo, media, ctl)).toEqual({
      type: "image",
      mediaType: "image/jpeg",
      bytes: small,
    });
    expect(media.asked[0]?.format).toBe("png");
    expect(media.asked[0]?.limits).toMatchObject({
      maxSidePx: 512,
      maxBytes: mediaLimits.image.glanceBytes,
      maxMs: mediaLimits.image.glanceMs,
    });
  });

  it("does not open what is not a picture, whatever anyone called it", async () => {
    const media = mediaThat(() => Promise.resolve(new Uint8Array()));
    expect(
      await glanceAt(new TextEncoder().encode("hello"), media, ctl)
    ).toBeUndefined();
    expect(media.asked).toEqual([]);
  });

  it("does not open a picture that says it has far too many pixels", async () => {
    // A PNG header claiming 100,000 by 100,000.
    const bomb = new Uint8Array(photo.slice(0, 33));
    const view = new DataView(bomb.buffer);
    view.setUint32(16, 100_000);
    view.setUint32(20, 100_000);
    const media = mediaThat(() => Promise.resolve(new Uint8Array()));
    expect(await glanceAt(bomb, media, ctl)).toBeUndefined();
    expect(media.asked).toEqual([]);
  });

  it("gets on without one when a decoder refuses, because nothing depends on it", async () => {
    const media = mediaThat(() =>
      Promise.reject(new PortError("media.unreadable", "No."))
    );
    expect(await glanceAt(photo, media, ctl)).toBeUndefined();
  });
});
