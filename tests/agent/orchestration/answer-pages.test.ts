/**
 * A job's answer has reached them, and the pages it read are listed on the turn that started it
 * (decision PPR7), so the turn after may open the article the job named, at exactly its address,
 * where "send me the photo from that article" was refused as a site nobody named (the replay's
 * jobpic before the fix). Only pages the job read, only their exact addresses, and nothing about
 * their hosts. The database's two calls are faked at their own modules. Made-up addresses only.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Messaging from "@db/services/messaging";
import type * as Tasks from "@db/services/tasks";

const written: Readonly<Record<string, string>>[] = [];
vi.mock("@db/services/messaging", async (importOriginal) => {
  const real = await importOriginal<typeof Messaging>();
  return {
    ...real,
    recordTurnProgress: (async (...args) => {
      written.push(args[2].tags ?? {});
      return 1;
    }) satisfies typeof real.recordTurnProgress,
  };
});
vi.mock("@db/services/tasks", async (importOriginal) => {
  const real = await importOriginal<typeof Tasks>();
  return {
    ...real,
    evidenceOfTask: (async (...args) =>
      args[1] === "root"
        ? [
            {
              id: "e1",
              kind: "page",
              source: "web_fetch",
              url: "https://www.example-news.test/sport/xi-123.html#top",
              text: "",
            },
            { id: "e2", kind: "execution", source: "bash", text: "" },
          ]
        : [
            {
              id: "e3",
              kind: "page",
              source: "web_fetch",
              url: "https://cricket.example.test/story?id=9",
              text: "",
            },
          ]) satisfies typeof real.evidenceOfTask,
  };
});

const { keepAnswerPages } =
  await import("@agent/lib/orchestration/answer-pages");
const { listedOnTurn } = await import("@agent/lib/messaging/taint");

describe("the pages a delivered job read (PPR7)", () => {
  it("are listed at exactly their addresses on the turn that started it", async () => {
    written.length = 0;
    await keepAnswerPages({ id: "root", originTurnKey: "turn-1" }, [
      { id: "worker-1" },
    ]);
    const [tags] = written;
    expect(
      listedOnTurn(tags, "https://www.example-news.test/sport/xi-123.html")
    ).toBe(true);
    expect(listedOnTurn(tags, "https://cricket.example.test/story?id=9")).toBe(
      true
    );
    // Nothing added to an address, and no other page on its host.
    expect(
      listedOnTurn(tags, "https://cricket.example.test/story?id=9&x=door-code")
    ).toBe(false);
    expect(listedOnTurn(tags, "https://www.example-news.test/")).toBe(false);
  });

  it("writes nothing for a job with no turn of its own", async () => {
    written.length = 0;
    await keepAnswerPages({ id: "root", originTurnKey: null }, []);
    expect(written).toEqual([]);
  });
});
