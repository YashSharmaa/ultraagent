/**
 * Portfolio updates (8G; GAP-90, W-34 to W-36). "Chase the portfolio updates" reads their mailbox
 * for each company's update since the month began, sends one card of who sent (with dates) and who
 * did not, and drafts the nudges in their voice for one yes that lists each (7G's `mail-send-drafts`).
 * The card ticks off in place as updates arrive: the minute's schedule looks for the missing ones
 * every ten minutes while the chase lasts. "Put October's updates in a sheet" reads each update and
 * keeps only the numbers its own words hold, blank where it said nothing, with each row's mail beside
 * it and runway under six months flagged. "Draft the Q3 LP note" makes a Word file from that sheet,
 * every number footnoted to its mail. Nothing here sends anything.
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type { ConversationRef } from "@core/ports/channel";
import { documentMediaTypes, documentSpecSchema } from "@core/ports/document";
import type { DocumentSpec } from "@core/ports/document";
import type { MailMessageSummary } from "@core/ports/mail";
import { lpNoteSpec } from "@core/investors/lp-note";
import type { NoteMove, NoteNews } from "@core/investors/lp-note";
import {
  checkedNumbers,
  drawChaseCard,
  shortRunwayMonths,
  updateReadingSchema,
  updatesOf,
  updatesSheet,
} from "@core/investors/portfolio";
import type { UpdateNumbers } from "@core/investors/portfolio";
import { deckKey } from "@core/investors/decks";
import { personZone } from "@core/turn/timezone/person";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import {
  chaseLooked,
  chasesToWatch,
  createChase,
  keepNumbers,
  latestChase,
  markNudged,
  readPortfolio,
  rowsOfChase,
  updateArrived,
} from "@db/services/investors";
import type {
  PortfolioChaseLine,
  PortfolioChaseRow,
} from "@db/services/investors";
import { readConversationForProactive } from "@db/services/proactive";
import { zoneFactsOf } from "@db/services/messaging";
import { keepMadeFile, sendMadeFile } from "@agent/lib/documents/files";
import { editsInPlace, showLiving } from "@agent/lib/messaging/living";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { logFailure } from "@agent/lib/messaging/trace";
import { mayWorkFor } from "@agent/lib/messaging/proactive";
import { draftInTheirVoice } from "@agent/lib/work/drafts";
import { turnStack } from "@agent/lib/turn-stack";
import { afterSeconds, offTurn, onTheirMail, receivedAt } from "./mail";
import type { InvestorCtx, MailProvider } from "./mail";
import { callPrompts } from "@agent/lib/registry/call";

const dayMs = 86_400_000;
/** How often the watch on a chase looks for the updates still to come. */
const watchEveryMs = 10 * 60_000;
const readerTokens = 500;

/** The month a chase is for, and when its window opened: the 1st, unless they said. */
function monthOf(now: number, zone: string | undefined) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone ?? "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).formatToParts(now);
  const day = Number(parts.find((part) => part.type === "day")?.value ?? "1");
  const previous = new Date(now - day * dayMs);
  const said = new Intl.DateTimeFormat("en-US", {
    timeZone: zone ?? "UTC",
    year: "numeric",
    month: "long",
  }).format(day <= 10 ? previous : now);
  // Early in a month, the update people send is last month's, sent in this one.
  return { month: said, since: now - (day - 1) * dayMs - 12 * 3_600_000 };
}

function updateQueries(provider: MailProvider, domain: string, since: number) {
  return provider === "google"
    ? `in:inbox after:${afterSeconds(since)} from:${domain}`
    : `from:${domain}`;
}

async function placeOf(chase: PortfolioChaseRow) {
  const conversation = await readConversationForProactive(
    db,
    chase.conversationId
  );
  const channel = channelIdSchema.safeParse(conversation?.channel);
  if (!conversation || !channel.success) return undefined;
  const ref: ConversationRef = {
    channel: channel.data,
    conversationId: conversation.providerConversationId,
    deliveryHint: conversation.deliveryHint ?? undefined,
  };
  const capabilities = await productionComposition
    .stackFor(chase.market)
    .channel.capabilities(ref, {
      market: chase.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: chase.subjectHash,
    })
    .catch(() => undefined);
  return { ref, capabilities };
}

