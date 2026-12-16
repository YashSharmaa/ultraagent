import { describe, expect, it } from "vitest";
import { decideClimb, ladderLimits, minutesSince } from "../ladder";
import {
  channelNamed,
  chatsNamedIn,
  decideLink,
  handOverIn,
  joinerShown,
  linkAskIn,
  pairCodeIn,
  pairingAnswerIn,
  pairingKey,
  pairingOfQuestionKey,
  pairingQuestionKey,
  pairStartPayload,
  readPairingKey,
  shownPairCode,
} from "../pairing";

describe("a pairing code (ID1, ID2)", () => {
  it("is read only when it is the whole message, with its word", () => {
    expect(pairCodeIn("PAIR 482 913")).toBe("482913");
    expect(pairCodeIn("pair 482913")).toBe("482913");
    expect(pairCodeIn("  PAIR-482-913. ")).toBe("482913");
    expect(pairCodeIn("/start PAIR-482913")).toBe("482913");
    expect(pairCodeIn("/start@agent_bot PAIR-482913")).toBe("482913");
    // Six digits alone are a PIN, an OTP or an amount as often as a code.
    expect(pairCodeIn("482913")).toBeUndefined();
    expect(pairCodeIn("LINK 482 913")).toBeUndefined();
    expect(pairCodeIn("my code is PAIR 482 913")).toBeUndefined();
    expect(pairCodeIn("PAIR 4829")).toBeUndefined();
  });

  it("is shown in groups of three and carried by a start link", () => {
    expect(shownPairCode("482913")).toBe("PAIR 482 913");
    expect(pairStartPayload("482913")).toBe("PAIR-482913");
    expect(pairCodeIn(`/start ${pairStartPayload("004213")}`)).toBe("004213");
  });

  it("keys its buttons and its question so a tap and a typed yes find it", () => {
    const id = "6f1c2b3a-0000-4000-8000-00000000abcd";
    expect(readPairingKey(pairingKey(id, "y"))).toEqual({ id, answer: "yes" });
    expect(readPairingKey(pairingKey(id, "n"))).toEqual({ id, answer: "no" });
    expect(readPairingKey("p:not-a-uuid:y")).toBeUndefined();
    expect(readPairingKey("t:6f1c2b3a:stop")).toBeUndefined();
    expect(pairingOfQuestionKey(pairingQuestionKey(id))).toBe(id);
    expect(pairingOfQuestionKey("pairing:nope:ask")).toBeUndefined();
    // A callback carries at most 64 bytes, with Telegram's `c:` in front.
    expect(`c:${pairingKey(id, "y")}`.length).toBeLessThanOrEqual(64);
  });
});

