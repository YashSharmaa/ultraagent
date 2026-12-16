/**
 * Recognising a mail's sender fails closed (ON-RECOGNITION, ontology I5(a); decision FC8). Over the
 * ontology review's 531 made-up pairs (54 headers, 10 watched names, each watched person's own mail
 * left out), the old rule, every word of the name anywhere in the header, read 68 strangers as the
 * person (12.8%): "Om" is in every `.com` address, and "Ann" in Joanna, Channel 4 and
 * "announcements@". Whole words of the display name and the address's own first part read 3, all
 * real namesakes (0.6%). And a chaser closes with no word to anyone only on a reply it can place:
 * in its pinned thread, or from the address their mail went to; a name alone never closes it.
 */
import { describe, expect, it } from "vitest";
import { judgeChase } from "../chase";
import { fromMatches } from "../check";
import { monitorTargetSchema } from "../model";

const fold = (text: string) =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase();

/** The old rule, kept here as the before: every word of the name a substring of the whole header. */
function substringMatches(from: string, named: string) {
  const header = fold(from);
  const words = fold(named).split(/\s+/u).filter(Boolean);
  return words.length > 0 && words.every((word) => header.includes(word));
}

/** The review's made-up senders, word for word but for two names that were public figures'. */
const headers = [
  "Ann Taylor <news@anntaylor.com>",
  "Joanna Lee <joanna@acme.io>",
  "Hannah Brooks <hannah.b@gmail.com>",
  "Channel 4 <news@channel4.com>",
  "Annual Report <ir@infosys.com>",
  "Shannon Wu <swu@stripe.com>",
  "Dianne Fox <dfox@law.co>",
  "Anne Marie <am@x.org>",
  "Company announcements <announcements@acme.io>",
  "Banner Health <care@bannerhealth.com>",
  "Rajesh Kumar <rk@tcs.com>",
  "Raj Malhotra <raj@zeta.in>",
  "Rajdhani Travels <bookings@rajdhanitravels.in>",
  "Suraj Patel <suraj@x.in>",
  "Rajiv Shah <rajiv@y.in>",
  "Niraj Gupta <niraj@z.in>",
  "Sam Lee <sam@lee.dev>",
  "Samsung <no-reply@samsung.com>",
  "Samantha Ray <samantha@ray.io>",
  "Samuel Ortiz <so@corp.com>",
  "Sameer Khan <sameer@khan.in>",
  "Osama Rahman <osama@bank.com>",
  "Priya Shah <priya.shah@acme.in>",
  "Priyanka Rao <priyanka@rao.in>",
  "Supriya Nair <supriya@nair.in>",
  "Priya Menon <pmenon@other.com>",
  "Meera Iyer <meera@lawfirm.in>",
  "Ameera Saleh <ameera@saleh.ae>",
  "Meera Nair <meera.nair@gmail.com>",
  "Amazon <shipment-tracking@amazon.in>",
  "Swiggy <noreply@swiggy.in>",
  "LinkedIn <messages-noreply@linkedin.com>",
  "Google <no-reply@accounts.google.com>",
  "HDFC Bank <alerts@hdfcbank.net>",
  "Uber Receipts <noreply@uber.com>",
  "Zomato <noreply@zomato.com>",
  "Medium Daily Digest <noreply@medium.com>",
  "Substack <no-reply@substack.com>",
  "GitHub <notifications@github.com>",
  "Slack <feedback@slack.com>",
  "Dev Anand <dev@anand.in>",
  "Devika Rao <devika@rao.in>",
  "Vasudev Iyer <vasu@iyer.in>",
  "DevOps Weekly <editor@devopsweekly.com>",
  "Al Brent <al@brent.org>",
  "Alice Wong <alice@wong.dev>",
  "Salesforce <info@salesforce.com>",
  "Alibaba <service@alibaba.com>",
  "Natalie Hale <nh@x.com>",
  "Om Prakash <om@prakash.in>",
  "Zoom <no-reply@zoom.us>",
  "Domino's <offers@dominos.co.in>",
  "Tom Bard <tom@bard.com>",
  "Romain Gary <rg@x.fr>",
] as const;

