/**
 * What a memory tool lets out when its database fails. The framework logs what a tool
 * throws, and a driver's message holds the statement and every parameter, so this forces
 * that failure on the real tools and scans what escapes for the person's words.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { accessScopeForUser } from "@shared/identity/access-scope";

const said = "my door code is walnut-77 and I live at 12 Walnut Street";

const failure = vi.hoisted(() => () => {
  const driver = Object.assign(
    new Error('value too long for type character varying(255): "walnut-77"'),
    { code: "22001" }
  );
  return new Error(
    'Failed query: update user_profiles set notes = $1\nparams: "my door code is walnut-77"',
    { cause: driver }
  );
});

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/user-profile", () => ({
  readUserProfile: () => Promise.reject(failure()),
  patchUserProfile: () => Promise.reject(failure()),
}));
vi.mock("@db/services/memory-documents", () => ({
  readMemoryDocument: () => Promise.reject(failure()),
  writeMemoryDocument: () => Promise.reject(failure()),
}));

const { default: personalInfo } = await import("@agent/memory/personal_info");
const { postgresMemoryBackend } = await import("@agent/lib/memory-backend");

const person = {
  attributes: {
    workspaceId: accessScopeForUser("better-auth:user").workspaceId,
  },
  authenticator: "messaging",
  principalId: "better-auth:user",
  principalType: "user" as const,
};

function expectNothingLeaked(cause: unknown) {
  expect(cause).toMatchObject({ name: "ToolWorkError", code: "db.22001" });
  const everything = [
    String(cause),
    JSON.stringify(cause),
    cause instanceof Error ? (cause.stack ?? "") : "",
    cause instanceof Error ? String(cause.cause) : "",
  ].join("\n");
  expect(everything).not.toContain("walnut");
  expect(everything).not.toContain("params");
  expect(everything).not.toContain("user_profiles");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a memory tool whose database failed", () => {
  it("lets out a code from a profile write, and none of what it was writing", async () => {
    // SAFETY: the provider reads `session.auth` and asks the mode resolver for a mode.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The parts of a tools context this provider reads.
    const context = {
      abortSignal: new AbortController().signal,
      channel: { kind: "channel:eve", metadata: {} },
      memory: {
        scope: { key: "k", namespace: "n", value: "workspace" },
        slot: "personal_info",
      },
      session: { auth: { current: person, initiator: null }, id: "session" },
    } as never;
    const tools = await personalInfo.provider.tools(context);
    const update = tools?.update;
    if (!update?.execute) throw new Error("There is no update tool.");
    const escaped = await Promise.resolve(
      update.execute({ addressLine1: said }, context)
    ).catch((cause: unknown) => cause);
    expect(escaped).toBeInstanceOf(Error);
    expectNothingLeaked(escaped);
  });

  it("lets out a code from a memory document, read or written", async () => {
    const signal = new AbortController().signal;
    const read = await postgresMemoryBackend
      .read({ key: "k", signal })
      .catch((cause: unknown) => cause);
    expect(read).toBeInstanceOf(Error);
    expectNothingLeaked(read);
    const written = await postgresMemoryBackend
      .write({ key: "k", content: said, expectedVersion: null, signal })
      .catch((cause: unknown) => cause);
    expectNothingLeaked(written);
  });
});
