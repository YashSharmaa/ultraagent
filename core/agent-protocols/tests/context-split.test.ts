/**
 * The context split, in code (AGR-s3-3): a peer-facing request or
 * tool input cannot carry the person's limits, calendar or memory. By type, `PeerFacing<T>` is
 * `never` for any such field at any depth (the port's own request passes as it is), and at load a
 * tool input whose keys name one throws.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import type { PeerAsk } from "@core/ports/agent-peers";
import { contextKeysIn, peerFacingInput } from "../context-split";
import type { PeerFacing } from "../context-split";

describe("the context split by type", () => {
  it("passes the port's message to another agent as it is", () => {
    expectTypeOf<PeerFacing<PeerAsk>>().toEqualTypeOf<PeerAsk>();
  });

  it("is never for a request with the person's limits, calendar or memory, at any depth", () => {
    expectTypeOf<PeerFacing<PeerAsk & { maxPrice: number }>>().toBeNever();
    expectTypeOf<
      PeerFacing<{ text: string; offer: { walk_away: number } }>
    >().toBeNever();
    expectTypeOf<
      PeerFacing<{ text: string; busy: readonly string[] }>
    >().toBeNever();
    expectTypeOf<
      PeerFacing<{ text: string; context: { memories: string[] } }>
    >().toBeNever();
    expectTypeOf<
      PeerFacing<{ items: readonly { budget: number }[] }>
    >().toBeNever();
    // A field named for a limit may hold only the wire's own bounds, bytes and time.
    expectTypeOf<
      PeerFacing<{
        limits: { maxBytes: number; timeoutMs: number; perPayment: number };
      }>
    >().toBeNever();
    expectTypeOf<
      PeerFacing<{ words: string; slots: { when: string } }>
    >().toEqualTypeOf<{
      words: string;
      slots: { when: string };
    }>();
  });

  it("does not compile a peer-facing tool input that names one", () => {
    const fields = { words: z.string(), maxPrice: z.number() };
    expect(() =>
      // @ts-expect-error A peer-facing input may not carry the person's maximum price.
      peerFacingInput("t", fields)
    ).toThrow(
      "t faces another agent, and its input may not carry the person's limits, calendar or memory: maxPrice."
    );
  });
});

describe("the context split at load", () => {
  it("names every key for the person's limits, calendar or memory, however it is written", () => {
    expect(
      contextKeysIn([
        "words",
        "recipient",
        "max_price",
        "Budget",
        "calendar",
        "busy",
        "personal-info",
        "memories",
        "walkAway",
        "id",
      ])
    ).toEqual([
      "Budget",
      "busy",
      "calendar",
      "max_price",
      "memories",
      "personal-info",
      "walkAway",
    ]);
    expect(
      contextKeysIn([
        "recipient",
        "words",
        "id",
        "newKey",
        "request",
        "to",
        "answer",
      ])
    ).toEqual([]);
  });

  it("returns clean fields as they were given", () => {
    const fields = { words: z.string(), id: z.string().optional() };
    expect(peerFacingInput("t", fields)).toBe(fields);
  });
});
