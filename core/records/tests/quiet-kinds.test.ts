/**
 * Who they have gone quiet with, both ways (decisions QCN1, QCN2): the people who wrote and got no
 * answer are in the count, and lists, notices and machines are not, by what each message's own
 * headers show. Measured on a made mailbox of several hundred messages holding every kind, each
 * sender labelled by how it was made, never by what the rule says. Every person, company and
 * address here is invented, on example domains.
 */
import { describe, expect, it } from "vitest";
import type { MailMessageSummary } from "../../ports/mail";
import { machineAddress, mailRowOf, manyRecipients } from "../normalize";
import { rosterOf } from "../roster";

const day = 86_400_000;
const now = Date.UTC(2026, 11, 2, 12);
const own = "sam@home.example";
const readFrom = now - 91 * day;
const quietBefore = now - 7 * day;

/** What kind of sender each made address is, as it was made. */
type Kind =
  | "replied"
  | "first-time"
  | "first-time-recent"
  | "unanswered"
  | "owed"
  | "no-reply"
  | "notifier"
  | "auto-submitted"
  | "bulk"
  | "list"
  | "tab"
  | "broadcast"
  | "out-of-office";

interface Made {
  readonly sent: MailMessageSummary[];
  readonly inbox: MailMessageSummary[];
  readonly kinds: Map<string, Kind>;
}

function madeMailbox(): Made {
  const sent: MailMessageSummary[] = [];
  const inbox: MailMessageSummary[] = [];
  const kinds = new Map<string, Kind>();
  let next = 0;
  const message = (input: {
    readonly at: number;
    readonly from: string;
    readonly to: string;
    readonly cc?: string;
    readonly thread: string;
    readonly subject?: string;
    readonly labels?: readonly string[];
    readonly listed?: boolean;
    readonly automated?: boolean;
  }): MailMessageSummary => {
    next += 1;
    return {
      id: `q${String(next)}`,
      threadId: input.thread,
      from: input.from,
      to: input.to,
      cc: input.cc,
      subject: input.subject,
      date: new Date(input.at).toUTCString(),
      messageId: undefined,
      snippet: "",
      labels: [...(input.labels ?? [])],
      listed: input.listed,
      automated: input.automated,
    };
  };
  const person = (kind: Kind, at: number, named: boolean) => {
    const address = `${kind}${String(at)}@firm${String(at % 7)}.example`;
    kinds.set(address, kind);
    return {
      address,
      header: named
        ? `${["Rhea", "Tomas", "Ines", "Kofi"][at % 4] ?? "Rhea"} ${kind.slice(0, 3)}${String(at)} <${address}>`
        : address,
    };
  };
  // 30 people who wrote and had an answer: three messages each, the person's reply last.
  for (let at = 0; at < 30; at += 1) {
    const { address, header } = person("replied", at, at % 3 !== 0);
    const thread = `t-replied-${String(at)}`;
    const when = now - (10 + at) * day;
    inbox.push(message({ at: when, from: header, to: own, thread }));
    sent.push(message({ at: when + day / 8, from: own, to: address, thread }));
    inbox.push(message({ at: when + day / 4, from: header, to: own, thread }));
    sent.push(message({ at: when + day / 2, from: own, to: address, thread }));
  }
  // 40 people who wrote once and never heard back, 30 of them more than a week ago.
  for (let at = 0; at < 40; at += 1) {
    const recent = at >= 30;
    const { header } = person(
      recent ? "first-time-recent" : "first-time",
      at,
      at % 2 === 0
    );
    inbox.push(
      message({
        at: now - (recent ? 2 : 9 + at) * day,
        from: header,
        to: own,
        thread: `t-first-${String(at)}`,
        subject: `Re: Question ${String(at)} about the lease`,
      })
    );
  }
  // 15 people the person wrote to who never answered; five got an out-of-office reply.
  for (let at = 0; at < 15; at += 1) {
    const { address, header } = person("unanswered", at, true);
    const thread = `t-unanswered-${String(at)}`;
    const when = now - (12 + at) * day;
    sent.push(message({ at: when, from: own, to: address, thread }));
    if (at < 5) {
      inbox.push(
        message({
          at: when + 60_000,
          from: header,
          to: own,
          thread,
          automated: true,
        })
      );
    }
  }
  // 10 people who answered the person's mail and are waiting on the person.
  for (let at = 0; at < 10; at += 1) {
    const { address, header } = person("owed", at, true);
    const thread = `t-owed-${String(at)}`;
    const when = now - (20 + at) * day;
    sent.push(message({ at: when, from: own, to: address, thread }));
    inbox.push(message({ at: when + 2 * day, from: header, to: own, thread }));
  }
  const machine = (
    kind: Kind,
    count: number,
    sender: (at: number) => string,
    extra: Partial<Parameters<typeof message>[0]> = {}
  ) => {
    for (let at = 0; at < count; at += 1) {
      const from = sender(at);
      kinds.set(/<([^>]+)>/u.exec(from)?.[1] ?? from, kind);
      inbox.push(
        message({
          at: now - (1 + (at % 80)) * day,
          from,
          to: own,
          thread: `t-${kind}-${String(at)}`,
          ...extra,
        })
      );
    }
  };
  machine(
    "no-reply",
    60,
    (at) =>
      [
        `Bank <noreply@bank${String(at % 6)}.example>`,
        `Shop <no-reply@shop${String(at % 6)}.example>`,
        `Rail <donotreply@rail${String(at % 6)}.example>`,
        `Air <do-not-reply${String(at % 3)}@air.example>`,
      ][at % 4] ?? ""
  );
  machine(
    "notifier",
    50,
    (at) =>
      [
        `Code host <notifications@code${String(at % 5)}.example>`,
        `Card <alerts@card${String(at % 5)}.example>`,
        `Status <status@notifications.cloud${String(at % 5)}.example>`,
        `Mailer <mailer-daemon@post${String(at % 5)}.example>`,
      ][at % 4] ?? ""
  );
  machine(
    "auto-submitted",
    40,
    (at) => `Billing desk <billing@utility${String(at % 8)}.example>`,
    { automated: true }
  );
  machine("bulk", 40, (at) => `Weekly <news@store${String(at % 8)}.example>`, {
    automated: true,
  });
  machine(
    "list",
    60,
    (at) => `Letters <editor@letters${String(at % 6)}.example>`,
    { listed: true }
  );
  machine(
    "tab",
    30,
    (at) => `Receipts <orders@market${String(at % 6)}.example>`,
    { labels: ["CATEGORY_UPDATES"] }
  );
  const many = Array.from(
    { length: manyRecipients + 5 },
    (_, at) => `member${String(at)}@club.example`
  ).join(", ");
  machine(
    "broadcast",
    10,
    (at) => `Club chair <chair${String(at % 2)}@club.example>`,
    { to: own, cc: many }
  );
  return { sent, inbox, kinds };
}

