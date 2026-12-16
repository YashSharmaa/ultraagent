/**
 * A job asked for a picture sends a page's own (decision OPA2): `show_photo` in a background job
 * and the browser worker's `send_page_photo` take an article's, a profile's or any page's own
 * declared picture, as a turn does (PPR2). Before, both asked for a product's, hotel's or place's
 * photo alone, so every news article, biography or encyclopedia page gave 'not about one thing'
 * and a job asked for a photo of someone sent none. A pick's photo that a shopping job's own
 * `finish_task` makes stays a pick's (SC10), and a page's own picture is kept apart from it, so
 * it never stands in for the store photo a shopping hand-back owes.
 *
 * And on a turn (OPA4): a page named by its address that gave no photo points the model to `of`,
 * which reads several pages, never to say a photo could not be had.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Photo from "@agent/lib/cards/photo";
import type * as Worker from "@agent/lib/orchestration/worker";
import { handBackOwed } from "@core/orchestration/hand-back";
import type { EvidenceItem } from "@core/orchestration/report";
import { toolContextFor } from "@tests/helpers/tool-context";

type Shown = Awaited<ReturnType<typeof Photo.keepPhotoOfPage>>;

const asked = vi.hoisted(() => ({
  ownPicture: new Array<boolean | undefined>(),
  shown: new Array<Shown>(),
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/cards/photo", () => ({
  keepPhotoOfPage: ((...[, , ownPicture]) => {
    asked.ownPicture.push(ownPicture);
    return Promise.resolve(
      asked.shown.shift() ?? { outcome: "kept", evidenceId: "e-1", facts: {} }
    );
  }) satisfies typeof Photo.keepPhotoOfPage,
}));
vi.mock("@agent/lib/orchestration/worker", async (original) => {
  const real = await original<typeof Worker>();
  return {
    ...real,
    workerReadTarget: ((...[, request]) =>
      Promise.resolve({
        go: true,
        url: request.url ?? "",
        depth: 0,
      })) satisfies typeof real.workerReadTarget,
  };
});

const { showPhoto } = await import("@agent/tools/cards");

const article = { url: "https://www.example-news.test/sport/xi-123.html" };

/** A job's worker, as its session's auth carries one. */
const worker = toolContextFor({
  auth: {
    current: {
      authenticator: "task-worker",
      principalId: "better-auth:u",
      principalType: "user",
      attributes: {
        taskId: "00000000-0000-4000-8000-000000000001",
        rootId: "00000000-0000-4000-8000-000000000001",
        attempt: "1",
        market: "in",
        channel: "telegram",
        subjectHash: "s",
        traceId: "t",
        grantedTools: "show_photo",
        kind: "research",
      },
    },
    initiator: null,
  },
});

const evidence = (source: string): EvidenceItem[] => [
  {
    id: "e-1",
    kind: "page",
    source,
    url: "https://www.example-news.test/a",
    text: "A photo",
  },
];

const photoOwed = (source: string) =>
  handBackOwed({
    kind: "shopping",
    granted: ["show_photo"],
    evidence: evidence(source),
  }).photo;

describe("a job's picture from a page about no one thing (OPA2)", () => {
  it("show_photo in a job asks for the page's own picture, as on a turn", async () => {
    asked.ownPicture.length = 0;
    const result = await showPhoto.execute(article, worker);
    expect(asked.ownPicture).toEqual([true]);
    expect(result).toMatchObject({ kept: true, evidence_id: "e-1" });
  });

  it("a page's own picture never stands in for a shopping pick's photo (SC10)", () => {
    expect(photoOwed("page_picture")).toBe(true);
    expect(photoOwed("show_photo")).toBe(false);
  });
});

describe("on a turn, a page that gave no photo (OPA4)", () => {
  it("points to of, which reads several pages, never to say none could be had", async () => {
    asked.shown.push(
      { outcome: "none", why: "no_picture" },
      { outcome: "unreadable" }
    );
    const notes = await Promise.all(
      [1, 2].map(async () =>
        JSON.stringify(await showPhoto.execute(article, toolContextFor()))
      )
    );
    for (const note of notes) {
      expect(note).toContain("call show_photo with of");
      expect(note).not.toMatch(/could not|none we could/u);
    }
  });
});
