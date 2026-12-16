/**
 * What a job's kept photo is written on the record as (decision OPA2): a page's own picture, an
 * article's or a profile's, as `page_picture`, and a product's, hotel's or place's photo as
 * `show_photo`, the one a shopping hand-back counts as its pick's (SC10). So a page's own picture
 * kept in a job never stands in for the store photo the hand-back still owes. Made-up pages.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Deliver from "@agent/lib/cards/deliver";
import type * as Worker from "@agent/lib/orchestration/worker";
import type { PageMedia } from "@core/ports/page-media";
import type { ReadablePage } from "@core/ports/page-read";
import { toolContextFor } from "@tests/helpers/tool-context";

const scene = vi.hoisted(() => ({
  media: new Array<PageMedia>(),
  recorded: new Array<string>(),
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: () => Promise.resolve([]),
}));
vi.mock("@agent/lib/commerce/shop-read", () => ({
  readPageInBrowser: () => Promise.reject(new Error("not opened here")),
  readShellInBrowser: () => Promise.reject(new Error("not opened here")),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  mayFollowRedirect: () => Promise.resolve(true),
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: ((...[, item]) => {
    scene.recorded.push(item.source);
    return Promise.resolve("e-1");
  }) satisfies typeof Worker.recordEvidence,
}));
vi.mock("@agent/lib/cards/pictures", () => ({
  asDataUri: () => "data:image/png;base64,",
  fetchPicture: () =>
    Promise.resolve({
      bytes: new Uint8Array([1]),
      mediaType: "image/jpeg",
      width: 1200,
      height: 800,
    }),
}));
vi.mock("@agent/lib/cards/deliver", async (original) => ({
  ...(await original<typeof Deliver>()),
  deliverPicture: () => Promise.resolve("kept"),
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        pageRead: {
          read: ({ url }: { readonly url: string }) =>
            Promise.resolve({
              url,
              title: "A page",
              text: "words",
              mediaType: "text/html",
              complete: true,
              media: scene.media.at(-1),
            } satisfies ReadablePage),
        },
        browser: {
          renderCard: () => Promise.reject(new Error("no browser here")),
        },
      },
      ctl: () => ({}),
    }),
}));

const { keepPhotoOfPage } = await import("@agent/lib/cards/photo");

/** A shopping job's worker, as its session's auth carries one. */
const job = toolContextFor({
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
        kind: "shopping",
      },
    },
    initiator: null,
  },
});

const picture = "https://img.example-news.test/kohli.jpg";

beforeEach(() => {
  scene.recorded.length = 0;
});

describe("a photo kept in a job, on the record (OPA2, SC10)", () => {
  it("is a page's own picture where the page is about no one thing", async () => {
    const url = "https://www.example-news.test/sport/kohli-ton";
    scene.media.push({
      kind: "page",
      url,
      name: "Kohli's hundred",
      images: [picture],
      declaredImages: [picture],
      previewImages: [picture],
      logos: [],
      about: "one",
    });
    expect(await keepPhotoOfPage(job, url, true)).toMatchObject({
      outcome: "kept",
    });
    expect(scene.recorded).toEqual(["page_picture"]);
  });

  it("is a pick's photo where the page is a product's", async () => {
    const url = "https://shop.example/cot";
    scene.media.push({
      kind: "product",
      url,
      name: "Wooden Cot",
      images: [picture],
      logos: [],
    });
    expect(await keepPhotoOfPage(job, url, true)).toMatchObject({
      outcome: "kept",
    });
    expect(scene.recorded).toEqual(["show_photo"]);
  });
});