async function zoneOf(conversationId: string) {
  const facts = await zoneFactsOf(db, conversationId).catch(() => undefined);
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

async function chaseCard(chase: PortfolioChaseRow, buttons: boolean) {
  const rows = await rowsOfChase(chase.id);
  return drawChaseCard({
    month: chase.month,
    rows: rows.map((row) => ({
      company: row.company,
      receivedAt: row.receivedAt?.getTime(),
      nudged: row.nudgedAt !== null,
    })),
    zone: await zoneOf(chase.conversationId),
    nudgeKey: buttons ? deckKey(chase.tag, 0, "n") : undefined,
  });
}

/** The chase's card, sent once and changed in place after; as a line where edits are not had. */
async function showChaseCard(chase: PortfolioChaseRow, tick?: string) {
  const place = await placeOf(chase);
  if (!place?.capabilities) return "refused";
  const buttons = place.capabilities.buttons.callback !== "none";
  if (!editsInPlace(place.capabilities)) {
    const card = await chaseCard(chase, buttons);
    const text = tick ?? card.text;
    await sendOwed({
      conversationId: chase.conversationId,
      conversation: place.ref,
      market: chase.market,
      subjectHash: chase.subjectHash,
      key: `portfolio:${chase.id}:${tick ?? "card"}`,
      body: text,
      bubbles: [text],
      buttons: tick === undefined ? card.buttons : undefined,
    });
    return "plain";
  }
  return showLiving({
    target: {
      conversationId: chase.conversationId,
      conversation: place.ref,
      market: chase.market,
      subjectHash: chase.subjectHash,
      kind: "work",
      subjectId: chase.id,
    },
    capabilities: place.capabilities,
    mayStart: true,
    render: () => chaseCard(chase, buttons),
  });
}

/** How long the card waits for the channel's gap between edits, and how many times it tries. */
const cardRetryMs = 1200;
const cardTries = 4;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * The card shown, waiting out the channel's gap between edits (Telegram's 3 s) or another call's
 * hold on it a few times, as 7G's ticks do, since nothing else would show this change later.
 */
async function showChaseCardSoon(chase: PortfolioChaseRow, tick?: string) {
  /* oxlint-disable eslint/no-await-in-loop -- Each try waits out the gap the one before met. */
  for (let attempt = 1; attempt <= cardTries; attempt += 1) {
    const shown = await showChaseCard(chase, tick).catch((cause: unknown) => {
      logFailure("portfolio card", cause);
      return "refused" as const;
    });
    if (shown !== "waiting" && shown !== "busy") return shown;
    if (attempt < cardTries) await pause(cardRetryMs);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return "waiting" as const;
}

/** Each portfolio company's newest update since the window opened, from their own mailbox. */
async function updatesSince(
  search: (text: string) => Promise<readonly MailMessageSummary[]>,
  provider: MailProvider,
  domains: readonly string[],
  since: number
) {
  const found = await Promise.all(
    domains.map((domain) =>
      search(updateQueries(provider, domain, since)).catch(
        (cause: unknown): readonly MailMessageSummary[] => {
          logFailure("portfolio search", cause);
          return [];
        }
      )
    )
  );
  return found.flat().map((summary) => ({
    messageId: summary.id,
    threadId: summary.threadId,
    from: summary.from,
    subject: summary.subject,
    at: receivedAt(summary.date, 0),
  }));
}

export async function chasePortfolio(
  ctx: InvestorCtx,
  input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly market: string;
    readonly subjectHash: string;
    readonly provider: MailProvider;
    readonly now: number;
  }
) {
  const companies = await readPortfolio(input.userId);
  if (companies.length === 0) return { kept: false } as const;
  const zone = await zoneOf(input.conversationId);
  const { month, since } = monthOf(input.now, zone);
  const mail = await updatesSince(
    (text) =>
      onTheirMail(ctx, input.provider, (stack, access, ctl) =>
        stack.mail.search({ access, text, maxResults: 10 }, ctl)
      ),
    input.provider,
    companies.map((company) => company.domain),
    since
  );
  const statuses = updatesOf(companies, mail, since);
  const chase = await createChase({
    userId: input.userId,
    conversationId: input.conversationId,
    market: input.market,
    subjectHash: input.subjectHash,
    provider: input.provider,
    month,
    since,
    rows: statuses,
    now: input.now,
  });
  await showChaseCard(chase).catch((cause: unknown) => {
    logFailure("portfolio card", cause);
  });
  return {
    kept: true,
    companies: companies.length,
    month,
    sent: statuses
      .filter((status) => status.update)
      .map((status) => ({
        company: status.company.name,
        at: status.update?.at,
      })),
    missing: statuses
      .filter((status) => !status.update)
      .map((status) => ({
        company: status.company.name,
        address: status.company.contact,
      })),
  };
}

