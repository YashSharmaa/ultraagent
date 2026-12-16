/**
 * A read of headers alone goes by thread where that costs less (decision QCN3): Google prices
 * `messages.get` at 20 units and `threads.get` at 40 (metadata format), so a thread with two or more
 * of the listed messages is one thread read, and a thread with one is that message's own read.
 * Every listed message comes back in the listing's order, with its own headers; a thread read that
 * fails leaves its messages unread, and what was read whole is still said from the newest. A
 * message a thread read brought back past its listing is handed back for the next listing, which
 * never reads it again (QCN30).
 */
import { describe, expect, it, vi } from "vitest";
import type { MailMessageSummary } from "@core/ports/mail";
import { mailGoogleDefinition } from "../definition";
import { gmailUnitsOf, readsOf } from "../port";

interface Made {
  readonly id: string;
  readonly thread: string;
  readonly from: string;
}

/** A listing newest first: a long thread, three single messages, and a thread of two. */
const listed: readonly Made[] = [
  { id: "a3", thread: "ta", from: "Rhea Sen <rhea@firm.example>" },
  { id: "s1", thread: "ts1", from: "Bank <noreply@bank.example>" },
  { id: "a2", thread: "ta", from: "Rhea Sen <rhea@firm.example>" },
  { id: "b2", thread: "tb", from: "Kofi Mensah <kofi@yard.example>" },
  { id: "s2", thread: "ts2", from: "Ines Roy <ines@lab.example>" },
  { id: "a1", thread: "ta", from: "Rhea Sen <rhea@firm.example>" },
  { id: "b1", thread: "tb", from: "Kofi Mensah <kofi@yard.example>" },
  { id: "s3", thread: "ts3", from: "Tomas Lee <tomas@shop.example>" },
];

/** A listed message as Gmail's metadata read hands it back. */
function message(made: Made) {
  return {
    id: made.id,
    threadId: made.thread,
    labelIds: ["INBOX"],
    payload: {
      headers: [
        { name: "From", value: made.from },
        { name: "Date", value: "Mon, 2 Nov 2026 10:00:00 +0000" },
        { name: "Subject", value: `About ${made.thread}` },
      ],
    },
  };
}

function portWith(failThread?: string) {
  const paths: string[] = [];
  const port = mailGoogleDefinition.create({
    env: {},
    now: () => 0,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => {
      const url = new URL(new Request(input, init).url);
      const path = url.pathname.replace(/^.*\/users\/me/u, "");
      paths.push(`${path}?${url.searchParams.toString()}`);
      if (path === "/messages") {
        return Promise.resolve(
          Response.json({
            messages: listed.map(({ id, thread }) => ({
              id,
              threadId: thread,
            })),
          })
        );
      }
      const [, kind = "", id = ""] = path.split("/");
      if (kind === "threads") {
        if (id === failThread) {
          return Promise.resolve(
            Response.json({ error: { code: 500 } }, { status: 500 })
          );
        }
        // A thread read whole holds a message the listing did not name, too.
        return Promise.resolve(
          Response.json({
            id,
            messages: [
              ...listed.filter(({ thread }) => thread === id).map(message),
              message({ id: `${id}-older`, thread: id, from: "x@y.example" }),
            ],
          })
        );
      }
      const made = listed.find((one) => one.id === id);
      return Promise.resolve(
        made === undefined
          ? Response.json({ error: { code: 404 } }, { status: 404 })
          : Response.json(message(made))
      );
    },
  });
  return { port, paths };
}

const ctl = () => ({ market: "us", signal: new AbortController().signal });

describe("a read of headers alone, by thread where that costs less (QCN3)", () => {
  it("makes one read a thread of two or more listed, one a message alone, placed by its newest", () => {
    const ids = listed.map(({ id, thread }) => ({ id, threadId: thread }));
    expect(readsOf(ids, true)).toEqual([
      { ids: ["a3", "a2", "a1"], thread: "ta" },
      { ids: ["s1"] },
      { ids: ["b2", "b1"], thread: "tb" },
      { ids: ["s2"] },
      { ids: ["s3"] },
    ]);
    // A read that asks for more than headers stays message by message.
    expect(readsOf(ids, false)).toHaveLength(listed.length);
  });

  it("hands every listed message back in the listing's order, for fewer units than message by message", async () => {
    const { port, paths } = portWith();
    const found = await port.search(
      {
        access: { accessToken: "a" },
        text: "",
        maxResults: 50,
        headersOnly: true,
        partial: true,
      },
      ctl()
    );
    expect(found.map(({ id }) => id)).toEqual(listed.map(({ id }) => id));
    expect(found.find(({ id }) => id === "a1")?.subject).toBe("About ta");
    const reads = paths.filter((path) => !path.startsWith("/messages?"));
    expect(reads.filter((path) => path.startsWith("/threads/"))).toHaveLength(
      2
    );
    // No message of a thread read whole is read again on its own.
    expect(
      reads.filter((path) => /^\/messages\/(?:a|b)\d/u.test(path))
    ).toEqual([]);
    const units = reads.reduce(
      (sum, path) => sum + gmailUnitsOf("GET", path),
      0
    );
    // Two threads at 40 and three messages at 20, against eight messages at 20.
    expect(units).toBe(140);
    expect(units).toBeLessThan(listed.length * 20);
    // Each read asked for headers alone, in the metadata format Google prices at 40 and 20.
    expect(reads.every((path) => path.includes("format=metadata"))).toBe(true);
  });

  it("leaves a failed thread's messages unread, and says what was read whole from the newest", async () => {
    // Google's 500 is tried again with its waits, run on a fake clock.
    vi.useFakeTimers({ now: 0 });
    const { port } = portWith("tb");
    const reading = port.search(
      {
        access: { accessToken: "a" },
        text: "",
        maxResults: 50,
        headersOnly: true,
        partial: true,
      },
      ctl()
    );
    await vi.runAllTimersAsync();
    const found = await reading;
    vi.useRealTimers();
    expect(found.map(({ id }) => id)).toEqual([
      "a3",
      "s1",
      "a2",
      "s2",
      "a1",
      "s3",
    ]);
    expect(found.unreadIds).toEqual(["b2", "b1"]);
    // The newest three were read before the first it could not read.
    expect(found.wholeFirst).toBe(3);
  });
});

