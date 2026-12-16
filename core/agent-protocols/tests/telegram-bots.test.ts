/**
 * Bots on the chat channel as peers, the pure half (AGR-s3-1): a bot's username as Telegram
 * allows it, the sender it is kept as, how a chat names it, whether a yes names it, and a bot's
 * message read as a handle and words, or nothing.
 */
import { describe, expect, it } from "vitest";
import { peerDomainOf } from "@core/ports/agent-peers";
import {
  botOfPeer,
  botPeerOf,
  botUsernameOf,
  namesPeer,
  peerLabelOf,
  readBotMessage,
} from "../telegram-bots";

const handle = "AbCdEfGhIjKlMnOpQrStUv";

describe("a bot's username", () => {
  it("is read with or without its @ or link, in lower case, and only a bot's", () => {
    expect(botUsernameOf("@Acme_Scheduler_Bot")).toBe("acme_scheduler_bot");
    expect(botUsernameOf("https://t.me/acmebot")).toBe("acmebot");
    for (const raw of [
      "acme",
      "@acme_helper",
      "abot",
      "1acmebot",
      "acme.bot",
      `${"a".repeat(31)}bot`,
    ]) {
      expect(botUsernameOf(raw), `${raw} is no bot`).toBe(undefined);
    }
  });

  it("is kept as a sender of its own, never an agent's origin", () => {
    expect(botPeerOf("acmebot")).toBe("tg-bot://acmebot");
    expect(botOfPeer("tg-bot://acmebot")).toBe("acmebot");
    expect(botOfPeer("https://acmebot.example")).toBe(undefined);
    expect(peerLabelOf("tg-bot://acmebot")).toBe(
      "@acmebot (a bot on Telegram)"
    );
    expect(peerLabelOf("https://agents.peer.example")).toBe(
      "agents.peer.example"
    );
  });

  it("is named by a yes only as itself: a bot by its username, an agent by its host", () => {
    expect(namesPeer("@AcmeBot", "tg-bot://acmebot", peerDomainOf)).toBe(true);
    expect(
      namesPeer(
        "@acmebot (a bot on Telegram)",
        "tg-bot://acmebot",
        peerDomainOf
      )
    ).toBe(true);
    expect(namesPeer("@otherbot", "tg-bot://acmebot", peerDomainOf)).toBe(
      false
    );
    expect(namesPeer("acmebot.example", "tg-bot://acmebot", peerDomainOf)).toBe(
      false
    );
    expect(
      namesPeer(
        "agents.peer.example",
        "https://agents.peer.example",
        peerDomainOf
      )
    ).toBe(true);
    expect(
      namesPeer("@acmebot", "https://agents.peer.example", peerDomainOf)
    ).toBe(false);
  });
});

describe("a bot's message", () => {
  it("names a handle first, alone or as the end of their address, then its words", () => {
    expect(readBotMessage(`${handle} Thursday at 3?`, 2000)).toEqual({
      handle,
      words: "Thursday at 3?",
    });
    expect(
      readBotMessage(
        `https://app.example/a2a/v1/u/${handle}\nThursday at 3?`,
        2000
      )
    ).toEqual({ handle, words: "Thursday at 3?" });
  });

  it("is nothing without a handle, without words, too long, or at an address that is not one", () => {
    for (const text of [
      "Thursday at 3?",
      handle,
      `${handle}   `,
      `${handle.slice(1)} Thursday?`,
      `http://app.example/a2a/v1/u/${handle} Thursday?`,
      `https://app.example/a2a/v2/u/${handle} Thursday?`,
      `x${handle} Thursday?`,
    ]) {
      expect(readBotMessage(text, 2000), `${text} names nobody`).toBe(
        undefined
      );
    }
    expect(readBotMessage(`${handle} ${"a".repeat(21)}`, 20)).toBe(undefined);
  });
});