describe("their words, read at the door", () => {
  it("names each channel the ways people say it", () => {
    expect(channelNamed("iMessage")).toBe("imessage");
    expect(channelNamed("i message")).toBe("imessage");
    expect(channelNamed("Telegram")).toBe("telegram");
    expect(channelNamed("whatsapp")).toBe("whatsapp");
    expect(channelNamed("signal")).toBeUndefined();
  });

  it("reads a link and a move, whole messages only", () => {
    expect(linkAskIn("link my iMessage")).toEqual({
      kind: "link",
      channel: "imessage",
    });
    expect(linkAskIn("connect telegram too")).toEqual({
      kind: "link",
      channel: "telegram",
    });
    expect(linkAskIn("/link imessage")).toEqual({
      kind: "link",
      channel: "imessage",
    });
    expect(linkAskIn("can you link this chat to my telegram?")).toEqual({
      kind: "link",
      channel: "telegram",
    });
    expect(linkAskIn("move my telegram")).toEqual({
      kind: "move",
      channel: "telegram",
    });
    expect(linkAskIn("I'm moving to a new Telegram account")).toEqual({
      kind: "move",
      channel: "telegram",
    });
    expect(linkAskIn("move my iMessage to a new number")).toEqual({
      kind: "move",
      channel: "imessage",
    });
    // A sentence about linking something is a request for a model, not this.
    expect(linkAskIn("link me the telegram docs")).toBeUndefined();
    expect(
      linkAskIn("can you add a telegram bot to my group chat")
    ).toBeUndefined();
    expect(linkAskIn("link my calendar")).toBeUndefined();
  });

  it("reads asking whether we are on another chat app as asking for the way there (IMO8)", () => {
    for (const [words, channel] of [
      ["can I use you on iMessage?", "imessage"],
      ["Can I text you on iMessage instead?", "imessage"],
      ["can we chat on imessage", "imessage"],
      ["are you on iMessage?", "imessage"],
      ["are you on imessage too?", "imessage"],
      ["r u on imessage", "imessage"],
      ["do you work on iMessage?", "imessage"],
      ["can you be on my iMessage?", "imessage"],
      ["can you text me on iMessage?", "imessage"],
      ["how do I reach you on iMessage?", "imessage"],
      ["hey, are you available on iMessage as well?", "imessage"],
      ["can I use iMessage?", "imessage"],
      ["do you also work with WhatsApp?", "whatsapp"],
      ["can I reach you on Telegram?", "telegram"],
    ] as const) {
      expect([words, linkAskIn(words)]).toEqual([
        words,
        { kind: "link", channel },
      ]);
    }
  });

  it("never reads a question about something else there as that ask (IMO8)", () => {
    for (const words of [
      // A whole message only: a question with more in it is a model's to answer.
      "can I use iMessage to tell Priya I'm late?",
      "are you on imessage with Priya?",
      // Someone else reached there, or their messages, is not us reached there.
      "can you message Priya on iMessage?",
      "can you read my iMessages?",
      // "messages" and "iPhone" ask about other things as often as they name the app.
      "are you on my messages?",
      "do you work on iPhone?",
      "can I use you on my iphone?",
      // Saying where they are is not asking for us there.
      "I'm on iMessage",
      "is my mom on imessage?",
    ]) {
      expect([words, linkAskIn(words)]).toEqual([words, undefined]);
    }
  });

  it("finds the chats a change to a link offer names plainly, and nothing it only hints at (IMO5)", () => {
    expect(
      [
        "no, WhatsApp instead",
        "yes but on whats app",
        "yes, my iMessage on the iPad",
        "link it to this telegram",
        "imessage, not whatsapp",
        "yes, from my other phone",
        "yes, on my messages",
        "sure, my iphone",
      ].map(chatsNamedIn)
    ).toEqual([
      ["whatsapp"],
      ["whatsapp"],
      ["imessage"],
      ["telegram"],
      ["imessage", "whatsapp"],
      [],
      [],
      [],
    ]);
  });

  it("reads a yes or a no to the question, and nothing else", () => {
    expect(pairingAnswerIn("yes")).toBe("yes");
    expect(pairingAnswerIn("Link them")).toBe("yes");
    expect(pairingAnswerIn("1")).toBe("yes");
    expect(pairingAnswerIn("move it")).toBe("yes");
    expect(pairingAnswerIn("no")).toBe("no");
    expect(pairingAnswerIn("2")).toBe("no");
    expect(pairingAnswerIn("that wasn't me")).toBe("no");
    expect(pairingAnswerIn("yes please book it")).toBeUndefined();
    expect(pairingAnswerIn("what is this")).toBeUndefined();
  });

  it("reads handing one errand to another chat by its number", () => {
    expect(handOverIn("move #2 to iMessage")).toEqual({
      handle: 2,
      channel: "imessage",
    });
    expect(handOverIn("#3 to telegram")).toEqual({
      handle: 3,
      channel: "telegram",
    });
    expect(handOverIn("carry on #12 in imessage")).toEqual({
      handle: 12,
      channel: "imessage",
    });
    expect(handOverIn("send #4 over to my telegram")).toEqual({
      handle: 4,
      channel: "telegram",
    });
    expect(handOverIn("move the meeting to friday")).toBeUndefined();
    expect(handOverIn("move #2 to friday")).toBeUndefined();
  });
});