/** One listing of headers alone, by its search words, with what an earlier read holds. */
const page = (
  text: string,
  held?: ReadonlyMap<string, MailMessageSummary>
) => ({
  access: { accessToken: "a" },
  text,
  maxResults: 50,
  headersOnly: true,
  partial: true,
  held,
});

describe("a conversation that stands across two listings is read once (QCN30)", () => {
  /** Page one lists a thread's two newest; page two lists its oldest, which the thread read held. */
  function pagedPort() {
    const paths: string[] = [];
    const pages = {
      one: [
        { id: "c3", thread: "tc", from: "Rhea Sen <rhea@firm.example>" },
        { id: "c2", thread: "tc", from: "Rhea Sen <rhea@firm.example>" },
      ],
      two: [
        { id: "c1", thread: "tc", from: "Rhea Sen <rhea@firm.example>" },
        { id: "d1", thread: "td", from: "Ines Roy <ines@lab.example>" },
      ],
    };
    const every = [...pages.one, ...pages.two];
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) => {
        const url = new URL(new Request(input, init).url);
        const path = url.pathname.replace(/^.*\/users\/me/u, "");
        paths.push(path);
        if (path === "/messages") {
          const q = url.searchParams.get("q");
          const listing = q === "one" || q === "two" ? pages[q] : [];
          return Promise.resolve(
            Response.json({
              messages: listing.map(({ id, thread }) => ({
                id,
                threadId: thread,
              })),
            })
          );
        }
        const [, kind = "", id = ""] = path.split("/");
        if (kind === "threads") {
          return Promise.resolve(
            Response.json({
              id,
              messages: every
                .filter(({ thread }) => thread === id)
                .map(message),
            })
          );
        }
        const made = every.find((one) => one.id === id);
        return Promise.resolve(
          made === undefined
            ? Response.json({ error: { code: 404 } }, { status: 404 })
            : Response.json(message(made))
        );
      },
    });
    return { port, paths };
  }

  it("hands back what a thread read held past its listing, and the next listing reads none of it again", async () => {
    const { port, paths } = pagedPort();
    const first = await port.search(page("one"), ctl());
    expect(first.map(({ id }) => id)).toEqual(["c3", "c2"]);
    expect(first.alsoRead?.map(({ id }) => id)).toEqual(["c1"]);
    const held = new Map((first.alsoRead ?? []).map((one) => [one.id, one]));
    const second = await port.search(page("two", held), ctl());
    // Every listed message comes back, in the listing's order, with its own headers.
    expect(second.map(({ id }) => id)).toEqual(["c1", "d1"]);
    expect(second[0]?.subject).toBe("About tc");
    expect(second[0]?.from).toBe("Rhea Sen <rhea@firm.example>");
    // One thread read and one message read: the held message is never read on its own.
    expect(paths.filter((path) => path !== "/messages")).toEqual([
      "/threads/tc",
      "/messages/d1",
    ]);
  });

  it("reads a listed message as before where nothing is held", async () => {
    const { port, paths } = pagedPort();
    await port.search(page("one"), ctl());
    const second = await port.search(page("two"), ctl());
    expect(second.map(({ id }) => id)).toEqual(["c1", "d1"]);
    expect(paths.filter((path) => path !== "/messages")).toEqual([
      "/threads/tc",
      "/messages/c1",
      "/messages/d1",
    ]);
  });

  it("holds nothing for a read that asks for more than headers", async () => {
    const { port } = pagedPort();
    const found = await port.search(
      { ...page("one"), headersOnly: undefined },
      ctl()
    );
    expect(found.alsoRead).toBeUndefined();
  });
});