function rowsOf(made: Made) {
  return [
    ...made.sent.flatMap((message) => mailRowOf(message, "sent") ?? []),
    ...made.inbox.flatMap((message) => mailRowOf(message, "inbox") ?? []),
  ];
}

describe("who they have gone quiet with, both ways (QCN1, QCN2)", () => {
  it("reads a machine's address by its own words, and a role address a person answers as a person's", () => {
    for (const address of [
      "noreply@bank.example",
      "no-reply@shop.example",
      "noreply7@shop.example",
      "donotreply@rail.example",
      "do_not_reply@rail.example",
      "notifications@code.example",
      "alerts+card@bank.example",
      "status@notifications.cloud.example",
      "mailer-daemon@googlemail.com",
      "info-noreply@firm.example",
    ]) {
      expect({ address, machine: machineAddress(address) }).toEqual({
        address,
        machine: true,
      });
    }
    for (const address of [
      "support@insurer.example",
      "info@clinic.example",
      "hello@studio.example",
      "rhea.noreplica@firm.example",
      "alerto@firm.example",
      "notion@firm.example",
    ]) {
      expect({ address, machine: machineAddress(address) }).toEqual({
        address,
        machine: false,
      });
    }
  });

  it("keeps every person who wrote and drops every list, notice and machine, on a mailbox of every kind", () => {
    const made = madeMailbox();
    const rows = rowsOf(made);
    // Several hundred messages, every kind present.
    expect(rows.length).toBe(490);
    const roster = rosterOf({
      mail: rows,
      liveFrom: readFrom,
      quietBefore,
      group: "person",
      most: 500,
    });
    const keptKinds = new Map<Kind, number>();
    for (const row of roster.rows) {
      const kind = made.kinds.get(row.key);
      if (kind === undefined) throw new Error(`unmade ${row.key}`);
      keptKinds.set(kind, (keptKinds.get(kind) ?? 0) + 1);
    }
    // Every person kept, each kind whole; no list, notice or machine kept.
    expect(Object.fromEntries(keptKinds)).toEqual({
      replied: 30,
      "first-time": 30,
      "first-time-recent": 10,
      unanswered: 15,
      owed: 10,
    });
    const distinct = (kinds: readonly Kind[]) =>
      new Set(
        [...made.kinds]
          .filter(([, kind]) => kinds.includes(kind))
          .map(([address]) => address)
      ).size;
    // Lists and Gmail's tabs are counted as lists; the rest as notices and automated senders.
    expect(roster.leftOut.lists).toBe(distinct(["list", "tab"]));
    expect(roster.leftOut.one_way).toBe(
      distinct(["no-reply", "notifier", "auto-submitted", "bulk", "broadcast"])
    );
  });

  it("counts each way it went quiet, a week or more old, and the first-timers among those owed", () => {
    const roster = rosterOf({
      mail: rowsOf(madeMailbox()),
      liveFrom: readFrom,
      quietBefore,
      group: "person",
      most: 500,
    });
    // 30 first-timers more than a week old and 10 owed after an answer of theirs; the 10 who wrote
    // two days ago wait too, but are not yet quiet. The person wrote last to 45: the 15 who never
    // answered, and the 30 whose last word in the thread was the person's own reply.
    expect(roster.quiet).toEqual({ owed: 40, unanswered: 45, firstTime: 30 });
    const byKey = new Map(roster.rows.map((row) => [row.key, row]));
    const outOfOffice = byKey.get("unanswered0@firm0.example");
    // An out-of-office reply answers nothing: the person still wrote last.
    expect(outOfOffice?.unansweredSince).toBeDefined();
    expect(outOfOffice?.awaitingSince).toBeUndefined();
    const first = byKey.get("first-time0@firm0.example");
    expect(first?.firstTime).toBe(true);
    expect(first?.awaitingSince).toBe(now - 9 * day);
    expect(first?.subject).toBe("Question 0 about the lease");
  });

  it("puts everyone they have written to before ahead of anyone who only wrote, who go newest first", () => {
    const roster = rosterOf({
      mail: rowsOf(madeMailbox()),
      liveFrom: readFrom,
      quietBefore,
      group: "person",
      most: 500,
    });
    const firstAt = roster.rows.findIndex((row) => row.firstTime === true);
    expect(firstAt).toBe(55);
    expect(roster.rows.slice(firstAt).every((row) => row.firstTime)).toBe(true);
    const lasts = roster.rows.slice(firstAt).map((row) => row.last ?? 0);
    expect(lasts).toEqual(lasts.toSorted((a, b) => b - a));
  });

  it("counts a reply to all from someone they wrote to as an answer, never as no answer from them (qcn-check)", () => {
    const team = Array.from(
      { length: manyRecipients + 1 },
      (_, at) => `member${String(at)}@team.example`
    );
    const thread = "t-reply-all";
    const base = {
      threadId: thread,
      messageId: undefined,
      snippet: "",
      labels: [],
    };
    const asked: MailMessageSummary = {
      ...base,
      id: "ra1",
      from: own,
      to: ["Kiran Shah <kiran@team.example>", ...team].join(", "),
      subject: "Plan for the first quarter",
      date: new Date(now - 15 * day).toUTCString(),
    };
    const answered: MailMessageSummary = {
      ...base,
      id: "ra2",
      from: "Kiran Shah <kiran@team.example>",
      to: [own, ...team].join(", "),
      subject: "Re: Plan for the first quarter",
      date: new Date(now - 14 * day).toUTCString(),
    };
    const roster = rosterOf({
      mail: [mailRowOf(asked, "sent"), mailRowOf(answered, "inbox")].flatMap(
        (row) => row ?? []
      ),
      liveFrom: readFrom,
      quietBefore,
      group: "person",
      most: 500,
    });
    const kiran = roster.rows.find((row) => row.key === "kiran@team.example");
    // Kiran answered the person's mail, to everyone on it: the person did not write last.
    expect(kiran?.unansweredSince).toBeUndefined();
    expect(roster.quiet.unanswered).toBe(0);
  });

  it("reads a dot in an address's own part as a person's name, never as a machine's word (qcn-check)", () => {
    for (const address of [
      "alert.ravi@mail.example",
      "digest.sen@firm.example",
      "mailer.kofi@firm.example",
    ]) {
      expect({ address, machine: machineAddress(address) }).toEqual({
        address,
        machine: false,
      });
    }
    for (const address of [
      "no.reply@shop.example",
      "do.not.reply@rail.example",
    ]) {
      expect({ address, machine: machineAddress(address) }).toEqual({
        address,
        machine: true,
      });
    }
  });
});
