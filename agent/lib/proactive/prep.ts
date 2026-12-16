/**
 * The meeting-prep brief, gathered (GAP-65, decision WT12): for one event of theirs, who is coming,
 * the last email with each, the CRM's deal and note, one news item about the company from outside,
 * and their own open chasers with these people, put together in `core/proactive/prep.ts`. Every
 * read goes through the market's gated ports with their own grant; one that fails leaves its part
 * out and the brief says what it could not find. Nothing in it is sent anywhere but to them.
 *
 * What it quotes was written by someone else (an invite's title, place and agenda, a name, a mail's
 * subject, a CRM's deal and note): each is read by the content screen on its own before the brief
 * keeps it, and a part it held is left out (SBD1). The brief stays in their chat, so every reader of
 * the transcript frames it as someone else's words and the next turn takes it as such
 * (`outsideWordsLabel` in `db/services/messaging.ts`), and the turn that asked for it is noted as
 * having read it (`prep-brief`).
 */
import { productionComposition } from "@compose/production";
import type { ScreenStatus } from "@core/content-screen/holds";
import type { CalendarEvent } from "@core/ports/calendar";
import type { Ctl } from "@core/ports/common";
import { shownLink } from "@core/cards/caption";
import { addressIn } from "@core/monitors/chase";
import { fromMatches } from "@core/monitors/check";
import type { HelpCopy } from "@core/proactive/help";
import {
  attendeesOf,
  companyOf,
  domainOf,
  prepText,
} from "@core/proactive/prep";
import type { PrepParts, PrepPerson } from "@core/proactive/prep";
import { db } from "@db";
import { listMonitors } from "@db/services/monitors";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { onConnectedAccount } from "../google-workspace/client";
import {
  backgroundReadOf,
  passedBackgroundRead,
  searchResultText,
} from "../messaging/screen";
import type { ScreenedRead } from "../messaging/screen";
import { logFailure } from "../messaging/trace";
import { crmForPeople } from "../work/briefs";
import type { Mailbox } from "../work/mailbox";
import { ownAddressOf } from "./busy";

const readLimitMs = 8000;
const mostPeople = 4;

type GatedStack = ReturnType<(typeof productionComposition)["stackFor"]>;

/**
 * The last mail between them and one person, newest first, as the mailbox lists it: Gmail's own
 * query, or Outlook's KQL, where a message's participants are its sender and every recipient.
 */
async function lastMailWith(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly email: string;
  readonly ctl: () => Ctl;
  readonly mailbox: Mailbox;
  readonly asked: boolean;
}) {
  // Only an address, made safe for the query: nothing a name could smuggle in (MN5).
  const address = input.email.replaceAll(/[^\w@.+-]/gu, "");
  const [last] = await onConnectedAccount({
    userId: input.userId,
    provider: input.mailbox,
    stack: input.stack,
    ability: "mail.read",
    ctl: input.ctl,
    // A person waiting on their own brief, or background work (OLK5).
    asked: () => Promise.resolve(input.asked),
    execute: (gated, access, callCtl) =>
      gated.mail.search(
        {
          access,
          text:
            input.mailbox === "google"
              ? `from:${address} OR to:${address}`
              : `participants:${address}`,
          maxResults: 1,
        },
        callCtl
      ),
  });
  if (!last) return undefined;
  const at = Date.parse(last.date ?? "");
  return Number.isNaN(at) ? undefined : { subject: last.subject, at };
}

/**
 * One news item about their company, from the market's search, within the week. Its headline and
 * its link go into a brief that stays in their chat for a model to read, so both are read by the
 * content screen first, as every search result is (WSS1), the link's words as an address's are
 * (`searchResultText`, WSS6): one the screen held or could not read is no news.
 */
async function newsAbout(input: {
  readonly stack: GatedStack;
  readonly company: string;
  readonly market: string;
  readonly ctl: () => Ctl;
}) {
  const found = await input.stack.search.search(
    {
      text: `${input.company} news`,
      freshness: "week",
      country: input.market.toUpperCase(),
    },
    input.ctl()
  );
  const hit = found.hits.find((each) => shownLink(each.url) !== undefined);
  const url = hit ? shownLink(hit.url) : undefined;
  if (!hit || !url) return undefined;
  const passed = await passedBackgroundRead(
    input.stack.contentScreen,
    searchResultText({ title: hit.title, snippet: "", url }),
    "web_page",
    input.ctl()
  );
  return passed === undefined ? undefined : { headline: hit.title, url };
}

/**
 * The brief's parts someone else wrote, through the content screen (SBD1): each distinct text read
 * on its own, inside the brief's own read time and read once more where the guard did not answer
 * (TKC13), made ready as data. A part it held is left out: a title the brief's own words stand in
 * for, a name the person's address stands in for, any other part not said. One it could not read
 * goes on as read, as a late read does (WGD3), in a brief every later reader frames as someone
 * else's words. `status` is the screen's verdict on them together, for the session that asked.
 */
