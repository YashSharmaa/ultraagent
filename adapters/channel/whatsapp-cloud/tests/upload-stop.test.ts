/**
 * A stopped file upload fails where its caller can catch it, and leaves nothing behind to throw
 * later. On Node 24 (undici 7) a FormData body is written from a task of its own, which threw into
 * a request a stop had closed, where no caller could catch it, and a server ends on that (decision
 * CI3).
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
import { PortError } from "@core/ports/common";
import { LazyFormResponse } from "@tests/helpers/lazy-response";
import { startFakeWhatsappCloud } from "@tests/helpers/fake-whatsapp-cloud";
import type { FakeCloudApi } from "@tests/helpers/fake-whatsapp-cloud";
import { ctl, germanId, portOn, threadWith } from "./harness";

let fake: FakeCloudApi;

beforeAll(async () => {
  fake = await startFakeWhatsappCloud();
});

afterAll(async () => {
  await fake.close();
});

const thread = threadWith(germanId, { lastInboundId: "wamid.LAST" });
const pdf = {
  name: "made-up.pdf",
  mediaType: "application/pdf",
  bytes: new TextEncoder().encode("%PDF-1.7 made up"),
};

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

describe("a file upload to the Cloud API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stops when told to, and leaves nothing behind to throw later", async () => {
    const thrownLater = await thrownLaterDuring(async () => {
      const stop = new AbortController();
      stop.abort();
      await expect(
        portOn(fake.fetch).sendFile(
          thread,
          pdf,
          { idempotencyKey: "stopped" },
          { ...ctl, signal: stop.signal }
        )
      ).rejects.toBeInstanceOf(PortError);
    });
    expect(thrownLater).toBe(0);
  });

  it("still uploads the file with its name and type", async () => {
    fake.uploads.length = 0;
    await portOn(fake.fetch).sendFile(
      thread,
      pdf,
      { idempotencyKey: "sent" },
      ctl
    );
    expect(fake.uploads).toMatchObject([
      { mediaType: "application/pdf", name: "made-up.pdf" },
    ]);
    expect(new TextDecoder().decode(fake.uploads[0]?.bytes)).toBe(
      "%PDF-1.7 made up"
    );
  });
  // A built server's host puts a Response of its own on globalThis (Nitro's, since Eve rc.3),
  // whose headers name a form's boundary only once its body has been read (decision HX13).
  it("goes with its boundary from a built server too, where the type is known only once the body is", async () => {
    fake.uploads.length = 0;
    vi.stubGlobal("Response", LazyFormResponse);
    await portOn(fake.fetch).sendFile(
      thread,
      pdf,
      { idempotencyKey: "built" },
      ctl
    );
    expect(fake.uploads).toMatchObject([
      { mediaType: "application/pdf", name: "made-up.pdf" },
    ]);
  });
});
