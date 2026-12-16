import { describe, expect, it } from "vitest";
import { mailRowOf } from "../normalize";
import { rosterOf } from "../roster";
import {
  active,
  awaiting,
  mailbox,
  own,
  quiet,
  readFrom,
  secondAddress,
  split,
} from "./fixtures";

function rows() {
  const { sent, inbox } = mailbox();
  return [
    ...sent.flatMap((message) => mailRowOf(message, "sent") ?? []),
    ...inbox.flatMap((message) => mailRowOf(message, "inbox") ?? []),
  ];
}

describe("who they have gone quiet with, counted by our code (OWN2)", () => {
  it("puts the three still waiting on a reply first, oldest first, then the eleven who went quiet by how much they used to write", () => {
    const roster = rosterOf({
      mail: rows(),
      split,
      liveFrom: readFrom,
      group: "person",
    });
    const keys = roster.rows.map(({ key }) => key);
    expect(keys.slice(0, 3)).toEqual(awaiting.map(({ address }) => address));
    expect(keys.slice(3, 14)).toEqual(quiet.map(({ address }) => address));
    // Those still in touch come after everyone who went quiet.
    expect(keys.slice(14)).toEqual(
      expect.arrayContaining(active.map(({ address }) => address))
    );
    const first = roster.rows[3];
    expect(first?.before?.threads).toBe(17);
    expect(first?.since).toEqual({ threads: 0, messages: 0 });
    expect(roster.rows[0]?.awaitingSince).toBeGreaterThan(split);
  });

  it("leaves out and counts the one-way senders, their own domain and their own address", () => {
    // Their own domain is theirs on their account's own sign-in alone (OWN98).
    const roster = rosterOf({
      mail: rows(),
      split,
      liveFrom: readFrom,
      group: "person",
      ownDomains: ["ourco.example"],
    });
    expect(roster.leftOut.one_way).toBe(25);
    expect(roster.leftOut.own_domain).toBe(6);
    expect(roster.rows.some(({ key }) => key === own)).toBe(false);
    expect(roster.rows.some(({ domain }) => domain === "ourco.example")).toBe(
      false
    );
    expect(
      roster.rows.some(({ domain }) => domain === "bulletins.example")
    ).toBe(false);
    expect(roster.leftOut.lists).toBe(2);
  });

  it("takes two addresses as one person only where the name and the domain both match, and counts it", () => {
    const roster = rosterOf({
      mail: rows(),
      split,
      liveFrom: readFrom,
      group: "person",
    });
    const avery = roster.rows.find(({ key }) => key === quiet[0]?.address);
    expect(avery?.addresses).toEqual(
      [secondAddress, quiet[0]?.address ?? ""].toSorted((a, b) =>
        a.localeCompare(b)
      )
    );
    expect(roster.leftOut.merged).toBe(1);
  });

  it("goes by the folder for which way a message went, never its words or a label it carries", () => {
    const { inbox } = mailbox();
    const [first] = inbox;
    if (first === undefined) throw new Error("no mail");
    const row = mailRowOf(
      { ...first, labels: ["SENT"], subject: "Sent: the contract" },
      "inbox"
    );
    expect(row?.direction).toBe("received");
    expect(mailRowOf({ ...first, labels: ["SENT"] }, "all")?.direction).toBe(
      "sent"
    );
  });

  it("groups by company where asked, with the domain as the key", () => {
    const roster = rosterOf({
      mail: rows(),
      split,
      liveFrom: readFrom,
      group: "domain",
    });
    const lumen = roster.rows.find(({ key }) => key === "lumen-dental.example");
    expect(lumen?.addresses.length).toBe(4);
    expect(lumen?.name).toBeUndefined();
  });

  it("says no thread waits on them where what was read whole to today begins after it", () => {
    const roster = rosterOf({
      mail: rows(),
      split,
      liveFrom: split + 400 * 86_400_000,
      group: "person",
    });
    expect(
      roster.rows.some(({ awaitingSince }) => awaitingSince !== undefined)
    ).toBe(false);
    const unread = rosterOf({
      mail: rows(),
      split,
      liveFrom: undefined,
      group: "person",
    });
    expect(
      unread.rows.some(({ awaitingSince }) => awaitingSince !== undefined)
    ).toBe(false);
  });

  it("keeps only the domains or addresses asked for, as values", () => {
    const roster = rosterOf({
      mail: rows(),
      split,
      liveFrom: readFrom,
      group: "person",
      match: { domains: ["kestrel-labs.example"] },
    });
    expect(roster.rows.map(({ key }) => key).toSorted()).toEqual([
      "ena@kestrel-labs.example",
      "fitz@kestrel-labs.example",
      "mo@kestrel-labs.example",
    ]);
  });

  // The held-out check (H01): colleagues they used to copy are often the very people asked about,
  // and their own domain was always left out (OWN80).
  it("counts their own colleagues as rows of their own where the read includes their team, lists still apart", () => {
    const roster = rosterOf({
      mail: rows(),
      split,
      liveFrom: readFrom,
      group: "person",
      team: "include",
      ownDomains: ["ourco.example"],
    });
    expect(roster.leftOut.own_domain).toBe(0);
    const colleagues = roster.rows.filter(
      ({ domain }) => domain === "ourco.example"
    );
    expect(colleagues.length).toBeGreaterThan(0);
    for (const row of colleagues) expect(row.colleague).toBe(true);
    expect(roster.rows.some(({ key }) => key === own)).toBe(false);
    expect(roster.leftOut.lists).toBe(2);
    expect(
      roster.rows
        .filter(({ domain }) => domain !== "ourco.example")
        .every(({ colleague }) => colleague === undefined)
    ).toBe(true);
  });

  // The held-out check (H01): "their mail now bounces, likely gone" could not be said, since no
  // delivery failure was read (OWN80).
  it("dates a bounce naming someone after their last mail, from the notice's own header, and keeps the notice one-way", () => {
    const day = 86_400_000;
    const at = Date.parse("2026-06-01T00:00:00Z");
    const me = "pat@ourco.example";
    const gone = "lee@kestrel.example";
    const still = "ana@harbor.example";
    const message = (input: {
      readonly id: string;
      readonly at: number;
      readonly direction: "sent" | "received";
      readonly with: string;
      readonly bounced?: readonly string[];
    }) => ({
      id: input.id,
      threadId: `t-${input.id}`,
      at: input.at,
      direction: input.direction,
      counterparts: [input.with],
      from: input.direction === "sent" ? me : input.with,
      names: {},
      listed: false,
      automated: false,
      broadcast: false,
      bounced: input.bounced,
      // A notice answers their last mail to whoever it names, by its Message-ID (sb-fix-1, F15).
      messageId:
        input.direction === "sent" ? `<${input.id}@ourco.example>` : undefined,
      bounceRefersTo: input.bounced?.flatMap((address) =>
        address === gone ? ["<1@ourco.example>"] : ["<3@ourco.example>"]
      ),
      bounceTo: input.bounced === undefined ? undefined : [me],
    });
    const roster = rosterOf({
      mail: [
        message({ id: "1", at, direction: "sent", with: gone }),
        message({ id: "2", at: at + day, direction: "received", with: gone }),
        message({ id: "3", at: at + 2 * day, direction: "sent", with: still }),
        message({
          id: "4",
          at: at + 3 * day,
          direction: "received",
          with: still,
        }),
        // A failure naming Ana before her last mail is stale; one naming Lee after his is not.
        message({
          id: "5",
          at: at + 2 * day,
          direction: "received",
          with: "mailer-daemon@googlemail.com",
          bounced: [still],
        }),
        message({
          id: "6",
          at: at + 10 * day,
          direction: "received",
          with: "mailer-daemon@googlemail.com",
          bounced: [gone],
        }),
      ],
      liveFrom: at,
      group: "person",
    });
    const byKey = new Map(roster.rows.map((row) => [row.key, row]));
    expect(byKey.get(gone)?.bouncedSince).toBe(at + 10 * day);
    expect(byKey.get(still)?.bouncedSince).toBeUndefined();
    expect(byKey.has("mailer-daemon@googlemail.com")).toBe(false);
    expect(roster.leftOut.one_way).toBe(1);
  });

  // The second check (OWN98): their own domain was their address's minus an 11-name free-mail
  // list, so a yahoo.co.in or bigpond.com user had strangers counted as colleagues.
  it("takes their own domain only on their account's own proof, and with none counts nobody as a colleague", () => {
    const at = Date.parse("2026-06-01T00:00:00Z");
    const me = "pat@yahoo.co.in";
    const stranger = "ravi@yahoo.co.in";
    const message = (id: string, direction: "sent" | "received") => ({
      id,
      threadId: `t-${id}`,
      at: at + Number(id),
      direction,
      counterparts: [stranger],
      from: direction === "sent" ? me : stranger,
      names: {},
      listed: false,
      automated: false,
      broadcast: false,
    });
    const mail = [message("1", "sent"), message("2", "received")];
    for (const team of [undefined, "include"] as const) {
      const roster = rosterOf({ mail, liveFrom: at, group: "person", team });
      const ravi = roster.rows.find(({ key }) => key === stranger);
      expect(ravi).toBeDefined();
      expect(ravi?.colleague).toBeUndefined();
      expect(roster.leftOut.own_domain).toBe(0);
    }
    // A proof for a domain none of their own addresses stands at proves nothing here.
    const elsewhere = rosterOf({
      mail,
      liveFrom: at,
      group: "person",
      team: "include",
      ownDomains: ["acme.example"],
    });
    expect(
      elsewhere.rows.find(({ key }) => key === stranger)?.colleague
    ).toBeUndefined();
  });

  // The second check (OWN97): any sender's header named a contact as bounced.
  it("counts a bounce only after they wrote to that address", () => {
    const at = Date.parse("2026-06-01T00:00:00Z");
    const day = 86_400_000;
    const me = "pat@ourco.example";
    const client = "dee@client.example";
    const row = (input: {
      readonly id: string;
      readonly at: number;
      readonly direction: "sent" | "received";
      readonly with: string;
      readonly bounced?: readonly string[];
    }) => ({
      id: input.id,
      threadId: `t-${input.id}`,
      at: input.at,
      direction: input.direction,
      counterparts: [input.with],
      from: input.direction === "sent" ? me : input.with,
      names: {},
      listed: false,
      automated: false,
      broadcast: false,
      bounced: input.bounced,
      messageId:
        input.direction === "sent" ? `<${input.id}@ourco.example>` : undefined,
      bounceRefersTo:
        input.bounced === undefined ? undefined : ["<1@ourco.example>"],
      bounceTo: input.bounced === undefined ? undefined : [me],
    });
    const notice = (when: number) =>
      row({
        id: `n${String(when)}`,
        at: when,
        direction: "received",
        with: "mailer-daemon@googlemail.com",
        bounced: [client],
      });
    // A notice before anything was sent to them names nothing.
    const early = rosterOf({
      mail: [
        notice(at),
        row({ id: "1", at: at + day, direction: "sent", with: client }),
      ],
      liveFrom: at,
      group: "person",
    });
    expect(
      early.rows.find(({ key }) => key === client)?.bouncedSince
    ).toBeUndefined();
    const after = rosterOf({
      mail: [
        row({ id: "1", at, direction: "sent", with: client }),
        notice(at + day),
      ],
      liveFrom: at,
      group: "person",
    });
    expect(after.rows.find(({ key }) => key === client)?.bouncedSince).toBe(
      at + day
    );
  });
});