/** The 10 watched names, each with the person's own header. */
const watched = [
  ["Ann", "Ann Lee <ann.lee@acme.io>"],
  ["Raj", "Raj Malhotra <raj@zeta.in>"],
  ["Sam", "Sam Lee <sam@lee.dev>"],
  ["Priya", "Priya Shah <priya.shah@acme.in>"],
  ["Meera", "Meera Iyer <meera@lawfirm.in>"],
  ["Dev", "Dev Anand <dev@anand.in>"],
  ["Al", "Al Brent <al@brent.org>"],
  ["Om", "Om Prakash <om@prakash.in>"],
  ["Priya Shah", "Priya Shah <priya.shah@acme.in>"],
  ["Meera Iyer", "Meera Iyer <meera@lawfirm.in>"],
] as const;

const addressOf = (header: string) =>
  (/<([^>]+)>/u.exec(header)?.[1] ?? header).toLowerCase();

/** Every (watched name, someone else's header) pair: 531 of them. */
const pairs = watched.flatMap(([name, self]) =>
  headers
    .filter((header) => addressOf(header) !== addressOf(self))
    .map((header) => ({ name, header }))
);

describe("a mail's sender, over the review's 531 made-up pairs", () => {
  it("is the review's set", () => {
    expect(headers).toHaveLength(54);
    expect(pairs).toHaveLength(531);
  });

  it("read 68 strangers as the person by the old rule (12.8%)", () => {
    expect(
      pairs.filter(({ name, header }) => substringMatches(header, name))
    ).toHaveLength(68);
  });

  it("reads 3 by whole words (0.6%), each a real namesake, and no .com sender as Om", () => {
    const matched = pairs.filter(({ name, header }) =>
      fromMatches(header, name)
    );
    expect(
      matched.map(({ name, header }) => `${name}: ${header}`).toSorted()
    ).toEqual([
      "Ann: Ann Taylor <news@anntaylor.com>",
      "Meera: Meera Nair <meera.nair@gmail.com>",
      "Priya: Priya Menon <pmenon@other.com>",
    ]);
    expect(
      headers.filter(
        (header) => header.includes(".com") && fromMatches(header, "Om")
      )
    ).toEqual([]);
  });

  it("still reads each person's own mail as theirs, by name and by address", () => {
    for (const [name, self] of watched) {
      expect(fromMatches(self, name)).toBe(true);
      expect(fromMatches(self, addressOf(self))).toBe(true);
    }
    // An address they named is that address, whole, never a part of it.
    expect(fromMatches("Priya Shah <priya.shah@acme.in>", "acme.in")).toBe(
      false
    );
    expect(
      fromMatches("Priya Shah <priya.shah@acme.in>", "priya@acme.in")
    ).toBe(false);
  });
});

const hour = 60 * 60_000;
const sentAt = Date.parse("2026-11-09T05:30:00Z");

function chaserOf(input: {
  readonly from: string;
  readonly threadId?: string | undefined;
  readonly to?: string | undefined;
}) {
  const target = monitorTargetSchema.parse({
    kind: "reply",
    from: input.from,
    threadId: input.threadId,
    chase: { at: sentAt + 72 * hour, to: input.to, sentAt },
  });
  if (target.kind !== "reply" || !target.chase) throw new Error("no chase");
  return { ...target, chase: target.chase };
}

function closedBy(
  target: ReturnType<typeof chaserOf>,
  from: string,
  threadId = "t-other"
) {
  return (
    judgeChase({
      target,
      state: { reply: { since: sentAt, seen: [] } },
      mail: [
        {
          id: `m-${from}`,
          threadId,
          from,
          subject: "Re: the proposal",
          date: new Date(sentAt + hour).toUTCString(),
        },
      ],
      now: sentAt + 2 * hour,
    }).outcome === "ended"
  );
}

