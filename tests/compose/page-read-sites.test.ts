/**
 * The site table on the page-read path (wave 8's last stage, requirement 8; decision XD3). What reads
 * for an automation, a watch, a chain's leg or a worker reads through the gated page-read port, so a
 * site held back from automation is refused there: LinkedIn whatever the table says (until N21),
 * and what the file holds `blocked`. A redirect onto one is not followed, and a read that ends on one
 * is not handed back. `deep_link_only` is about doing, not finding, so its pages are still read.
 * The real gate and the real file's table, with a recording reader; nothing reaches a site.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import {
  EmptyChainError,
  PortError,
  defineAdapter,
  plannedAdapter,
} from "@core/ports/common";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ChannelPort } from "@core/ports/channel";
import type { LlmPort } from "@core/ports/llm";
import { pageReadStopped } from "@core/ports/page-read";
import type { PageReadPort, PageReadRequest } from "@core/ports/page-read";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

/** Where a redirect from the made-up jobs site goes, and where a reader that asks nothing ends. */
const redirects = new Map([
  ["https://jobs.example/go", "https://www.linkedin.com/in/someone"],
  ["https://short.example/x", "https://lnkd.in/abc"],
]);

function composedWithReader() {
  const reads: string[] = [];
  const adapter = defineAdapter({
    handling: testHandling("reader-a", "page-read"),
    requiredEnv: [],
    create: (): PageReadPort => ({
      async read(request: PageReadRequest) {
        reads.push(request.url);
        const to = redirects.get(request.url);
        if (to === undefined) {
          return {
            url: request.url,
            text: "words",
            mediaType: "text/html",
            complete: true,
          };
        }
        if (request.mayFollow && !(await request.mayFollow(request.url, to))) {
          throw new PortError(pageReadStopped, "A redirect was not followed.");
        }
        reads.push(to);
        return {
          url: to,
          text: "a profile",
          mediaType: "text/html",
          complete: true,
        };
      },
      fetchPicture: () => Promise.reject(new Error("No pictures here.")),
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

describe("the page-read port keeps to the site table (XD3)", () => {
  it("never asks the reader for a LinkedIn address, or one the file holds blocked", async () => {
    const { stack, reads } = composedWithReader();
    for (const url of [
      "https://www.linkedin.com/in/someone",
      "https://uk.linkedin.com/jobs/view/1",
      "https://lnkd.in/xyz",
      "https://www.chase.com/personal",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each read is refused before the next.
      const refused = await stack.pageRead
        .read({ url, fresh: true }, ctl())
        .then(
          () => undefined,
          (cause: unknown) => cause
        );
      expect(refused).toBeInstanceOf(EmptyChainError);
      expect(
        refused instanceof EmptyChainError
          ? refused.reasons.map(({ code }) => code)
          : []
      ).toContain("toggle.site_held_back");
    }
    expect(reads).toEqual([]);
  });

  it("follows no redirect onto LinkedIn, and hands back no page that ended there", async () => {
    const { stack, reads } = composedWithReader();
    // A read that asks at each hop: the table's no comes before its own question.
    let asked = 0;
    await expect(
      stack.pageRead.read(
        {
          url: "https://jobs.example/go",
          fresh: true,
          mayFollow: () => {
            asked += 1;
            return true;
          },
        },
        ctl()
      )
    ).rejects.toMatchObject({ code: pageReadStopped });
    expect(asked).toBe(0);
    expect(reads).toEqual(["https://jobs.example/go"]);
    // A read that asks nothing, where the reader followed it: where it ended is checked.
    await expect(
      stack.pageRead.read(
        { url: "https://short.example/x", fresh: true },
        ctl()
      )
    ).rejects.toMatchObject({ code: pageReadStopped });
  });

  it("still reads a page whose site is deep-link only: finding is not doing", async () => {
    const { stack, reads } = composedWithReader();
    const page = await stack.pageRead.read(
      { url: "https://www.ticketmaster.com/event/1", fresh: true },
      ctl()
    );
    expect(page.text).toBe("words");
    expect(reads).toEqual(["https://www.ticketmaster.com/event/1"]);
  });
});
