import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subjectHash } from "@agent/lib/messaging/subject";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the subject hash", () => {
  it("cannot be reversed by trying every number in a block", () => {
    vi.stubEnv("SUBJECT_HASH_KEY", "a-key-that-lives-outside-the-database");
    const victim = "+4915123456789";
    const stored = subjectHash("imessage", victim);
    let found: string | undefined;
    for (let number = 15_123_450_000; number < 15_123_460_000; number += 1) {
      const candidate = `+49${String(number)}`;
      const guess = createHash("sha256")
        .update(`imessage:${candidate}`)
        .digest("hex")
        .slice(0, 32);
      if (guess === stored) found = candidate;
    }
    expect(found).toBeUndefined();
  });

  it("is stable for one key, so an allowlist entry keeps working", () => {
    vi.stubEnv("SUBJECT_HASH_KEY", "key-one");
    expect(subjectHash("imessage", "+1")).toBe(subjectHash("imessage", "+1"));
    expect(subjectHash("imessage", "+1")).toHaveLength(32);
    expect(subjectHash("imessage", "+1")).not.toBe(
      subjectHash("telegram", "+1")
    );
  });

  it("is different under another key", () => {
    vi.stubEnv("SUBJECT_HASH_KEY", "key-one");
    const one = subjectHash("imessage", "+1");
    vi.stubEnv("SUBJECT_HASH_KEY", "key-two");
    expect(subjectHash("imessage", "+1")).not.toBe(one);
  });

  it("refuses to run in production with no key, rather than use a known one", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "");
    expect(() => subjectHash("imessage", "+1")).toThrow("SUBJECT_HASH_KEY");
  });
});