/** The nudges for the ones still to send, drafted in their voice and saved for one yes. */
export async function draftNudges(
  ctx: InvestorCtx,
  input: {
    readonly conversationId: string;
    readonly provider: MailProvider;
    readonly withoutStyle: boolean;
  }
) {
  const chase = await latestChase(input.conversationId);
  if (!chase) return { chase: false } as const;
  const rows = (await rowsOfChase(chase.id)).filter(
    (row) => row.messageId === null
  );
  const drafted: { readonly company: string; readonly draftRef: string }[] = [];
  const noAddress: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One draft after another, each in their own voice. */
  for (const row of rows) {
    if (!row.contact) {
      noAddress.push(row.company);
      continue;
    }
    const outcome = await draftInTheirVoice(ctx, {
      provider: input.provider,
      to: [row.contact],
      subject: `${chase.month} update`,
      says: `A short, friendly nudge to ${row.company}'s founder for their ${chase.month} investor update: revenue, burn, runway and headcount, whenever it's ready. One or two sentences.`,
      save: true,
      withoutStyle: input.withoutStyle,
    });
    if (!outcome.drafted)
      return {
        chase: true,
        askFirst: outcome.askFirst,
        brings_back: outcome.brings_back,
      } as const;
    if (outcome.saved)
      drafted.push({ company: row.company, draftRef: outcome.saved.draftRef });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await markNudged(
    chase.id,
    rows
      .filter((row) => drafted.some((one) => one.company === row.company))
      .map((row) => row.place)
  );
  // Nothing waits on the card: it shows the nudges once the channel's gap allows.
  void showChaseCardSoon(chase);
  return { chase: true, drafted, noAddress } as const;
}

/**
 * The watch on each open chase: the companies still to send are looked for again, and a row
 * ticks off in place when its update has come, with one line where the channel cannot edit.
 */
export async function watchChases(now = Date.now(), everyMs = watchEveryMs) {
  const chases = await chasesToWatch(now, everyMs);
  let arrived = 0;
  for (const chase of chases) {
    try {
      // Someone paused, stopped, under age or in a crisis pause is not worked for: no mail of
      // theirs is read and nothing is said (A2B5). A read that fails holds it too.
      // oxlint-disable-next-line eslint/no-await-in-loop -- One chase after another, a handful.
      const standing = await mayWorkFor({
        conversationId: chase.conversationId,
      });
      if (standing.action !== "send") continue;
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const rows = (await rowsOfChase(chase.id)).filter(
        (row) => row.messageId === null
      );
      const provider: MailProvider =
        chase.provider === "microsoft" ? "microsoft" : "google";
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const mail = await updatesSince(
        (text) =>
          offTurn(
            {
              userId: chase.userId,
              market: chase.market,
              subjectHash: chase.subjectHash,
              provider,
              ms: 15_000,
            },
            (stack, access, ctl) =>
              stack.mail.search({ access, text, maxResults: 10 }, ctl)
          ),
        provider,
        rows.map((row) => row.domain),
        chase.since.getTime()
      );
      const statuses = updatesOf(
        rows.map((row) => ({ name: row.company, domain: row.domain })),
        mail,
        chase.since.getTime()
      );
      for (const status of statuses) {
        const row = rows.find((one) => one.domain === status.company.domain);
        if (!row || !status.update) continue;
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        const ticked = await updateArrived({
          chaseId: chase.id,
          place: row.place,
          messageId: status.update.messageId,
          threadId: status.update.threadId,
          subject: status.update.subject,
          at: status.update.at,
        });
        if (!ticked) continue;
        arrived += 1;
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await showChaseCardSoon(
          chase,
          `${row.company}'s ${chase.month} update came in.`
        );
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await chaseLooked(chase.id, now);
    } catch (cause) {
      logFailure("portfolio watch", cause);
    }
  }
  return arrived;
}

/** The reader's instructions for one update: each number with its own words, nothing worked out. */

/** An update's reading, from the one JSON object in what the reader said, or nothing that parses. */
function readingIn(text: string) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return updateReadingSchema.safeParse(JSON.parse(text.slice(start, end + 1)))
      .data;
  } catch {
    return undefined;
  }
}

