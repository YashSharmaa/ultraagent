/**
 * A made-up mailbox shaped like the acceptance set's A01 (OWN2): 20 months of mail between the
 * person at their own company and the outside world. Every person, company and address here is
 * invented, on example domains.
 */
import type { MailMessageSummary } from "../../ports/mail";

export const own = "pat@ourco.example";
export const split = Date.UTC(2026, 5, 1);

const day = 86_400_000;
const start = Date.UTC(2025, 2, 3);

/** Where the made-up mailbox was read whole from, up to today. */
export const readFrom = start;

interface Planted {
  readonly name: string;
  readonly address: string;
}

/** The 11 who went quiet: five or more two-way threads before June, nothing either way since. */
export const quiet: readonly Planted[] = [
  { name: "Avery Quill", address: "avery@lumen-dental.example" },
  { name: "Bea Torres", address: "bea@lumen-dental.example" },
  { name: "Cass Holloway", address: "cass@harbor-freight.example" },
  { name: "Dev Anand Rao", address: "dev@harbor-freight.example" },
  { name: "Ena Marsh", address: "ena@kestrel-labs.example" },
  { name: "Fitz Okafor", address: "fitz@kestrel-labs.example" },
  { name: "Gia Lund", address: "gia@northwind-legal.example" },
  { name: "Hal Brennan", address: "hal@pinegrove-clinic.example" },
  { name: "Ivo Petrov", address: "ivo@pinegrove-clinic.example" },
  { name: "Juno Park", address: "juno@redfern-build.example" },
  { name: "Kit Moreau", address: "kit@saltmarsh-co.example" },
];

/** Three who wrote after June and have had no answer. */
export const awaiting: readonly Planted[] = [
  { name: "Lea Wong", address: "lea@lumen-dental.example" },
  { name: "Mo Haddad", address: "mo@kestrel-labs.example" },
  { name: "Nia Clarke", address: "nia@redfern-build.example" },
];

/** Two still in touch since June. */
export const active: readonly Planted[] = [
  { name: "Oren Vale", address: "oren@tidewater.example" },
  { name: "Pia Sorensen", address: "pia@tidewater.example" },
];

/** The second address one of the quiet people writes from: same name, same domain. */
export const secondAddress = "a.quill@lumen-dental.example";

function message(input: {
  readonly id: string;
  readonly at: number;
  readonly from: string;
  readonly to: string;
  readonly thread: string;
  readonly labels?: readonly string[];
  readonly listed?: boolean;
}): MailMessageSummary {
  return {
    id: input.id,
    threadId: input.thread,
    from: input.from,
    to: input.to,
    subject: undefined,
    date: new Date(input.at).toUTCString(),
    messageId: undefined,
    snippet: "",
    labels: [...(input.labels ?? [])],
    listed: input.listed,
  };
}

const named = (person: Planted, address = person.address) =>
  `${person.name} <${address}>`;

/** The mailbox, as two folders: what they sent, and what came in. */
export function mailbox() {
  const sent: MailMessageSummary[] = [];
  const inbox: MailMessageSummary[] = [];
  const counter = { next: 0 };
  const id = () => {
    counter.next += 1;
    return `m${String(counter.next)}`;
  };
  const exchange = (
    person: Planted,
    threads: number,
    from: number,
    every: number,
    address?: string
  ) => {
    for (let at = 0; at < threads; at += 1) {
      const thread = `t-${person.address}-${String(from)}-${String(at)}`;
      const when = from + at * every;
      inbox.push(
        message({
          id: id(),
          at: when,
          from: named(person, address),
          to: own,
          thread,
        })
      );
      sent.push(
        message({
          id: id(),
          at: when + day / 4,
          from: `Pat Doe <${own}>`,
          to: named(person, address),
          thread,
        })
      );
    }
  };
  quiet.forEach((person, place) => {
    // More threads for those first in the list, so the order is known: 15 down to 5.
    exchange(person, 15 - place, start + place * day, 20 * day);
  });
  // One of them also wrote from a second address, by the same name, at the same domain.
  exchange(
    quiet[0] ?? { name: "", address: "" },
    2,
    start + 300 * day,
    5 * day,
    secondAddress
  );
  for (const [place, person] of awaiting.entries()) {
    exchange(person, 2, start + 10 * day, 30 * day);
    inbox.push(
      message({
        id: id(),
        at: split + (20 + place * 10) * day,
        from: named(person),
        to: own,
        thread: `t-wait-${person.address}`,
      })
    );
  }
  for (const person of active) {
    exchange(person, 4, start + 100 * day, 60 * day);
    exchange(person, 3, split + 5 * day, 20 * day);
  }
  // 25 who only ever wrote to them: no-reply senders and cold pitches.
  for (let at = 0; at < 25; at += 1) {
    inbox.push(
      message({
        id: id(),
        at: start + at * 9 * day,
        from: `Notices ${String(at)} <noreply${String(at)}@bulletins.example>`,
        to: own,
        thread: `t-notice-${String(at)}`,
      })
    );
  }
  // Four newsletters from two lists, each carrying its list's headers.
  for (let at = 0; at < 4; at += 1) {
    inbox.push(
      message({
        id: id(),
        at: start + at * 30 * day,
        from: `Digest <digest${String(at % 2)}@lists.example>`,
        to: own,
        thread: `t-digest-${String(at)}`,
        listed: true,
      })
    );
  }
  // Six colleagues at their own domain, written to and from.
  for (let at = 0; at < 6; at += 1) {
    const colleague = {
      name: `Mate ${String(at)}`,
      address: `mate${String(at)}@ourco.example`,
    };
    exchange(colleague, 3, start + at * day, 40 * day);
  }
  return { sent, inbox };
}
