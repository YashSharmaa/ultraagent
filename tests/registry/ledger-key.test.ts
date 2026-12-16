/**
 * The ledger at the model's door keys its digests under a secret of its own (the convergence cold
 * check on batch 7b, H7; decision PRG266 made true). On a live host SUBJECT_HASH_KEY is the
 * repository's development constant, carried so every row still opens (AH10), so a ledger key
 * derived from it was a key anyone with the source could recompute: every digest was unkeyed in
 * effect, and a guess at a person's paragraph could be checked against a row. The ledger's key is
 * SESSION_WORDS_KEY's alone now, required in production, and refused there when it is short, of
 * few characters, a constant of this repository or another key the deployment holds; outside
 * production a development constant stands in, and never the subject key's.
 *
 * Brought in from the cold check's probe (`tests/cold3/ledger-key-probe.test.ts`), each finding a
 * fixed expectation: a production ledger key derived from SUBJECT_HASH_KEY, recomputable from the
 * repository constant, and a one-character key the boot check accepted.
 */
import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  developmentSubjectKey,
  purposeKeyOf,
  sessionLedgerKey,
  sessionWordsKeyProblem,
  subjectHash,
} from "@shared/identity/subject-hash";
import { deploymentEnvIssues } from "@shared/environment/deployment";
import { sessionWordsDigest } from "@core/ports/session-words";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** 32 bytes as hex, of many characters: what the deploy kit makes. */
const strongHex =
  "3c9a51f07be24d8816af0c3e95d27b4a61e8f2034bd9c57a0e16f3a8d24c9b75";
/** Another one, for a second key. */
const otherHex =
  "a07e3d5c91b24f6e8d0c17a9b35e62f4c8d1e0b7a6f94c25d3e81b07f6a2c95d";

const ledgerPurpose = "registry.session-ledger";

/** What the ledger key is: HMAC-SHA-256 of the purpose under SESSION_WORDS_KEY's bytes alone. */
const expectedKey = (hex: string) =>
  createHmac("sha256", Buffer.from(hex, "hex")).update(ledgerPurpose).digest();

/** A production deployment's every other need, so only the ledger key is in question. */
const deployment = (changes: Readonly<Record<string, string | undefined>>) => {
  const values = new Map(
    Object.entries({
      DATABASE_URL: "postgresql://agent:secret@postgres:5432/agent",
      BETTER_AUTH_URL: "https://agent.example",
      BETTER_AUTH_SECRET: "b".repeat(40),
      SECRET_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      SUBJECT_HASH_KEY: developmentSubjectKey,
      SESSION_WORDS_KEY: strongHex,
      MESSAGING_SWEEP_SECRET: "c".repeat(64),
      WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS: "30",
      EVE_TELEMETRY_DISABLED: "1",
      ...changes,
    })
  );
  return deploymentEnvIssues((name) => values.get(name));
};

/** The development audit master key as deploy/au-host/env-layer.ts carries it: base64 of its SHA-256. */
const carriedAuditKey = createHash("sha256")
  .update("development-only-audit-master-key")
  .digest("base64");

