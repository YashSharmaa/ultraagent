/**
 * Proof, framed and sent together (decision CD3): a capture is drawn again small enough for a
 * frame's page, framed by our own renderer with only that picture in it, and drawn again for the
 * phone; where no frame can be drawn the capture itself goes. A job's proofs go as one album with
 * one caption, and a channel with no albums says so, so each goes on its own.
 */
import { describe, expect, it, vi } from "vitest";
import type { ChannelPort, ConversationRef } from "@core/ports/channel";
import { PortUnsupportedError } from "@core/ports/common";
import type { RenderCardRequest } from "@core/ports/browser";
import type { NormalizeImageRequest } from "@core/ports/media";
import { framedProof, sendProofAlbum } from "@agent/lib/cards/album";

const ctl = { market: "us", signal: new AbortController().signal };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const conversation: ConversationRef = {
  channel: "telegram",
  conversationId: "4242",
};

function stackWith(options: { readonly draws?: boolean } = {}) {
  const normalized: NormalizeImageRequest[] = [];
  const drawn: RenderCardRequest[] = [];
  const stack = {
    media: {
      normalizeImage: (request: NormalizeImageRequest) => {
        normalized.push(request);
        return Promise.resolve({
          bytes: jpeg,
          mediaType: "image/jpeg" as const,
          width: 1280,
          height: 800,
          droppedFrames: 0,
        });
      },
    },
    browser: {
      renderCard: (request: RenderCardRequest) => {
        drawn.push(request);
        return options.draws === false
          ? Promise.reject(new PortUnsupportedError("simulated", "cards"))
          : Promise.resolve({
              bytes: png,
              mediaType: "image/png" as const,
              width: 1200,
              height: 900,
            });
      },
    },
    pageRead: {
      fetchPicture: () => Promise.reject(new Error("no icon here")),
    },
  };
  return { stack, normalized, drawn };
}

const capture = {
  bytes: png,
  site: "vijaysales.com",
  stage: "cart" as const,
  line: "On vijaysales.com, the cart.\nNothing is confirmed yet.",
  focus: { x: 40, y: 200, width: 1200, height: 300, viewportWidth: 1280 },
};

describe("a capture framed as proof", () => {
  it("is drawn small, framed round only that picture, then drawn again for the phone", async () => {
    const { stack, normalized, drawn } = stackWith();
    const framed = await framedProof(stack, ctl, capture);
    // The frame as the phone gets it: drawn again, as every picture that goes out is.
    expect(framed).toMatchObject({ bytes: jpeg, mediaType: "image/jpeg" });
    // The capture as a JPEG small enough for one call, then the frame as a phone's picture.
    expect(normalized.map(({ format }) => format)).toEqual(["png", "png"]);
    expect(normalized[0]?.limits.maxBytes).toBe(600 * 1024);
    expect(drawn).toHaveLength(1);
    const html = drawn[0]?.html ?? "";
    expect(html).toContain('<span class="stage">Cart</span>');
    expect(html).toContain("vijaysales.com");
    expect(html).toContain(
      `src="data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}"`
    );
    expect(html).not.toMatch(/src="https?:/u);
    expect(drawn[0]?.width).toBe(600);
  });

  it("is the capture itself where no frame can be drawn", async () => {
    const { stack } = stackWith({ draws: false });
    expect(await framedProof(stack, ctl, capture)).toEqual({
      bytes: jpeg,
      mediaType: "image/jpeg",
      width: 1280,
      height: 800,
      droppedFrames: 0,
    });
  });

  it("is nothing for bytes that are no picture", async () => {
    const { stack, drawn } = stackWith();
    expect(
      await framedProof(stack, ctl, {
        ...capture,
        bytes: new Uint8Array([1, 2, 3]),
      })
    ).toBeUndefined();
    expect(drawn).toEqual([]);
  });
});

describe("a job's proof as one album", () => {
  const proofs = ["vijaysales.com", "tatacliq.com"].map((site) => ({
    name: "proof-cart.jpg",
    mediaType: "image/jpeg",
    bytes: jpeg,
    title: `On ${site}, the cart.\nNothing is confirmed yet.`,
  }));

  it("goes through the channel's album with one caption", async () => {
    const sendAlbum = vi.fn<NonNullable<ChannelPort["sendAlbum"]>>(
      (_conversation, files, options) => {
        expect(files.map(({ name }) => name)).toEqual([
          "proof-cart.jpg",
          "proof-cart.jpg",
        ]);
        expect(options.caption).toBe("Nothing was bought; here are the carts.");
        return Promise.resolve({ mode: "native", id: "9" });
      }
    );
    const outcome = await sendProofAlbum({
      stack: { channel: { sendAlbum } },
      ctl,
      conversation,
      proofs,
      idempotencyKey: "result:1:proof-album",
    });
    expect(outcome).toEqual({ mode: "native", id: "9" });
    expect(sendAlbum).toHaveBeenCalledTimes(1);
  });

  it("is unsupported where the channel has no albums, so each goes on its own", async () => {
    const outcome = await sendProofAlbum({
      stack: {
        channel: {
          sendAlbum: () =>
            Promise.reject(new PortUnsupportedError("simulator", "albums")),
        },
      },
      ctl,
      conversation,
      proofs,
      idempotencyKey: "result:1:proof-album",
    });
    expect(outcome).toBe("unsupported");
  });
});
