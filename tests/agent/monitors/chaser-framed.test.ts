/**
 * Finding 58 (cold audit, 2026-11-18): a chaser went to the other person as their bare words,
 * while every other mail to someone who is not the person says who it is from the first time
 * (`asThirdPartyMessage`). It now goes framed the same way, after their [Send].
 *
 * The last fence reads what they asked to keep out before it goes (SAF33): someone who ruled
 * nothing out has no terms, and their chaser goes; terms that cannot be read hold it (SAF59).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";

interface State {
  sent: { body: string }[];
  claimed: number;
  /** What they asked to keep out, as their profile's column reads: none, or a read that fails. */
  terms: "none" | "unread";
}
const state = vi.hoisted((): State => ({
  sent: [],
  claimed: 0,
  terms: "none",
}));

/** The mail a gated send is handed, as far as this test reads it. */
interface Sent {
  readonly mail: { readonly body: string };
}
interface Gated {
  readonly mail: { readonly send: (request: Sent) => Promise<{ id: string }> };
}

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }), latest: { plane } },
      stackFor: () => ({}),
    },
  };
});
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/cases", () => ({
  listThirdPartyContacts: async () => [],
  claimThirdPartyContact: async () => {
    state.claimed += 1;
  },
}));
vi.mock("@db/services/user-profile", () => ({
  readUserProfile: async () => ({ firstName: "Asha" }),
  readKeepOut: async () => {
    if (state.terms === "unread")
      throw new Error("The column no longer reads.");
    return [];
  },
}));
vi.mock("@db/services/forgetting", () => ({
  ownIdentifiersOf: async () => ({ phones: [], emails: [] }),
}));
vi.mock("@agent/lib/audit/sends", () => ({
  sendOnRecord: async (input: { send: () => Promise<{ id: string }> }) =>
    input.send(),
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  onConnectedAccount: async (input: {
    execute: (
      gated: Gated,
      access: { accessToken: string },
      ctl: Ctl
    ) => Promise<{ id: string }>;
  }) =>
    input.execute(
      {
        mail: {
          send: async (request) => {
            state.sent.push({ body: request.mail.body });
            return { id: "m1" };
          },
        },
      },
      { accessToken: "x" },
      { market: "us", signal: new AbortController().signal }
    ),
}));

const { sendChaser } = await import("@agent/lib/monitors/chase");
const { KeptOutUnreadError } = await import("@agent/lib/messaging/keep-out");

/** A chaser on their [Send], to someone else, as the monitor's own code sends it. */
const chase = () =>
  sendChaser({
    // SAFETY: a chaser reads only the monitor's id, market and owner, and the target's thread.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fields it reads.
    monitor: {
      id: "monitor-1",
      market: "us",
      createdByUserId: "better-auth:user-1",
    } as never,
    // SAFETY: as above, the thread and the chase it answers.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fields it reads.
    target: {
      threadId: "thread-1",
      chase: { subject: "Invoice", inReplyTo: "<m@x>" },
    } as never,
    words: "Just checking in on the invoice from last week.",
    to: "ap@contoso.example",
    subject: "a".repeat(32),
    channel: "telegram",
    traceId: undefined,
  });

beforeEach(() => {
  state.sent = [];
  state.claimed = 0;
  state.terms = "none";
});

describe("a chaser to someone else", () => {
  it("says who it is from the first time, and counts them as told once it went", async () => {
    await chase();
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]?.body).toContain(
      "Just checking in on the invoice from last week."
    );
    expect(state.sent[0]?.body).toContain("Asha");
    expect(state.claimed).toBe(1);
  });

  it("is held, and nobody counted as told, where what they asked to keep out cannot be read (SAF33, SAF59)", async () => {
    state.terms = "unread";
    await expect(chase()).rejects.toBeInstanceOf(KeptOutUnreadError);
    expect(state.sent).toEqual([]);
    expect(state.claimed).toBe(0);
  });
});
