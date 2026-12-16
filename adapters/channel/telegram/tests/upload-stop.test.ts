/**
 * A stopped upload fails where its caller can catch it, and leaves nothing behind to throw later.
 * On Node 24 (undici 7) a FormData body is written from a task of its own, which threw "ReadableStream
 * is already closed" into a request a stop had closed, where no caller could catch it, and a server
 * ends on that (decision CI3).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { LazyFormResponse } from "@tests/helpers/lazy-response";
import { BotApiError, createBotApi } from "../wire";
import { fakeBotApi, token } from "./harness";

let fake: FakeTelegram;

beforeAll(async () => {
  fake = await fakeBotApi();
});

afterAll(async () => {
  await fake.close();
});

async function thrownLaterDuring(run: () => Promise<void>) {
  let thrownLater = 0;
  const keep = () => {
    thrownLater += 1;
  };
  process.on("unhandledRejection", keep);
  try {
    await run();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  } finally {
    process.off("unhandledRejection", keep);
  }
  return thrownLater;
}

const file = {
  field: "document",
  name: "made-up.pdf",
  mediaType: "application/pdf",
  bytes: new TextEncoder().encode("%PDF-1.7 made up"),
};

describe("an upload to the Bot API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stops when told to, and leaves nothing behind to throw later", async () => {
    const api = createBotApi({ token, fetch: fake.fetch });
    const thrownLater = await thrownLaterDuring(async () => {
      const stop = new AbortController();
      stop.abort();
      await expect(
        api.upload(
          "sendDocument",
          { chat_id: "4242" },
          file,
          z.unknown(),
          stop.signal
        )
      ).rejects.toSatisfy(
        (error) => error instanceof BotApiError && error.kind === "aborted"
      );
    });
    expect(thrownLater).toBe(0);
  });

  it("still sends the fields and the file as one multipart form", async () => {
    fake.reset();
    const api = createBotApi({ token, fetch: fake.fetch });
    await api.upload(
      "sendDocument",
      { chat_id: "4242", caption: "here", reply_parameters: { message_id: 7 } },
      file,
      z.unknown(),
      new AbortController().signal
    );
    const [sent] = fake.callsTo("sendDocument");
    expect(sent?.params).toMatchObject({
      chat_id: "4242",
      caption: "here",
      // A field that is not text goes as its JSON, which is what the Bot API reads.
      reply_parameters: '{"message_id":7}',
    });
    expect(sent?.files.document?.name).toBe("made-up.pdf");
    expect(new TextDecoder().decode(sent?.files.document?.bytes)).toBe(
      "%PDF-1.7 made up"
    );
  });
  // A built server's host puts a Response of its own on globalThis (Nitro's, since Eve rc.3),
  // whose headers name a form's boundary only once its body has been read. Read the other way
  // round, the photo went with no boundary and the Bot API could not read it (decision HX13).
  it("goes with its boundary from a built server too, where the type is known only once the body is", async () => {
    fake.reset();
    vi.stubGlobal("Response", LazyFormResponse);
    const api = createBotApi({ token, fetch: fake.fetch });
    await api.upload(
      "sendDocument",
      { chat_id: "4242" },
      file,
      z.unknown(),
      new AbortController().signal
    );
    const [sent] = fake.callsTo("sendDocument");
    expect(sent?.files.document?.name).toBe("made-up.pdf");
  });
});
