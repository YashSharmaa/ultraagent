/**
 * R09's Linq half (test 9; decision HX182): what a code job hands back
 * reaches iMessage through Linq exactly as a chat file does, with nothing of its own. A chart goes
 * pre-uploaded, so no host of ours has to serve a person's file, as a picture after its words, with
 * the job's "How I got this" page as a link of its own after it and never a button, since an
 * iMessage carries none. A folder goes as one zip the same way, within Linq's 100 MB, and a file
 * past that goes as its link, its bytes never sent. The real adapter and the real SDK against a fake
 * Linq over real HTTP, so what is checked is what was on the wire.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import type {
  ConversationActivity,
  ConversationRef,
} from "@core/ports/channel";
import { startFakeLinq } from "@tests/helpers/fake-linq";
import type { FakeLinq } from "@tests/helpers/fake-linq";
import { maxUploadBytes } from "../capabilities";
import { createLinqPort } from "../port";

let fake: FakeLinq;
const ctl = () => ({ market: "us", signal: new AbortController().signal });

const conversation: ConversationRef = {
  channel: "imessage",
  conversationId: "chat-code",
  deliveryHint: "imessage|dm|+12025551234",
};

const warm: ConversationActivity = {
  lastOutboundAt: Date.now() - 1000,
  turnOpen: true,
  inboundLastDay: 10,
  outboundLastDay: 3,
};

function port() {
  return createLinqPort({
    env: {
      LINQ_API_KEY: "test-linq-key",
      LINQ_WEBHOOK_SECRET: "whsec_c2VjcmV0",
    },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => {
      throw new Error("unused");
    },
    conversationActivity: () => Promise.resolve(warm),
  });
}

/** A real PNG's header and an IDAT of its own: the bytes a job's chart would have. */
const chart = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x04, 0xb0, 0x00, 0x00, 0x02, 0x58, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x2a, 0x4d, 0x6f, 0x31,
]);
const proofPage = `https://files.agent.example/files/${"p".repeat(43)}`;

/** Every message request's body, as Linq received it. */
const messageBodies = () =>
  fake
    .requestsTo("POST", /\/chats\/[^/]+\/messages$/u)
    .map((request) => JSON.stringify(request.body));

beforeAll(async () => {
  fake = await startFakeLinq();
});
afterAll(async () => {
  await fake.close();
});
beforeEach(async () => {
  await fake.close();
  fake = await startFakeLinq();
});

describe("a code job's chart, through Linq", () => {
  it("goes pre-uploaded, as a picture after its words, its page a link of its own and never a button", async () => {
    const outcome = await port().sendFile(
      conversation,
      { name: "spending-chart.png", mediaType: "image/png", bytes: chart },
      {
        idempotencyKey: "job-1:file:chart",
        caption: "Spending by month, April to September.",
        // Our own page, minted by code, so its card may show (PR6, finding 1).
        links: [{ label: "How I got this", url: proofPage, ownLink: true }],
      },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
    // Uploaded first, its exact bytes, to Linq's own upload address: no link of ours serves it.
    const [created] = fake.requestsTo("POST", /\/v3\/attachments$/u);
    expect(created?.body).toEqual({
      content_type: "image/png",
      filename: "spending-chart.png",
      size_bytes: chart.byteLength,
    });
    const [id] = [...fake.uploads.keys()];
    expect(fake.uploads.get(id ?? "")?.bytes).toEqual(Buffer.from(chart));
    // The words, then the picture by its attachment id, in one message with its own key.
    expect(fake.delivered[0]?.parts).toEqual([
      { type: "text", value: "Spending by month, April to September." },
      { type: "media", attachment_id: id },
    ]);
    expect(fake.delivered[0]?.idempotencyKey).toBeTruthy();
    // The page after it as its own message, so the phone draws its preview.
    expect(fake.delivered[1]?.parts).toEqual([
      { type: "link", value: proofPage },
    ]);
    // No buttons anywhere on the wire: an iMessage carries none, and the page's label is not sent.
    expect(messageBodies().join("\n")).not.toMatch(
      /button|reply_markup|inline_keyboard|actions|How I got this/iu
    );
  });

  it("goes once however often the job's delivery is retried: its key holds on Linq's side", async () => {
    const channel = port();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A retry comes after the first try.
      await channel.sendFile(
        conversation,
        { name: "spending-chart.png", mediaType: "image/png", bytes: chart },
        { idempotencyKey: "job-2:file:chart", caption: "Spending by month." },
        ctl()
      );
    }
    expect(fake.delivered).toHaveLength(1);
  });
});

describe("a folder, through Linq", () => {
  it("goes as one zip, pre-uploaded, with nothing left out", async () => {
    const photos = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `SKU-${String(1000 + index)}.jpg`,
        new Uint8Array(4096).fill(index),
      ])
    );
    const zip = zipSync(photos, { level: 0 });
    const outcome = await port().sendFile(
      conversation,
      { name: "amazon-2000.zip", mediaType: "application/zip", bytes: zip },
      { idempotencyKey: "job-3:file:zip", caption: "All 12, resized." },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "native" });
    const [created] = fake.requestsTo("POST", /\/v3\/attachments$/u);
    expect(created?.body).toMatchObject({
      content_type: "application/zip",
      size_bytes: zip.byteLength,
    });
    const [id] = [...fake.uploads.keys()];
    expect(fake.uploads.get(id ?? "")?.bytes).toEqual(Buffer.from(zip));
  });

  it("goes as its link past Linq's 100 MB, and its bytes never leave", async () => {
    const outcome = await port().sendFile(
      conversation,
      {
        name: "photos.zip",
        mediaType: "application/zip",
        bytes: new Uint8Array(maxUploadBytes + 1),
      },
      {
        idempotencyKey: "job-4:file:zip",
        caption: "All 2,000 photos.",
        fallbackUrl: "https://files.agent.example/files/big-zip",
      },
      ctl()
    );
    expect(outcome).toMatchObject({ mode: "degraded", as: "link" });
    expect(fake.requestsTo("POST", /\/v3\/attachments$/u)).toEqual([]);
    expect(fake.uploads.size).toBe(0);
    expect(messageBodies().join("\n")).toContain(
      "https://files.agent.example/files/big-zip"
    );
  });
});
