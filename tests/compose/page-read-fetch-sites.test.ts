/**
 * The site table on a picture's or a file's way in (finding 85, decision A2B12): a picture a page
 * named, or a file it links to, is fetched through the gated page-read port, and a redirect onto a
 * site held back from automation (LinkedIn until N21, a `blocked` bank; XD3) is not followed, nor
 * is what ended there handed back, as for a page. The real gate and the real file's table, with a
 * recording reader; nothing reaches a site.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { PortError, defineAdapter, plannedAdapter } from "@core/ports/common";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import { pageReadStopped } from "@core/ports/page-read";
import type {
  PageFileRequest,
  PageReadPort,
  PictureRequest,
} from "@core/ports/page-read";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

/** Where each made-up address redirects: onto a bank the file holds blocked, or a LinkedIn link. */
const redirects = new Map([
  ["https://img.example/a.png", "https://www.chase.com/a.png"],
  ["https://files.example/a.pdf", "https://lnkd.in/abc"],
]);

function composedWithReader() {
  const reads: string[] = [];
  /** A reader that asks at a hop where it is asked to, and follows where it is not. */
  async function fetched(
    request: PictureRequest | PageFileRequest,
    mediaType: string
  ) {
    reads.push(request.url);
    const to = redirects.get(request.url);
    if (to === undefined) {
      return { url: request.url, mediaType, bytes: new Uint8Array([1]) };
    }
    if (request.mayFollow && !(await request.mayFollow(request.url, to))) {
      throw new PortError(pageReadStopped, "A redirect was not followed.");
    }
    reads.push(to);
    return { url: to, mediaType, bytes: new Uint8Array([1]) };
  }
  const adapter = defineAdapter({
    handling: testHandling("reader-a", "page-read"),
    requiredEnv: [],
    create: (): PageReadPort => ({
      read: () => Promise.reject(new Error("No pages here.")),
      fetchPicture: (request) => fetched(request, "image/png"),
      fetchFile: (request) => fetched(request, "application/pdf"),
    }),
  });
  const placeholders: readonly AnyAdapterDefinition[] = [
    plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-a", "llm") }),
    plannedAdapter<"llm", LlmPort>({ handling: testHandling("llm-b", "llm") }),
    plannedAdapter<"channel", ChannelPort>({
      handling: testHandling("chat-a", "channel"),
    }),
    plannedAdapter<"channel", ChannelPort>({
      handling: testHandling("chat-b", "channel"),
    }),
  ];
  const composition = createComposition({
    file: testPlane((input) => {
      const main = input.stacks.main;
      if (main) main["page-read"] = ["reader-a"];
      // The real file's site table.
      Object.assign(input, { browser: { ...controlPlane.browser } });
    }),
    registry: [...placeholders, adapter],
    readEnv: () => undefined,
    refreshMs: 1000,
    production: true,
    now: () => testNow,
    decisionSink: () => Promise.resolve(),
    fetch,
  });
  return { stack: composition.stackFor("us"), reads };
}

const ctl = () => ({
  market: "us",
  signal: new AbortController().signal,
  correlationHash: "subject-a",
});

describe("a picture or a file keeps to the site table at every redirect (finding 85)", () => {
  it("follows no redirect onto a site held back, and fetches nothing there", async () => {
    const { stack, reads } = composedWithReader();
    await expect(
      stack.pageRead.fetchPicture(
        { url: "https://img.example/a.png", maxBytes: 1024, maxMs: 2000 },
        ctl()
      )
    ).rejects.toMatchObject({ code: pageReadStopped });
    await expect(
      stack.pageRead.fetchFile?.(
        { url: "https://files.example/a.pdf", maxBytes: 1024, maxMs: 2000 },
        ctl()
      )
    ).rejects.toMatchObject({ code: pageReadStopped });
    expect(reads).toEqual([
      "https://img.example/a.png",
      "https://files.example/a.pdf",
    ]);
  });

  it("still fetches a picture that stays where it may", async () => {
    const { stack } = composedWithReader();
    const picture = await stack.pageRead.fetchPicture(
      { url: "https://img.example/b.png", maxBytes: 1024, maxMs: 2000 },
      ctl()
    );
    expect(picture.url).toBe("https://img.example/b.png");
  });
});