describe("a bounce counts only on the notice's own proof that it is about their mail (sb-fix-1, F15)", () => {
  const at = Date.parse("2026-06-01T00:00:00Z");
  const day = 86_400_000;
  const me = "pat@ourco.example";
  const client = "dee@client.example";
  const other = "sam@other.example";
  const sent = (id: string, to: string, when: number) => ({
    id,
    threadId: `t-${id}`,
    at: when,
    direction: "sent" as const,
    counterparts: [to],
    from: me,
    names: {},
    listed: false,
    automated: false,
    broadcast: false,
    messageId: `<${id}@ourco.example>`,
  });
  const notice = (input: {
    readonly refersTo: readonly string[];
    readonly to: readonly string[];
  }) => ({
    id: "n1",
    threadId: "t-n1",
    at: at + 2 * day,
    direction: "received" as const,
    counterparts: ["mailer-daemon@googlemail.com"],
    from: "mailer-daemon@googlemail.com",
    names: {},
    listed: false,
    automated: false,
    broadcast: false,
    bounced: [client],
    bounceRefersTo: input.refersTo,
    bounceTo: input.to,
  });
  const bounced = (mail: Parameters<typeof rosterOf>[0]["mail"]) =>
    rosterOf({ mail, liveFrom: at, group: "person" }).rows.find(
      ({ key }) => key === client
    )?.bouncedSince;

  it("counts one that answers their own mail to that very address, sent to them", () => {
    expect(
      bounced([
        sent("1", client, at),
        notice({ refersTo: ["<1@ourco.example>"], to: [me] }),
      ])
    ).toBe(at + 2 * day);
  });

  it("names nobody where it answers no message of theirs, one to someone else, or came to someone else", () => {
    // A genuine notice of another's mail replayed with their contact written in: no message of
    // theirs it answers.
    expect(
      bounced([
        sent("1", client, at),
        notice({ refersTo: ["<x@attacker.example>"], to: [me] }),
      ])
    ).toBeUndefined();
    // It answers a message of theirs, but one that never went to the address it names.
    expect(
      bounced([
        sent("1", client, at),
        sent("2", other, at),
        notice({ refersTo: ["<2@ourco.example>"], to: [me] }),
      ])
    ).toBeUndefined();
    // It answers their mail, but came to an address not theirs.
    expect(
      bounced([
        sent("1", client, at),
        notice({ refersTo: ["<1@ourco.example>"], to: ["x@attacker.example"] }),
      ])
    ).toBeUndefined();
    // It names no message at all.
    expect(
      bounced([sent("1", client, at), notice({ refersTo: [], to: [me] })])
    ).toBeUndefined();
  });
});
