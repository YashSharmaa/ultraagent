/**
 * A question with a picture that is stopped fails where its caller can catch it, and leaves nothing
 * behind to throw later. On Node 24 (undici 7) a FormData body is written from a task of its own,
 * which threw into a request a stop had closed, where no caller could catch it, and a server ends
 * on that (decision CI3).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DecideRequest, LlmPort } from "@core/ports/llm";
import { startFakeTypesafe } from "@tests/helpers/fake-typesafe";
import type { FakeTypesafe } from "@tests/helpers/fake-typesafe";
import { typesafeDefinition } from "../definition";
import { testQuestion } from "@tests/helpers/questions";

let fake: FakeTypesafe;
let port: LlmPort;

beforeAll(async () => {
  fake = await startFakeTypesafe();
  port = typesafeDefinition.create({
    env: { TYPESAFE_API_KEY: "fake-typesafe-key" },
    fetch: fake.fetch,
    now: Date.now,
    routeFor: () => ({ model: "jev-1.14.0", firstOutputMs: 300 }),
  });
});

afterAll(async () => {
  await fake.close();
});

const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const withPicture: DecideRequest = {
  route: "triage",
  input: [
    {
      role: "user",
      content: [
        { type: "text", text: "a made-up caption" },
        { type: "image", mediaType: "image/jpeg", bytes },
      ],
    },
  ],
  questions: [],
  oneJudgment: [
    testQuestion({ id: "plain", kind: "predicate", prompt: "Is it plain?" }),
  ],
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

describe("a question with a picture", () => {
  it("stops when told to, and leaves nothing behind to throw later", async () => {
    const thrownLater = await thrownLaterDuring(async () => {
      const stop = new AbortController();
      stop.abort();
      await expect(
        port.decide(withPicture, { market: "dev", signal: stop.signal })
      ).rejects.toBeInstanceOf(Error);
    });
    expect(thrownLater).toBe(0);
  });

  it("still goes as a request part and a file part", async () => {
    fake.calls.length = 0;
    await port.decide(withPicture, {
      market: "dev",
      signal: AbortSignal.timeout(5000),
    });
    const [call] = fake.calls;
    expect(call?.headers["content-type"]).toMatch(
      /^multipart\/form-data; boundary=/u
    );
    expect(call?.body.state).toEqual({
      caption: "a made-up caption",
      picture: "picture-1",
    });
    expect([...(call?.files.picture ?? [])]).toEqual([...bytes]);
  });
});
