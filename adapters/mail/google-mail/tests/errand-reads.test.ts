/**
 * An errand watch's reads on the wire (ae-r1): the search asks the reply headers only where a
 * watch asks, and never reads again an id it judged (AE8); the sent mail's real Message-ID is read
 * back (critic medium 12); the history read takes every label but their own sent mail and drafts,
 * spam included (low 19), follows its pages, and reads a counter too old as expired. A fake Gmail
 * answers; every address and id is made up, and nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { mailGoogleDefinition } from "../definition";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };
const access = { accessToken: "ya29.errand-fake" };

function portWith(fetch: typeof globalThis.fetch) {
  return mailGoogleDefinition.create({
    env: { GOOGLE_OAUTH_CLIENT_ID: "c", GOOGLE_OAUTH_CLIENT_SECRET: "s" },
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch,
  });
}

const message = (id: string, labels: readonly string[] = ["INBOX"]) => ({
  id,
  threadId: `t-${id}`,
  labelIds: labels,
  snippet: "Your request has been registered.",
  internalDate: "1764000000000",
  payload: {
    headers: [
      { name: "From", value: '"IndiGo" <noreply@goindigo.test>' },
      { name: "Subject", value: "[#4821] Received" },
      { name: "Message-ID", value: `<${id}@goindigo.test>` },
      { name: "Auto-Submitted", value: "auto-replied" },
      { name: "In-Reply-To", value: "<ours@mail.gmail.com>" },
      { name: "References", value: "<ours@mail.gmail.com>" },
      {
        name: "Authentication-Results",
        value: "mx.google.com; dmarc=pass header.from=goindigo.test",
      },
      {
        name: "Authentication-Results",
        value: "forged.example; dmarc=pass header.from=bank.test",
      },
      { name: "List-Id", value: "<updates.goindigo.test>" },
    ],
  },
});

function fakeGmail(history: (url: URL) => Response) {
  const seen: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    seen.push(`${url.pathname}${url.search}`);
    if (url.pathname.endsWith("/profile")) {
      return Response.json({ emailAddress: "pat@x.test", historyId: "900" });
    }
    if (url.pathname.endsWith("/history")) return history(url);
    if (url.pathname.endsWith("/messages")) {
      return Response.json({
        messages: [{ id: "a1" }, { id: "a2" }, { id: "a3" }],
      });
    }
    const id = /\/messages\/([^/?]+)/u.exec(url.pathname)?.[1];
    if (id === "s1") return Response.json(message("s1", ["SENT"]));
    // A mail they sent themselves: sent, and in their inbox.
    if (id === "me1") {
      return Response.json(message("me1", ["SENT", "INBOX", "UNREAD"]));
    }
    if (id !== undefined) return Response.json(message(id));
    return new Response(null, { status: 404 });
  };
  return { fetch, seen };
}

describe("the search an errand watch asks", () => {
  it("reads the reply headers, the topmost results only, and skips ids it judged", async () => {
    const gmail = fakeGmail(() => Response.json({}));
    const found = await portWith(gmail.fetch).search(
      {
        access,
        text: "in:anywhere after:1",
        maxResults: 25,
        replyHeaders: true,
        skipIds: ["a2"],
      },
      ctl
    );
    expect(found.map(({ id }) => id)).toEqual(["a1", "a3"]);
    expect(found[0]?.replyHeaders).toMatchObject({
      autoSubmitted: "auto-replied",
      inReplyTo: "<ours@mail.gmail.com>",
      authenticationResults:
        "mx.google.com; dmarc=pass header.from=goindigo.test",
    });
    expect(found[0]?.receivedAt).toBe(1_764_000_000_000);
    const reads = gmail.seen.filter((path) => /\/messages\/a/u.test(path));
    expect(reads.map((path) => /messages\/(a\d)/u.exec(path)?.[1])).toEqual([
      "a1",
      "a3",
    ]);
    expect(reads[0]).toContain("metadataHeaders=Auto-Submitted");
    expect(reads[0]).toContain("metadataHeaders=References");
    // A list's own headers are asked too (ae-decouple, AE98): a list's mail is never a reply.
    expect(reads[0]).toContain("metadataHeaders=List-Unsubscribe");
    expect(reads[0]).toContain("metadataHeaders=List-Id");
    expect(found[0]?.replyHeaders).toMatchObject({
      listId: "<updates.goindigo.test>",
      listUnsubscribe: undefined,
    });
  });

  it("catches up on 40 new messages oldest first over two looks, every page listed (ae-fix, AE86)", async () => {
    // Forty matches, newest first as Gmail lists them (n40 down to n1), 30 a page.
    const newestFirst = Array.from(
      { length: 40 },
      (_, index) => `n${String(40 - index)}`
    );
    const seen: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      seen.push(`${url.pathname}${url.search}`);
      if (url.pathname.endsWith("/messages")) {
        const page = url.searchParams.get("pageToken") === "p2" ? 1 : 0;
        return Response.json({
          messages: newestFirst
            .slice(page * 30, (page + 1) * 30)
            .map((id) => ({ id })),
          nextPageToken: page === 0 ? "p2" : undefined,
        });
      }
      const id = /\/messages\/([^/?]+)/u.exec(url.pathname)?.[1] ?? "";
      return Response.json(message(id));
    };
    const port = portWith(fetch);
    const query = {
      access,
      text: "in:anywhere -in:sent -in:drafts after:1",
      maxResults: 25,
      replyHeaders: true,
      oldestFirst: true,
    } as const;
    const first = await port.search({ ...query, skipIds: [] }, ctl);
    expect(first.map(({ id }) => id)).toEqual(
      Array.from({ length: 25 }, (_, index) => `n${String(index + 1)}`)
    );
    expect(first.more).toBe(true);
    // Only ids listed in pages of Gmail's most, then a read for each one taken.
    const lists = seen.filter((path) => /\/messages\?/u.test(path));
    expect(lists).toHaveLength(2);
    expect(lists[0]).toContain("maxResults=500");
    const second = await port.search(
      { ...query, skipIds: first.map(({ id }) => id) },
      ctl
    );
    expect(second.map(({ id }) => id)).toEqual(
      Array.from({ length: 15 }, (_, index) => `n${String(index + 26)}`)
    );
    expect(second.more).toBe(false);
  });

  it("asks no reply headers on an ordinary search", async () => {
    const gmail = fakeGmail(() => Response.json({}));
    const found = await portWith(gmail.fetch).search(
      { access, text: "from:x", maxResults: 5 },
      ctl
    );
    expect(found[0]?.replyHeaders).toBeUndefined();
    expect(gmail.seen.some((path) => path.includes("Auto-Submitted"))).toBe(
      false
    );
  });
});

describe("the reads after a send", () => {
  it("reads back the Message-ID Gmail sent it with, and the counter", async () => {
    const gmail = fakeGmail(() => Response.json({}));
    const port = portWith(gmail.fetch);
    expect(await port.sentMessageId?.({ access, id: "z9" }, ctl)).toBe(
      "<z9@goindigo.test>"
    );
    expect(await port.mailboxCounter?.({ access }, ctl)).toBe("900");
  });
});

describe("the history read", () => {
  it("takes every label but sent mail and drafts, pages, and reads each new id once", async () => {
    const gmail = fakeGmail((url) =>
      url.searchParams.get("pageToken") === "p2"
        ? Response.json({
            history: [
              {
                messagesAdded: [{ message: { id: "h3", labelIds: ["SPAM"] } }],
              },
            ],
            historyId: "960",
          })
        : Response.json({
            history: [
              {
                messagesAdded: [
                  { message: { id: "h1", labelIds: ["INBOX"] } },
                  { message: { id: "s1", labelIds: ["SENT"] } },
                  { message: { id: "h2", labelIds: ["INBOX"] } },
                ],
              },
            ],
            historyId: "950",
            nextPageToken: "p2",
          })
    );
    const added = await portWith(gmail.fetch).messagesAddedSince?.(
      { access, historyId: "900", skipIds: ["h2"], max: 25 },
      ctl
    );
    if (added === undefined || "expired" in added) throw new Error("No read.");
    expect(added.historyId).toBe("960");
    expect(added.messages.map(({ id }) => id).toSorted()).toEqual(["h1", "h3"]);
    // Every page read, to Gmail's last: the whole of it (esc, EX4).
    expect(added.complete).toBe(true);
    const historyCall = gmail.seen.find((path) => path.includes("/history"));
    expect(historyCall).not.toContain("labelId");
  });

  it("reads 40 new messages oldest first over two looks, skipping none (ae-fix, AE82)", async () => {
    // Forty records, one message each, at counters 901 to 940, the mailbox at 999.
    const records = Array.from({ length: 40 }, (_, index) => ({
      id: String(901 + index),
      messagesAdded: [
        { message: { id: `n${String(index + 1)}`, labelIds: ["INBOX"] } },
      ],
    }));
    const gmail = fakeGmail((url) => {
      const start = Number(url.searchParams.get("startHistoryId"));
      const after = records.filter(({ id }) => Number(id) > start);
      const page = url.searchParams.get("pageToken") === "next" ? 1 : 0;
      const pageSize = 30;
      const slice = after.slice(page * pageSize, (page + 1) * pageSize);
      return Response.json({
        history: slice,
        historyId: "999",
        nextPageToken:
          after.length > (page + 1) * pageSize ? "next" : undefined,
      });
    });
    const port = portWith(gmail.fetch);
    const first = await port.messagesAddedSince?.(
      { access, historyId: "900", skipIds: [], max: 25 },
      ctl
    );
    if (first === undefined || "expired" in first) throw new Error("No read.");
    expect(first.messages.map(({ id }) => id)).toEqual(
      Array.from({ length: 25 }, (_, index) => `n${String(index + 1)}`)
    );
    // The counter of the last message read, never the mailbox's newest.
    expect(first.historyId).toBe("925");
    // Stopped at its most with more waiting: never read as the whole of it (esc, EX4).
    expect(first.complete).toBe(false);
    const second = await port.messagesAddedSince?.(
      {
        access,
        historyId: first.historyId,
        skipIds: first.messages.map(({ id }) => id),
        max: 25,
      },
      ctl
    );
    if (second === undefined || "expired" in second)
      throw new Error("No read.");
    expect(second.messages.map(({ id }) => id)).toEqual(
      Array.from({ length: 15 }, (_, index) => `n${String(index + 26)}`)
    );
    expect(second.historyId).toBe("999");
    expect(second.complete).toBe(true);
  });

  it("gives each message the counter of the change that added it, so one read serves every consumer (round 7, R7-2)", async () => {
    const gmail = fakeGmail(() =>
      Response.json({
        history: [
          {
            id: "910",
            messagesAdded: [{ message: { id: "k1", labelIds: ["INBOX"] } }],
          },
          {
            id: "920",
            messagesAdded: [{ message: { id: "k2", labelIds: ["INBOX"] } }],
          },
          // A record with no counter of its own: its message's is unknown.
          { messagesAdded: [{ message: { id: "k3", labelIds: ["INBOX"] } }] },
        ],
        historyId: "930",
      })
    );
    const added = await portWith(gmail.fetch).messagesAddedSince?.(
      { access, historyId: "900", skipIds: [], max: 25 },
      ctl
    );
    if (added === undefined || "expired" in added) throw new Error("No read.");
    expect(added.messages.map(({ id, addedIn }) => [id, addedIn])).toEqual([
      ["k1", "910"],
      ["k2", "920"],
      ["k3", undefined],
    ]);
  });

  it("hands over a mail they sent themselves, labels and all, and none they sent anyone else (round 7, R7-12)", async () => {
    const gmail = fakeGmail(() =>
      Response.json({
        history: [
          {
            id: "910",
            messagesAdded: [
              { message: { id: "s1", labelIds: ["SENT"] } },
              {
                message: { id: "me1", labelIds: ["SENT", "INBOX", "UNREAD"] },
              },
              { message: { id: "d1", labelIds: ["DRAFT"] } },
            ],
          },
        ],
        historyId: "920",
      })
    );
    const added = await portWith(gmail.fetch).messagesAddedSince?.(
      { access, historyId: "900", skipIds: [], max: 25 },
      ctl
    );
    if (added === undefined || "expired" in added) throw new Error("No read.");
    expect(added.messages.map(({ id, labels }) => [id, labels])).toEqual([
      ["me1", ["SENT", "INBOX", "UNREAD"]],
    ]);
  });

  it("reads a counter too old as expired", async () => {
    const gmail = fakeGmail(() => new Response(null, { status: 404 }));
    expect(
      await portWith(gmail.fetch).messagesAddedSince?.(
        { access, historyId: "1", skipIds: [], max: 25 },
        ctl
      )
    ).toEqual({ expired: true });
  });
});