describe("what may be linked (ID3, ID4)", () => {
  const home = {
    channel: "telegram",
    externalId: "7001",
    userId: "home-user",
    market: "us",
  };
  const joiner = {
    channel: "imessage",
    externalId: "+12025550124",
    userId: "new-user",
    market: "us",
  };
  const homeIdentities = [{ channel: "telegram", externalId: "7001" }];

  it("links a new channel with nothing of its own", () => {
    expect(
      decideLink({
        home,
        joiner,
        forChannel: "imessage",
        homeIdentities,
        joinerHoldsOwn: false,
      })
    ).toEqual({ outcome: "link" });
  });

  it("never mixes markets, never merges a chat that holds things, and checks the channel", () => {
    expect(
      decideLink({
        home,
        joiner: { ...joiner, market: "in" },
        forChannel: "imessage",
        homeIdentities,
        joinerHoldsOwn: false,
      })
    ).toEqual({ outcome: "refuse", reason: "other_market" });
    expect(
      decideLink({
        home,
        joiner,
        forChannel: "imessage",
        homeIdentities,
        joinerHoldsOwn: true,
      })
    ).toEqual({ outcome: "refuse", reason: "holds_own" });
    expect(
      decideLink({
        home,
        joiner,
        forChannel: "whatsapp",
        homeIdentities,
        joinerHoldsOwn: false,
      })
    ).toEqual({ outcome: "refuse", reason: "wrong_channel" });
    expect(
      decideLink({
        home,
        joiner: home,
        forChannel: "telegram",
        homeIdentities,
        joinerHoldsOwn: false,
      })
    ).toEqual({ outcome: "refuse", reason: "same_identity" });
    expect(
      decideLink({
        home,
        joiner: { ...joiner, userId: home.userId },
        forChannel: "imessage",
        homeIdentities,
        joinerHoldsOwn: false,
      })
    ).toEqual({ outcome: "refuse", reason: "already_one" });
  });

  it("makes a new account on a channel they have a move that closes the old one (AS-03)", () => {
    expect(
      decideLink({
        home,
        joiner: {
          channel: "telegram",
          externalId: "9002",
          userId: "new-user",
          market: "us",
        },
        forChannel: "telegram",
        homeIdentities,
        joinerHoldsOwn: false,
      })
    ).toEqual({ outcome: "move", replaces: { externalId: "7001" } });
  });

  it("names the joiner with enough to recognise it and no more", () => {
    expect(joinerShown("imessage", "+12025550124")).toBe("+1 •••• 0124");
    expect(joinerShown("imessage", "+919876543210")).toBe("+91 •••• 3210");
    expect(joinerShown("imessage", "someone@icloud.example")).toBe(
      "so•••@icloud.example"
    );
    expect(joinerShown("telegram", "123456789")).toBe("account ending 6789");
  });
});

describe("the urgent ladder (ID7)", () => {
  const sentAt = 1_000_000;
  const routes = [
    { conversationId: "old", channel: "imessage", lastInboundAt: 10 },
    { conversationId: "recent", channel: "whatsapp", lastInboundAt: 900 },
    { conversationId: "same", channel: "telegram", lastInboundAt: 999 },
  ];
  const at = (minutes: number) => sentAt + minutes * 60_000;

  it("waits its ten minutes, then climbs once to the chat they used last", () => {
    expect(
      decideClimb({
        sentAt,
        now: at(5),
        answeredSince: false,
        seen: false,
        fromChannel: "telegram",
        routes,
      })
    ).toEqual({ action: "wait", until: sentAt + ladderLimits.climbAfterMs });
    expect(
      decideClimb({
        sentAt,
        now: at(11),
        answeredSince: false,
        seen: false,
        fromChannel: "telegram",
        routes,
      })
    ).toEqual({ action: "climb", to: routes[1] });
  });

  it("settles where they saw it, answered, have nowhere else, or it is old news", () => {
    const base = {
      sentAt,
      now: at(11),
      fromChannel: "telegram",
      routes,
    } as const;
    expect(decideClimb({ ...base, answeredSince: true, seen: false })).toEqual({
      action: "settle",
      reason: "answered",
    });
    expect(decideClimb({ ...base, answeredSince: false, seen: true })).toEqual({
      action: "settle",
      reason: "seen",
    });
    expect(
      decideClimb({
        ...base,
        answeredSince: false,
        seen: false,
        routes: [routes[2] ?? routes[0]].filter((route) => route !== undefined),
      })
    ).toEqual({ action: "settle", reason: "no_route" });
    expect(
      decideClimb({
        ...base,
        now: at(200),
        answeredSince: false,
        seen: false,
      })
    ).toEqual({ action: "settle", reason: "too_late" });
    expect(minutesSince(sentAt, at(10.4))).toBe(10);
    expect(minutesSince(sentAt, sentAt)).toBe(1);
  });
});