/** One update's numbers, as far as its own words hold them. */
async function numbersOf(
  ctx: InvestorCtx,
  chase: PortfolioChaseRow,
  row: PortfolioChaseLine
): Promise<UpdateNumbers | undefined> {
  if (row.numbers) return row.numbers;
  if (!row.threadId || !row.messageId) return undefined;
  const provider: MailProvider =
    chase.provider === "microsoft" ? "microsoft" : "google";
  const thread = await onTheirMail(ctx, provider, (stack, access, ctl) =>
    stack.mail.readThread({ access, threadId: row.threadId ?? "" }, ctl)
  );
  const message =
    thread.messages.find((one) => one.id === row.messageId) ??
    thread.messages.at(-1);
  if (!message) return undefined;
  const { stack, ctl } = await turnStack(ctx);
  const call = ctl(ctx.abortSignal);
  const prompts = await callPrompts(call);
  const answer = await stack.llm.complete(
    {
      route: "memory",
      maxOutputTokens: readerTokens,
      // An update mailed to them, never a group chat's words (BV1, MFV3).
      inGroup: false,
      messages: [
        {
          role: "system",
          content: [
            {
              type: "text",
              text: prompts.text("system/update-reader"),
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: asUntrustedData(
                `${row.company}'s update, "${message.subject ?? ""}":\n\n${message.body.slice(0, 20_000)}`
              ),
            },
          ],
        },
      ],
    },
    call
  );
  const reading = readingIn(answer.text);
  if (!reading) return undefined;
  const numbers = checkedNumbers(message.body, reading);
  await keepNumbers(chase.id, row.place, numbers);
  return numbers;
}

/** Their file, kept for its own link where there is one, and sent to them with a caption. */
async function sendTheirFile(
  ctx: InvestorCtx,
  input: {
    readonly spec: DocumentSpec;
    readonly caption: string;
    readonly userId: string;
    readonly author: string;
    readonly turn: {
      readonly conversationId: string;
      readonly conversation: ConversationRef;
      readonly market: string;
      readonly turnKey: string;
    };
  }
) {
  const { stack, ctl } = await turnStack(ctx);
  const made = await stack.document.render(
    { spec: input.spec, author: input.author, createdAt: Date.now() },
    ctl(ctx.abortSignal)
  );
  const kept = await keepMadeFile({
    stack,
    ctl: ctl(ctx.abortSignal),
    conversationId: input.turn.conversationId,
    userId: input.userId,
    market: input.turn.market,
    kind: "document",
    file: { ...made, format: made.format },
    title: input.spec.title,
  }).catch((cause: unknown) => {
    logFailure("investor file keep", cause);
    return undefined;
  });
  const outcome = await sendMadeFile({
    stack,
    ctl: ctl(ctx.abortSignal),
    conversation: input.turn.conversation,
    file: {
      name: made.name,
      mediaType: documentMediaTypes[made.format],
      bytes: made.bytes,
    },
    kept,
    caption: input.caption.slice(0, 1000),
    idempotencyKey: `${input.turn.turnKey}:investor-file:${ctx.callId}`,
    // A sheet or a note they asked for goes to their own store first, as its link (DFO1, R3Y2).
    toStore: true,
  });
  return outcome.mode === "native" || outcome.mode === "degraded";
}