async function screenedParts(
  screen: GatedStack["contentScreen"],
  ctl: () => Ctl,
  parts: Pick<PrepParts, "meeting" | "people" | "deal">
): Promise<{
  readonly parts: Pick<PrepParts, "meeting" | "people" | "deal">;
  readonly status: ScreenStatus | undefined;
}> {
  const { meeting, people, deal } = parts;
  const texts = [
    meeting.title,
    meeting.location,
    meeting.agenda,
    ...people.flatMap((person) => [
      person.name,
      person.role,
      person.lastMail?.subject,
    ]),
    deal?.name,
    deal?.stage,
    deal?.lastNote,
  ].flatMap((text) => (text === undefined || text.trim() === "" ? [] : [text]));
  const reads = new Map<string, ScreenedRead>(
    await Promise.all(
      [...new Set(texts)].map(
        async (text) =>
          [
            text,
            await backgroundReadOf(screen, text, "email", ctl(), true),
          ] as const
      )
    )
  );
  /** The part as it may be kept: undefined where it was blank or the screen held it. */
  const kept = (text: string | undefined) => {
    if (text === undefined) return undefined;
    const read = reads.get(text);
    if (read === undefined) return text.trim() === "" ? undefined : text;
    return read.status === "injected" ? undefined : read.text;
  };
  const statuses = new Set([...reads.values()].map(({ status }) => status));
  const status = statuses.has("injected")
    ? "injected"
    : statuses.has("unscreened")
      ? "unscreened"
      : statuses.has("clean")
        ? "clean"
        : undefined;
  return {
    status,
    parts: {
      meeting: {
        title: kept(meeting.title) ?? "",
        start: meeting.start,
        location: kept(meeting.location),
        agenda: kept(meeting.agenda),
      },
      people: people.map((person) => ({
        email: person.email,
        name: kept(person.name) ?? person.email,
        role: kept(person.role),
        lastMail:
          person.lastMail === undefined
            ? undefined
            : {
                at: person.lastMail.at,
                subject: kept(person.lastMail.subject),
              },
      })),
      deal:
        deal === undefined
          ? undefined
          : {
              name: kept(deal.name) ?? "",
              stage: kept(deal.stage),
              lastNote: kept(deal.lastNote),
            },
    },
  };
}

/** Their open chasers and watches on these people, in their own labels. */
export async function openWith(
  userId: string,
  people: readonly Pick<PrepPerson, "email" | "name">[]
) {
  const scope = accessScopeForUser(`better-auth:${userId}`);
  const watched = await listMonitors(db, scope);
  return watched.flatMap((monitor) => {
    if (monitor.target.kind !== "reply") return [];
    // A subject watch is about words, not a person (R7-12).
    const { from } = monitor.target;
    if (from === undefined) return [];
    const about = people.some(
      (person) =>
        fromMatches(person.email, from) ||
        fromMatches(person.name, from) ||
        person.email === addressIn(from)
    );
    return about ? [monitor.label] : [];
  });
}

/**
 * The brief for one meeting of theirs, as it would go. `people` and `outside` come back too, so the
 * sweep only sends one for a meeting with someone from outside.
 */
export async function prepBriefFor(input: {
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly event: CalendarEvent;
  readonly zone: string;
  readonly now: number;
  readonly copy: HelpCopy;
  /**
   * The mailbox the meeting's calendar is in, whose mail the brief reads (OLK24): Gmail where it
   * came from Google's calendar, Outlook where from Outlook's, an Outlook the connection service
   * holds included. Left out, Gmail, as the proactive brief reads Google's calendar alone.
   */
  readonly mailbox?: Mailbox | undefined;
  /** A person is waiting on it, their own ask or tap; left out, background work (OLK5). */
  readonly asked?: boolean | undefined;
}) {
  const mailbox = input.mailbox ?? "google";
  const stack = productionComposition.stackFor(input.market);
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(readLimitMs),
    correlationHash: input.subject,
    consumer: "help",
  });
  const mine = await ownAddressOf({
    stack,
    userId: input.userId,
    ctl,
    mailbox,
    asked: input.asked,
  });
  const { people, outside } = attendeesOf(
    input.event,
    new Set(mine === undefined ? [] : [mine])
  );
  const shown = people.slice(0, mostPeople);
  const missing: PrepParts["missing"][number][] = [];
  const mailed = await Promise.all(
    shown.map(async (person): Promise<PrepPerson> => {
      const lastMail = await lastMailWith({
        stack,
        userId: input.userId,
        email: person.email,
        ctl,
        mailbox,
        asked: input.asked === true,
      }).catch((cause: unknown) => {
        logFailure("prep mail", cause);
        return undefined;
      });
      return { ...person, lastMail };
    })
  );
  if (
    shown.length > 0 &&
    mailed.every((person) => person.lastMail === undefined)
  ) {
    missing.push("mail");
  }
  // Their CRM's open deal and last note for these people, on their own CRM grant (7G's read,
  // wired at integration, decision XA3). No CRM that may be read means it was never asked.
  const crm = await crmForPeople({
    userId: input.userId,
    market: input.market,
    emails: shown.map(({ email }) => email),
  }).catch(() => ({ asked: false, deal: undefined }));
  if (crm.asked && crm.deal === undefined) missing.push("crm");
  const company = shown
    .map(({ email }) => domainOf(email))
    .filter((domain) => mine === undefined || domain !== domainOf(mine))
    .map(companyOf)
    .find((name) => name !== undefined);
  const news =
    company === undefined
      ? undefined
      : await newsAbout({ stack, company, market: input.market, ctl }).catch(
          (cause: unknown) => {
            logFailure("prep news", cause);
            return undefined;
          }
        );
  if (company !== undefined && news === undefined) missing.push("news");
  const open = await openWith(input.userId, mailed).catch(() => []);
  // What someone else wrote, through the screen before the brief keeps any of it (SBD1).
  const screened = await screenedParts(stack.contentScreen, ctl, {
    meeting: {
      title: input.event.summary,
      start: input.event.start,
      location: input.event.location,
      agenda: input.event.description,
    },
    people: mailed,
    deal: crm.deal,
  });
  const text = prepText({
    parts: { ...screened.parts, news, open, missing },
    copy: input.copy,
    zone: input.zone,
    now: input.now,
  });
  return {
    text,
    outside,
    people: people.length,
    screened: screened.status,
  };
}