describe("the ledger's key", () => {
  it("is HMAC-SHA-256 under SESSION_WORDS_KEY's own bytes, whatever SUBJECT_HASH_KEY is", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_WORDS_KEY", strongHex);
    vi.stubEnv("SUBJECT_HASH_KEY", developmentSubjectKey);
    const first = Buffer.from(sessionLedgerKey());
    expect(first.equals(expectedKey(strongHex))).toBe(true);
    expect(first).toHaveLength(32);
    // The subject key takes no part: another one leaves the ledger's key as it was.
    vi.stubEnv("SUBJECT_HASH_KEY", "k".repeat(64));
    expect(Buffer.from(sessionLedgerKey()).equals(first)).toBe(true);
    // Nor is it the subject key's purpose key, which it was as PRG266 was first built.
    expect(first.equals(purposeKeyOf(ledgerPurpose))).toBe(false);
  });

  it("takes base64 of 32 bytes as well as hex", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(
      "SESSION_WORDS_KEY",
      Buffer.from(otherHex, "hex").toString("base64")
    );
    vi.stubEnv("SUBJECT_HASH_KEY", developmentSubjectKey);
    expect(Buffer.from(sessionLedgerKey()).equals(expectedKey(otherHex))).toBe(
      true
    );
  });

  it("throws in production when SESSION_WORDS_KEY is unset, empty or blank, the subject key set or not", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "k".repeat(64));
    for (const value of [undefined, "", "   ", "\t"]) {
      vi.stubEnv("SESSION_WORDS_KEY", value);
      expect(() => sessionLedgerKey()).toThrow("SESSION_WORDS_KEY");
    }
    // An unknown NODE_ENV is production too.
    vi.stubEnv("NODE_ENV", "staging");
    vi.stubEnv("SESSION_WORDS_KEY", undefined);
    expect(() => sessionLedgerKey()).toThrow("SESSION_WORDS_KEY");
  });

  it("cannot be recomputed from the repository's constant on a host that carries the development subject key (FINDING H7)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", developmentSubjectKey);
    vi.stubEnv("SESSION_WORDS_KEY", strongHex);
    // What anyone holding the source could compute before: the constant's purpose key.
    const fromConstant = createHmac("sha256", developmentSubjectKey)
      .update(ledgerPurpose)
      .digest();
    const guess = "Meera is allergic to peanuts.";
    const recomputed = `swk-${createHmac("sha256", fromConstant)
      .update(guess, "utf8")
      .digest("hex")}`;
    expect(sessionWordsDigest(sessionLedgerKey(), guess)).not.toBe(recomputed);
  });

  it("refuses a one-character key in production, and so does the boot check (FINDING)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", developmentSubjectKey);
    vi.stubEnv("SESSION_WORDS_KEY", "a");
    expect(() => sessionLedgerKey()).toThrow("SESSION_WORDS_KEY");
    const issues = deployment({ SESSION_WORDS_KEY: "a" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("SESSION_WORDS_KEY");
  });

  it("is required by the boot check, which takes a strong one", () => {
    expect(deployment({})).toEqual([]);
    expect(deployment({ SESSION_WORDS_KEY: undefined })).toEqual([
      "SESSION_WORDS_KEY must be set in production. See .env.example.",
    ]);
  });

  it.each([
    ["63 hex characters", strongHex.slice(0, 63)],
    [
      "base64 of 31 bytes",
      Buffer.from(strongHex, "hex").subarray(1).toString("base64"),
    ],
    ["one character repeated", "a".repeat(64)],
    ["two characters repeated", "ab".repeat(32)],
    ["a few characters repeated", "0123".repeat(16)],
    [
      "words",
      "this-is-not-a-random-key-at-all-it-is-words-and-more-words-here",
    ],
    ["the development subject key", developmentSubjectKey],
    ["the development ledger key", "development-only-session-words-key"],
    ["the development audit key as the host carries it", carriedAuditKey],
  ])("refuses %s, at boot and where the key is read", (_, value) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", developmentSubjectKey);
    vi.stubEnv("SESSION_WORDS_KEY", value);
    expect(() => sessionLedgerKey()).toThrow("SESSION_WORDS_KEY");
    const issues = deployment({ SESSION_WORDS_KEY: value });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("SESSION_WORDS_KEY");
  });

  it.each([
    "SUBJECT_HASH_KEY",
    "BETTER_AUTH_SECRET",
    "MESSAGING_SWEEP_SECRET",
    "SECRET_ENCRYPTION_KEY",
    "AUDIT_MASTER_KEY",
  ])(
    "refuses the same value as %s, written alike or in another encoding",
    (name) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("SUBJECT_HASH_KEY", "k".repeat(64));
      vi.stubEnv(name, strongHex);
      vi.stubEnv("SESSION_WORDS_KEY", strongHex);
      expect(() => sessionLedgerKey()).toThrow("SESSION_WORDS_KEY");
      /** What the boot check says of the ledger's key, beside whatever it says of the other one. */
      const ledgerIssues = (value: string) =>
        deployment({ [name]: value }).filter((issue) =>
          issue.startsWith("SESSION_WORDS_KEY")
        );
      expect(ledgerIssues(strongHex)).toEqual([
        expect.stringContaining("another key this deployment holds"),
      ]);
      // The same 32 bytes as base64 beside it are the same key.
      const asBase64 = Buffer.from(strongHex, "hex").toString("base64");
      vi.stubEnv(name, asBase64);
      expect(() => sessionLedgerKey()).toThrow("SESSION_WORDS_KEY");
      expect(ledgerIssues(asBase64)).toEqual([
        expect.stringContaining(`another key this deployment holds (${name})`),
      ]);
      expect(
        sessionWordsKeyProblem(strongHex, (asked) =>
          asked === name ? asBase64 : undefined
        )
      ).toContain("another key");
    }
  );

  it("falls back to a development constant of its own outside production, never the subject key's", () => {
    for (const environment of ["development", "test"]) {
      vi.stubEnv("NODE_ENV", environment);
      vi.stubEnv("SESSION_WORDS_KEY", "");
      vi.stubEnv("SUBJECT_HASH_KEY", "");
      const key = Buffer.from(sessionLedgerKey());
      expect(
        key.equals(
          createHmac("sha256", "development-only-session-words-key")
            .update(ledgerPurpose)
            .digest()
        )
      ).toBe(true);
      expect(key.equals(purposeKeyOf(ledgerPurpose))).toBe(false);
    }
  });

  it("no purpose label can equal a subject hash's message (each holds a colon, no label does)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUBJECT_HASH_KEY", "k".repeat(64));
    const labels = [
      "usage-v1",
      "app-owner",
      "moment-follow-up-key",
      "operator-console-founder-v1",
    ];
    expect(labels.every((label) => !label.includes(":"))).toBe(true);
    const keys = labels.map((label) => purposeKeyOf(label).toString("hex"));
    expect(new Set(keys).size).toBe(labels.length);
    const hash = subjectHash("usage-v1", "");
    expect(keys.some((key) => key.startsWith(hash))).toBe(false);
  });
});
