import { describe, expect, it, vi } from "vitest";
import {
  inGroupChat,
  messagingAuth,
  turnAttributes,
} from "@agent/lib/messaging/attributes";

vi.mock("@compose/production", () => ({ productionComposition: {} }));

const { resolveTurnRouting } = await import("@agent/lib/turn-routing");

const person = messagingAuth({
  userId: "user-1",
  channel: "simulator",
  conversationId: "conversation-1",
  conversation: { channel: "simulator", conversationId: "thread-1" },
  market: "us",
  route: "chat",
  turnKey: "turn-1",
  inboundId: 41n,
  subjectHash: "abc123",
});

const runtime = {
  attributes: {},
  authenticator: "runtime",
  principalId: "runtime",
  principalType: "service",
};

describe("what a turn knows about itself", () => {
  it("round-trips through the attributes, which hold strings only", () => {
    expect(turnAttributes({ current: person, initiator: person })).toEqual({
      channel: "simulator",
      conversationId: "conversation-1",
      conversation: {
        channel: "simulator",
        conversationId: "thread-1",
        deliveryHint: undefined,
      },
      market: "us",
      route: "chat",
      turnKey: "turn-1",
      inboundId: 41n,
      subjectHash: "abc123",
      spend: "ok",
      crisis: false,
      dangerRead: false,
      personaOff: false,
      depth: false,
      wordsToSend: false,
      typingHeld: false,
      // A direct chat. A group's turn says so, and holds a group's tools (decision GR4).
      inGroup: false,
      // No mode, no hold, and nothing to cut from a goodbye (the EQ round, section 2.2).
      eqMode: undefined,
      eqAsks: true,
      warmthHeld: false,
      // No reaction of ours on their message yet, so a celebration may carry an emoji (EQ79).
      reacted: false,
      // Not an incognito turn, so a reply still in flight when incognito ends is not dropped (F48).
      incognito: false,
      // Nothing proved the turn light and they asked for no GIF: missing is no (PSA3, PSV11).
      light: false,
      gifAsked: false,
    });
  });

  it("carries the light proof and an asked GIF, and reads anything else as no (PSA3)", () => {
    const carried = messagingAuth({
      userId: "user-1",
      channel: "simulator",
      conversationId: "conversation-1",
      conversation: { channel: "simulator", conversationId: "thread-1" },
      market: "us",
      route: "tools",
      turnKey: "turn-1",
      inboundId: 41n,
      subjectHash: "abc123",
      lightRead: true,
      gifAsked: true,
    });
    expect(carried.attributes.read).toBe("light");
    expect(carried.attributes.gif).toBe("asked");
    expect(turnAttributes({ current: carried, initiator: null })).toMatchObject(
      { light: true, gifAsked: true }
    );
    const odd = {
      ...carried,
      attributes: { ...carried.attributes, read: "heavy", gif: "maybe" },
    };
    expect(turnAttributes({ current: odd, initiator: null })).toMatchObject({
      light: false,
      gifAsked: false,
    });
  });

  it("carries the reply's shape as a closed code, held on a crisis turn (EQ3, S1)", () => {
    for (const eqMode of ["held", "farewell", "celebrate", "plain"] as const) {
      const withMode = messagingAuth({
        userId: "user-1",
        channel: "simulator",
        conversationId: "conversation-1",
        conversation: { channel: "simulator", conversationId: "thread-1" },
        market: "us",
        route: "chat",
        turnKey: "turn-1",
        inboundId: 41n,
        subjectHash: "abc123",
        eqMode,
        eqAsks: false,
        warmthHeld: true,
        reacted: true,
      });
      expect(withMode.attributes.eqMode).toBe(eqMode);
      expect(
        turnAttributes({ current: withMode, initiator: withMode })
      ).toMatchObject({
        eqMode,
        eqAsks: false,
        warmthHeld: true,
        reacted: true,
      });
    }
    // Strings only: none is empty, and a code off the list is no turn of ours.
    expect(person.attributes.eqMode).toBe("");
    const forged = {
      ...person,
      attributes: { ...person.attributes, eqMode: "sad" },
    };
    expect(
      turnAttributes({ current: forged, initiator: forged })
    ).toBeUndefined();
  });

  it("says when a turn is in a group, and a worker under it is too", () => {
    const grouped = messagingAuth({
      userId: "user-1",
      channel: "simulator",
      conversationId: "conversation-1",
      conversation: { channel: "simulator", conversationId: "group-1" },
      market: "us",
      route: "chat",
      turnKey: "turn-1",
      inboundId: 41n,
      subjectHash: "abc123",
      inGroup: true,
    });
    expect(
      turnAttributes({ current: grouped, initiator: grouped })?.inGroup
    ).toBe(true);
    expect(inGroupChat({ current: runtime, initiator: grouped })).toBe(true);
    expect(inGroupChat({ current: person, initiator: person })).toBe(false);
  });

  it("carries its trace and where its spend stands, and a turn before them has neither", () => {
    const traced = messagingAuth({
      userId: "user-1",
      channel: "simulator",
      conversationId: "conversation-1",
      conversation: { channel: "simulator", conversationId: "thread-1" },
      market: "us",
      route: "chat",
      turnKey: "turn-1",
      inboundId: 41n,
      subjectHash: "abc123",
      traceId: "a".repeat(32),
      spend: "degrade",
    });
    expect(traced.attributes.traceId).toBe("a".repeat(32));
    const read = turnAttributes({ current: traced, initiator: traced });
    expect(read?.traceId).toBe("a".repeat(32));
    expect(read?.spend).toBe("degrade");
    expect(
      turnAttributes({ current: person, initiator: person })?.traceId
    ).toBeUndefined();
  });

  it("finds the person behind a worker, which runs as the runtime", () => {
    expect(
      turnAttributes({ current: runtime, initiator: person })?.market
    ).toBe("us");
  });

  it("is nothing at all for a session no person on this channel started", () => {
    expect(
      turnAttributes({ current: runtime, initiator: runtime })
    ).toBeUndefined();
    expect(turnAttributes({ current: null, initiator: null })).toBeUndefined();
  });

  it("does not trust attributes that fail to parse", () => {
    const forged = {
      ...person,
      attributes: { ...person.attributes, inboundId: "not-a-number" },
    };
    expect(
      turnAttributes({ current: forged, initiator: null })
    ).toBeUndefined();
  });
});

describe("the market a worker runs in", () => {
  it("is the market of the turn that started it, in production too", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(
        resolveTurnRouting({ current: runtime, initiator: person })
      ).resolves.toMatchObject({ market: "us", asDeployment: false });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a turn under a crisis pause off tools, on a re-run as well", async () => {
    const paused = messagingAuth({
      userId: "user-1",
      channel: "simulator",
      conversationId: "conversation-1",
      conversation: { channel: "simulator", conversationId: "thread-1" },
      market: "us",
      route: "tools",
      turnKey: "turn-1",
      inboundId: 41n,
      subjectHash: "abc123",
      crisis: true,
    });
    await expect(
      resolveTurnRouting({ current: paused, initiator: paused })
    ).resolves.toMatchObject({ route: "reply", toolsRoute: "reply" });
  });

  it("is refused in production when nothing says which market", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(
        resolveTurnRouting({ current: runtime, initiator: runtime })
      ).rejects.toThrow("no market");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
