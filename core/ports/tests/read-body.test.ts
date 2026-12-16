/**
 * An answer read whole or not at all (RLY9): every byte up to the cap, a typed failure past it, and
 * past it nothing more is pulled off the wire.
 */
import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import {
  AnswerTooLargeError,
  answerBytesDefault,
  answerCapOf,
  readAllBytes,
  readAllText,
} from "@core/ports/read-body";

const tooLarge = { code: "connector.too_large", message: "Too much." };

/** A body in chunks of `chunk` bytes, counting what was pulled and whether it was cancelled. */
function chunked(total: number, chunk: number, headers?: HeadersInit) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= total) {
        controller.close();
        return;
      }
      const size = Math.min(chunk, total - state.pulled);
      state.pulled += size;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { response: new Response(body, { headers }), state };
}

describe("readAllBytes", () => {
  it("reads every byte up to the cap, across chunks, in order", async () => {
    const { response } = chunked(10_000, 333);
    const bytes = await readAllBytes(response, 10_000, tooLarge);
    expect(bytes.byteLength).toBe(10_000);
    expect(bytes.every((byte) => byte === 0x61)).toBe(true);
    expect(await readAllText(new Response('{"a":"é"}'), 100, tooLarge)).toBe(
      '{"a":"é"}'
    );
    expect(await readAllText(new Response(null), 100, tooLarge)).toBe("");
  });

  it("fails past the cap with the caller's code, and stops pulling at the chunk that crossed it", async () => {
    const { response, state } = chunked(50 * 1024 * 1024, 64 * 1024);
    const failure = await readAllBytes(response, 1024 * 1024, tooLarge).catch(
      (cause: unknown) => cause
    );
    expect(failure).toBeInstanceOf(AnswerTooLargeError);
    expect(failure).toBeInstanceOf(PortError);
    expect(failure).toMatchObject({
      code: "connector.too_large",
      retryable: false,
    });
    expect(state.cancelled).toBe(true);
    // One chunk past the cap at most, never the 50 MB.
    expect(state.pulled).toBeLessThanOrEqual(1024 * 1024 + 2 * 64 * 1024);
  });

  it("fails before reading a byte when the answer declares a length past the cap", async () => {
    const { response, state } = chunked(10, 10, { "content-length": "5000" });
    await expect(readAllBytes(response, 4999, tooLarge)).rejects.toThrow(
      AnswerTooLargeError
    );
    expect(state.pulled).toBe(0);
  });
});

describe("answerCapOf", () => {
  it("takes the deployment's cap, and the default where none is given", () => {
    const policy = {
      inFlight: 4,
      attempts: 4,
      firstWaitMs: 1000,
      longestWaitMs: 10_000,
    };
    expect(answerCapOf(undefined)).toBe(answerBytesDefault);
    expect(answerCapOf(policy)).toBe(answerBytesDefault);
    expect(answerCapOf({ ...policy, answerBytes: 4096 })).toBe(4096);
    expect(answerCapOf({ ...policy, answerBytes: -1 })).toBe(
      answerBytesDefault
    );
  });
});
