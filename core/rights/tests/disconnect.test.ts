import { describe, expect, it } from "vitest";
import { rightsCopySchema } from "../copy";
import {
  deletedStores,
  disconnectReceiptLines,
  isDisconnectStore,
  receiptCounts,
} from "../disconnect";
import type { DisconnectReceipt } from "../disconnect";
import {
  incognitoEndLine,
  incognitoLapsed,
  incognitoLimits,
} from "../incognito";

const copy = rightsCopySchema.parse({});
const hour = 3_600_000;

const receipt: DisconnectReceipt = {
  provider: "Google",
  connected: true,
  deleted: [
    { store: "grant", count: 1 },
    { store: "inbox_cards", count: 2 },
    { store: "watches", count: 1 },
    { store: "watches", count: 2 },
    { store: "sessions", count: 1 },
  ],
  vendor: "revoked",
  held: false,
  incomplete: [],
};

describe("a disconnect's receipt", () => {
  it("names each store that held something, with its count, the grant left to the first line", () => {
    expect(deletedStores(copy, receipt)).toEqual([
      "2 cards of your inbox or deals",
      "3 watches on your mail or calendar",
      "what the AI held of our chats",
    ]);
    expect(receiptCounts(receipt)).toEqual({
      grant: 1,
      inbox_cards: 2,
      watches: 3,
      sessions: 1,
    });
  });

  it("says a partial deletion as partial, and a hold as a hold", () => {
    const partial = disconnectReceiptLines({
      copy,
      receipt: { ...receipt, incomplete: ["filed_mail", "work"] },
      vendorLine: "first",
    });
    expect(partial[1]).toContain(
      "I couldn't finish deleting trips, bills or deliveries I'd filed from your inbox and jobs that read it, with what they found"
    );
    const held = disconnectReceiptLines({
      copy,
      receipt: { ...receipt, held: true },
      vendorLine: "first",
    });
    expect(held[1]).toBe(
      "A legal hold keeps what came from Google for now, so only my access went. It's deleted when the hold ends."
    );
    const nothing = disconnectReceiptLines({
      copy,
      receipt: { ...receipt, deleted: [{ store: "grant", count: 1 }] },
      vendorLine: "first",
    });
    expect(nothing[1]).toBe("Nothing else from Google was kept here.");
  });

  it("knows its own stores and nothing else", () => {
    expect(isDisconnectStore("work")).toBe(true);
    expect(isDisconnectStore("memory")).toBe(false);
  });
});

describe("incognito", () => {
  it("ends a day after their last message, from its start when there is none", () => {
    const now = Date.now();
    const day = incognitoLimits.quietHours * hour;
    expect(
      incognitoLapsed({ startedAt: now - day, lastMessageAt: undefined, now })
    ).toBe(true);
    expect(
      incognitoLapsed({
        startedAt: now - day + 1,
        lastMessageAt: undefined,
        now,
      })
    ).toBe(false);
    expect(
      incognitoLapsed({
        startedAt: now - 2 * day,
        lastMessageAt: now - hour,
        now,
      })
    ).toBe(false);
  });

  it("says what its end deleted, or that nothing was kept", () => {
    expect(incognitoEndLine(copy, { messages: 4, session: 1, made: 0 })).toBe(
      "Incognito is off, and everything from it is deleted: 4 messages and what the AI held of them. From now on I remember as usual."
    );
    expect(incognitoEndLine(copy, {})).toBe(copy.incognitoOffNothing);
  });
});
