import { describe, expect, it } from "vitest";
import { deploymentEnvIssues } from "./deployment";

const good = new Map([
  ["DATABASE_URL", "postgresql://agent:secret@postgres:5432/agent"],
  ["BETTER_AUTH_URL", "https://agent.example"],
  ["BETTER_AUTH_SECRET", "a".repeat(32)],
  ["SECRET_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64")],
  ["SUBJECT_HASH_KEY", "a-key"],
  // The ledger's own key, as the deploy kit makes one: 32 random bytes as hex.
  [
    "SESSION_WORDS_KEY",
    "3c9a51f07be24d8816af0c3e95d27b4a61e8f2034bd9c57a0e16f3a8d24c9b75",
  ],
  ["MESSAGING_SWEEP_SECRET", "b".repeat(32)],
  ["WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "30"],
  ["EVE_TELEMETRY_DISABLED", "1"],
]);

const issuesWith = (changes: Readonly<Record<string, string | undefined>>) =>
  deploymentEnvIssues((name) =>
    name in changes ? changes[name] : good.get(name)
  );

describe("what a production server needs", () => {
  it("has nothing to say when it has it all", () => {
    expect(issuesWith({})).toEqual([]);
  });

  it.each([...good.keys()])("will not start without %s", (name) => {
    const issues = issuesWith({ [name]: undefined });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(name);
  });

  it.each([
    ["BETTER_AUTH_URL", "http://agent.example", "https"],
    ["BETTER_AUTH_URL", "agent.example", "full address"],
    ["BETTER_AUTH_SECRET", "short", "32 characters"],
    ["SECRET_ENCRYPTION_KEY", "c2hvcnQ=", "32 random bytes"],
    ["SESSION_WORDS_KEY", "a", "32 or more random bytes"],
    ["SESSION_WORDS_KEY", "development-only-session-words-key", "constant"],
    ["WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS", "soon", "whole number"],
    ["EVE_TELEMETRY_DISABLED", "0", "has to be 1"],
  ])("will not take %s=%s", (name, value, why) => {
    const issues = issuesWith({ [name]: value });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(why);
  });

  it("takes plain http only from a machine testing itself", () => {
    expect(issuesWith({ BETTER_AUTH_URL: "http://127.0.0.1:3000" })).toEqual(
      []
    );
  });

  it("does not run on Vercel, whatever else is set, and says where the reasons are", () => {
    const issues = issuesWith({ VERCEL: "1" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("docs/deployment.md");
  });
});