describe("meeting prep's open items, read off an attendee's bare address and name", () => {
  // `agent/lib/proactive/prep.ts` asks this of each attendee's address and name: a watch on "Om"
  // listed itself beside every attendee whose address ends in `.com`, with no vendor in the path.
  it("lists a watch beside its own person only, never beside every .com address", () => {
    const attendees = [
      { email: "tom@bard.com", name: "Tom Bard" },
      { email: "anita@acme.com", name: "Anita Desai" },
      { email: "om@prakash.in", name: "Om Prakash" },
    ];
    const about = attendees.filter(
      (person) =>
        fromMatches(person.email, "Om") || fromMatches(person.name, "Om")
    );
    expect(about.map((person) => person.email)).toEqual(["om@prakash.in"]);
    expect(
      attendees.filter((person) => substringMatches(person.email, "Om"))
    ).toHaveLength(3);
  });
});

describe("a chaser closes in silence only on a reply it can place", () => {
  it("never on a name alone: of the 531 pairs, no stranger closes a chaser with no thread", () => {
    const silentCloses = pairs.filter(({ name, header }) =>
      closedBy(chaserOf({ from: name }), header)
    );
    expect(silentCloses).toEqual([]);
  });

  it("on the address their mail went to, or inside its own thread", () => {
    const byAddress = chaserOf({ from: "Neha", to: "neha@northwind.example" });
    expect(closedBy(byAddress, '"Neha Rao" <neha@northwind.example>')).toBe(
      true
    );
    // A namesake at another address does not close it: it fires, and they see it.
    expect(closedBy(byAddress, '"Neha Rao" <neha@elsewhere.example>')).toBe(
      false
    );
    const inThread = chaserOf({ from: "Neha", threadId: "t-proposal" });
    expect(
      closedBy(inThread, '"Neha Rao" <neha@northwind.example>', "t-proposal")
    ).toBe(true);
    expect(
      closedBy(inThread, '"Neha Rao" <neha@northwind.example>', "t-other")
    ).toBe(false);
  });

  it("says how each reply was placed and what it did, as codes for `monitor.reply_match` (B2X5)", () => {
    const matchOf = (
      target: ReturnType<typeof chaserOf>,
      from: string,
      threadId = "t-other"
    ) =>
      judgeChase({
        target,
        state: { reply: { since: sentAt, seen: [] } },
        mail: [
          {
            id: `m-${from}`,
            threadId,
            from,
            subject: "Re: the proposal",
            date: new Date(sentAt + hour).toUTCString(),
          },
        ],
        now: sentAt + 2 * hour,
      });
    const byAddress = chaserOf({ from: "Neha", to: "neha@northwind.example" });
    const closed = matchOf(byAddress, '"Neha Rao" <neha@northwind.example>');
    expect(
      closed.outcome === "unreadable" ? undefined : closed.replyMatch
    ).toEqual({
      kind: "address",
      outcome: "closed",
    });
    const kept = matchOf(byAddress, '"Neha Rao" <neha@elsewhere.example>');
    expect(kept.outcome === "unreadable" ? undefined : kept.replyMatch).toEqual(
      {
        kind: "words",
        outcome: "kept",
      }
    );
    const inThread = chaserOf({ from: "Neha", threadId: "t-proposal" });
    const threaded = matchOf(
      inThread,
      '"Neha Rao" <neha@northwind.example>',
      "t-proposal"
    );
    expect(
      threaded.outcome === "unreadable" ? undefined : threaded.replyMatch
    ).toEqual({ kind: "thread", outcome: "closed" });
    // A stranger's mail matches nothing, so nothing is counted.
    const stranger = matchOf(byAddress, '"Ann Taylor" <news@anntaylor.com>');
    expect(
      stranger.outcome === "unreadable" ? undefined : stranger.replyMatch
    ).toBeUndefined();
  });
});
