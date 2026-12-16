import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CallUsage } from "@core/ports/common";
import { LazyFormResponse } from "@tests/helpers/lazy-response";
import { createOpenaiImagePort, imageModel, openaiImagePrice } from "./port";

function portAnswering(response: () => Response, seen: string[] = []) {
  return createOpenaiImagePort({
    env: { OPENAI_API_KEY: "test-key" },
    fetch: (_url, init) => {
      seen.push(z.string().catch("").parse(init?.body));
      return Promise.resolve(response());
    },
    routeFor: () => ({ model: "unused" }),
    now: Date.now,
  });
}

const ctl = (usage: CallUsage[]) => ({
  market: "us",
  signal: new AbortController().signal,
  account: (entry: CallUsage) => {
    usage.push(entry);
  },
});

describe("openai-image", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the prompt and nothing about who asked, and accounts for what it used", async () => {
    const seen: string[] = [];
    const usage: CallUsage[] = [];
    const port = portAnswering(
      () =>
        Response.json({
          data: [{ b64_json: "AAEC" }],
          usage: { input_tokens: 10, output_tokens: 100 },
        }),
      seen
    );
    const picture = await port.generate(
      { prompt: "a red kite", aspect: "landscape", quality: "standard" },
      ctl(usage)
    );
    expect(JSON.parse(seen[0] ?? "{}")).toEqual({
      model: imageModel,
      prompt: "a red kite",
      n: 1,
      size: "1536x1024",
      quality: "medium",
      output_format: "png",
    });
    expect([...picture.bytes]).toEqual([0, 1, 2]);
    expect(usage).toMatchObject([
      { kind: "image", model: imageModel, images: 1, state: "finished" },
    ]);
    expect(
      openaiImagePrice(usage[0] ?? { kind: "image", state: "finished" })
    ).toBe(3050);
  });

  it("says plainly when the vendor will not draw it, and when the account is out", async () => {
    const refused = portAnswering(() =>
      Response.json({ error: { code: "moderation_blocked" } }, { status: 400 })
    );
    await expect(
      refused.generate(
        { prompt: "x", aspect: "square", quality: "draft" },
        ctl([])
      )
    ).rejects.toMatchObject({
      code: "image.refused",
    });
    const out = portAnswering(() =>
      Response.json({ error: { code: "insufficient_quota" } }, { status: 429 })
    );
    await expect(
      out.generate({ prompt: "x", aspect: "square", quality: "draft" }, ctl([]))
    ).rejects.toMatchObject({
      code: "image.billing",
    });
  });

  it("edits their photo as one upload of the photo and the words, named for its format alone (FI9)", async () => {
    const sent: { url: string; type: string; body: string }[] = [];
    const usage: CallUsage[] = [];
    // A PNG header that says 800 by 600, so the size is read back from the picture itself.
    const png = new Uint8Array(24);
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    new DataView(png.buffer).setUint32(16, 800);
    new DataView(png.buffer).setUint32(20, 600);
    const port = createOpenaiImagePort({
      env: { OPENAI_API_KEY: "test-key" },
      fetch: async (url, init) => {
        const body = new TextDecoder("latin1").decode(
          z.instanceof(Uint8Array).parse(init?.body)
        );
        sent.push({
          url: url instanceof Request ? url.url : url.toString(),
          type: new Headers(init?.headers).get("content-type") ?? "",
          body,
        });
        return Response.json({
          data: [{ b64_json: Buffer.from(png).toString("base64") }],
          usage: { input_tokens: 400, output_tokens: 1000 },
        });
      },
      routeFor: () => ({ model: "unused" }),
      now: Date.now,
    });
    const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const edited = await port.edit?.(
      {
        image: { bytes: photo, mediaType: "image/jpeg" },
        prompt: "make it look like a watercolour",
        quality: "standard",
      },
      ctl(usage)
    );
    expect(sent[0]?.url).toBe("https://api.openai.com/v1/images/edits");
    expect(sent[0]?.type).toMatch(/^multipart\/form-data; boundary=/u);
    expect(sent[0]?.body).toContain("make it look like a watercolour");
    expect(sent[0]?.body).toContain(`name="model"\r\n\r\n${imageModel}`);
    expect(sent[0]?.body).toContain('filename="photo.jpg"');
    expect(sent[0]?.body).not.toMatch(/IMG_|DSC|whatsapp/iu);
    expect(edited).toMatchObject({
      mediaType: "image/png",
      width: 800,
      height: 600,
    });
    expect(usage).toMatchObject([
      { kind: "image", images: 1, state: "finished" },
    ]);
  });

  // A built server's host puts a Response of its own on globalThis (Nitro's, since Eve rc.3),
  // whose headers name a form's boundary only once its body has been read (decision HX13).
  it("uploads their photo with its boundary from a built server too, where the type is known only once the body is", async () => {
    const types: string[] = [];
    vi.stubGlobal("Response", LazyFormResponse);
    const port = createOpenaiImagePort({
      env: { OPENAI_API_KEY: "test-key" },
      fetch: (_url, init) => {
        types.push(new Headers(init?.headers).get("content-type") ?? "");
        return Promise.resolve(
          Response.json({ data: [{ b64_json: "AAEC" }], usage: {} })
        );
      },
      routeFor: () => ({ model: "unused" }),
      now: Date.now,
    });
    await port.edit?.(
      {
        image: {
          bytes: new Uint8Array([0xff, 0xd8, 0xff]),
          mediaType: "image/jpeg",
        },
        prompt: "make it look like a watercolour",
        quality: "standard",
      },
      ctl([])
    );
    expect(types).toEqual([
      expect.stringMatching(/^multipart\/form-data; boundary=/u),
    ]);
  });

  it("refuses an empty change and a photo over the limit, before anything is sent", async () => {
    const sent: string[] = [];
    const port = portAnswering(() => Response.json({}), sent);
    await expect(
      port.edit?.(
        {
          image: { bytes: new Uint8Array([1]), mediaType: "image/png" },
          prompt: " ",
          quality: "draft",
        },
        ctl([])
      )
    ).rejects.toMatchObject({ code: "image.empty_prompt" });
    await expect(
      port.edit?.(
        {
          image: {
            bytes: new Uint8Array(26 * 1024 * 1024),
            mediaType: "image/png",
          },
          prompt: "brighter",
          quality: "draft",
        },
        ctl([])
      )
    ).rejects.toMatchObject({ code: "image.too_large" });
    expect(sent).toEqual([]);
  });
});
