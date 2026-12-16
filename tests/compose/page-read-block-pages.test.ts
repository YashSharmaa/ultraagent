/**
 * A block page served as a page is the site turning the reader away, whichever reader brought it
 * (W22; ruling R9, made exact: "the block-page check sits where every reader's result passes";
 * cold verifier v2 #6, decision SX24). The check was only in our own reader, so the second reader
 * on the chain could hand the same "Request Rejected" page back as read. Through the real gate,
 * two recording readers on one chain; made-up pages of the same shape, on documentation hosts.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import type {
  PageReadPort,
  PageReadRequest,
  ReadablePage,
} from "@core/ports/page-read";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

const rejected: Omit<ReadablePage, "url"> = {
  title: "Request Rejected",
  text: "The requested URL was rejected. Please consult with your administrator.\n\nYour support ID is: 4471004471004471004\n\n[Go Back]",
  mediaType: "text/html",
  complete: true,
};
const denied: Omit<ReadablePage, "url"> = {
  title: "Access Denied",
  text: 'Access Denied\n\nYou don\'t have permission to access "http://portal.example/gst/lut" on this server.\n\nReference #18.4471.1763620000.4471',
  mediaType: "text/markdown",
  complete: true,
};
const real: Omit<ReadablePage, "url"> = {
  title: "Letter of undertaking",
  text: "Furnish Letter of Undertaking under Services, then User Services.",
  mediaType: "text/html",
  complete: true,
};

function reader(
  name: string,
  page: Omit<ReadablePage, "url">,
  reads: string[]
) {
  return defineAdapter({
    handling: testHandling(name, "page-read"),
    requiredEnv: [],
    create: (): PageReadPort => ({
      read(request: PageReadRequest) {
        reads.push(name);
        return Promise.resolve({ ...page, url: request.url });
      },
      fetchPicture: () => Promise.reject(new Error("No pictures here.")),
    }),
  });
}

function composed(
  first: Omit<ReadablePage, "url">,
  second: Omit<ReadablePage, "url">
) {
  const reads: string[] = [];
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
      if (main) main["page-read"] = ["reader-a", "reader-b"];
    }),
    registry: [
      ...placeholders,
      reader("reader-a", first, reads),
      reader("reader-b", second, reads),
    ],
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

const url = "https://portal.example/gst/lut";

describe("a block page from any reader (W22)", () => {
  it("is passed over for the next reader's page", async () => {
    const { stack, reads } = composed(rejected, real);
    const page = await stack.pageRead.read({ url, fresh: true }, ctl());
    expect(page.title).toBe("Letter of undertaking");
    expect(reads).toEqual(["reader-a", "reader-b"]);
  });

  it("from the second reader too, is never handed back as read", async () => {
    const { stack } = composed(rejected, denied);
    await expect(
      stack.pageRead.read({ url, fresh: true }, ctl())
    ).rejects.toThrow(/block page/u);
    const { stack: other } = composed(real, denied);
    expect((await other.pageRead.read({ url, fresh: true }, ctl())).title).toBe(
      "Letter of undertaking"
    );
  });
});