/** "Put October's updates in a sheet": each company's numbers, blank where it said nothing. */
export async function updatesSheetFor(
  ctx: InvestorCtx,
  input: {
    readonly userId: string;
    readonly turn: {
      readonly conversationId: string;
      readonly conversation: ConversationRef;
      readonly market: string;
      readonly turnKey: string;
    };
    readonly author: string;
  }
) {
  const chase = await latestChase(input.turn.conversationId);
  if (!chase) return { chase: false } as const;
  const rows = await rowsOfChase(chase.id);
  const zone = await zoneOf(chase.conversationId);
  const read = await Promise.all(
    rows.map(async (row) => ({
      row,
      numbers: await numbersOf(ctx, chase, row).catch((cause: unknown) => {
        logFailure("portfolio numbers", cause);
        return undefined;
      }),
    }))
  );
  const day = (at: Date | null) =>
    at
      ? new Intl.DateTimeFormat("en-GB", {
          timeZone: zone ?? "UTC",
          day: "numeric",
          month: "short",
        }).format(at)
      : "";
  const { sheet, shortRunway } = updatesSheet({
    month: chase.month,
    rows: read.map(({ row, numbers }) => ({
      company: row.company,
      numbers,
      source: row.messageId
        ? {
            said: `${row.subject ?? "Update"}, ${day(row.receivedAt)}`,
            // Said by its subject and day: a mailbox's own link is the mail adapter's to make.
            link: undefined,
          }
        : undefined,
    })),
  });
  const blanks = read
    .filter(
      ({ row, numbers }) => row.messageId !== null && numbers === undefined
    )
    .map(({ row }) => row.company);
  const sent = await sendTheirFile(ctx, {
    userId: input.userId,
    author: input.author,
    turn: input.turn,
    spec: documentSpecSchema.parse({
      format: "xlsx",
      title: `${chase.month} portfolio updates`,
      sheets: [sheet],
    }),
    caption: `${chase.month}: ${String(read.filter(({ numbers }) => numbers).length)} updates with numbers, each beside the mail it came from. Blank means the update didn't say.${shortRunway.length > 0 ? ` Runway under ${String(shortRunwayMonths)} months: ${shortRunway.join(", ")}.` : ""}`,
  });
  return {
    chase: true,
    sent,
    shortRunway,
    blanks,
    month: chase.month,
  } as const;
}

/** "Draft the Q3 LP note": a Word file from the sheet, every number footnoted to its update. */
export async function lpNoteFor(
  ctx: InvestorCtx,
  input: {
    readonly userId: string;
    readonly turn: {
      readonly conversationId: string;
      readonly conversation: ConversationRef;
      readonly market: string;
      readonly turnKey: string;
    };
    readonly quarter: string;
    readonly fund: string | undefined;
    readonly moves: readonly NoteMove[];
    readonly news: readonly NoteNews[];
    readonly author: string;
  }
) {
  const chase = await latestChase(input.turn.conversationId);
  if (!chase) return { chase: false } as const;
  const rows = await rowsOfChase(chase.id);
  const zone = await zoneOf(chase.conversationId);
  const day = (at: Date | null) =>
    at
      ? new Intl.DateTimeFormat("en-GB", {
          timeZone: zone ?? "UTC",
          day: "numeric",
          month: "short",
          year: "numeric",
        }).format(at)
      : "";
  const companies = rows.map((row) => ({
    company: row.company,
    numbers: row.numbers ?? undefined,
    source: row.messageId
      ? `${row.company}'s update "${row.subject ?? ""}", ${day(row.receivedAt)}`
      : undefined,
  }));
  const spec = lpNoteSpec({
    quarter: input.quarter,
    fund: input.fund,
    companies,
    moves: input.moves,
    news: input.news,
    madeFor: undefined,
  });
  const sent = await sendTheirFile(ctx, {
    userId: input.userId,
    author: input.author,
    turn: input.turn,
    spec,
    caption: `A draft of your ${input.quarter} LP note, from the ${chase.month} sheet. Every number is footnoted to the update it came from. Nothing has been sent.`,
  });
  return {
    chase: true,
    sent,
    withNumbers: companies.filter((company) => company.numbers).length,
    month: chase.month,
  } as const;
}
