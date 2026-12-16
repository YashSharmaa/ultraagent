/**
 * "Triage this week's deal flow" (8G; GAP-90, W-31 to W-33, W-47). The decks in their mailbox since
 * a time are found and each becomes a row at once, so every one is accounted for from the start;
 * then each deck is read by a job of its own, whole, under its own limits, so one
 * message's limits never cut a deck short and one bad file never stops the rest. A job claims its
 * deck under a lease, so a restart or a second replica takes up only what was left (the minute's
 * schedule, `agent/schedules/investors.ts`). The card in their chat changes in place as decks are
 * read, and ends ranked against their thesis. Facts stand only where the deck's own words hold
 * them (`core/investors/decks.ts`), and they go nowhere but that card (G13).
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { ButtonRows, ConversationRef } from "@core/ports/channel";
import type { MailMessage, MailMessageSummary } from "@core/ports/mail";
import {
  checkedFacts,
  deckReadingSchema,
  drawDealCard,
} from "@core/investors/decks";
import type { DeckFacts } from "@core/investors/decks";
import type { ThesisCriteria } from "@core/investors/thesis";
import { sniffMedia } from "@core/media/sniff";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import {
  claimDeck,
  createDealFlowRun,
  dealFlowRunsReading,
  decksOfRun,
  deckRowOf,
  finishDeck,
  giveUpDecks,
  readDealFlowRun,
  readThesis,
  settleDealFlowRun,
} from "@db/services/investors";
import type {
  DealFlowDeckRow,
  DealFlowRunRow,
  NewDeck,
} from "@db/services/investors";
import { readConversationForProactive } from "@db/services/proactive";
import { editsInPlace, showLiving } from "@agent/lib/messaging/living";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { mayWorkFor } from "@agent/lib/messaging/proactive";
import {
  afterSeconds,
  offTurn,
  onTheirMail,
  receivedAt,
  senderOf,
} from "./mail";
import type { InvestorCtx, MailProvider } from "./mail";
import { callPrompts } from "@agent/lib/registry/call";

/** Decks a run reads at most: a heavy week, with room. */
const mostDecks = 30;
/** Mails searched per query. */
const searchMost = 50;
/** Jobs that read at once, for one run. */
const readersAtOnce = 4;
/** One deck's own limits: the file, its words, and the time its job may take. */
const deckBytes = 25 * 1024 * 1024;
const deckChars = 80_000;
const deckJobMs = 120_000;
const readerTokens = 900;

const deckFile = /\.(?:pdf|pptx)$/iu;
const docsendLink = /https:\/\/(?:www\.)?docsend\.com\/view\/[A-Za-z0-9]+/iu;

/** The searches that find decks: a file attached, or a DocSend link. */
function deckQueries(provider: MailProvider, since: number) {
  return provider === "google"
    ? [
        `in:inbox after:${afterSeconds(since)} has:attachment`,
        `in:inbox after:${afterSeconds(since)} docsend.com`,
      ]
    : ["hasattachments:true", "docsend.com"];
}

/** Each deck one mail holds: its files, or its DocSend link where it has no file. */
function decksIn(message: MailMessage): NewDeck[] {
  const sender = senderOf(message.from);
  const at = receivedAt(message.date, Date.now());
  const base = {
    messageId: message.id,
    threadId: message.threadId,
    sender: sender.shown,
    senderAddress: sender.address,
    subject: (message.subject ?? "").slice(0, 200),
    receivedAt: at,
  };
  const files = message.attachments
    .filter((attachment) => deckFile.test(attachment.filename))
    .map((attachment): NewDeck =>
      Object.assign({}, base, {
        attachmentId: attachment.attachmentId,
        fileName: attachment.filename.slice(0, 200),
        docsendUrl: undefined,
      })
    );
  if (files.length > 0) return files;
  const link = docsendLink.exec(message.body)?.[0];
  return link
    ? [
        {
          ...base,
          attachmentId: undefined,
          fileName: "DocSend link",
          docsendUrl: link,
        },
      ]
    : [];
}

/** The decks their mailbox holds since a time: none of their own sent mail, each once. */
export async function findDecks(
  ctx: InvestorCtx,
  provider: MailProvider,
  since: number
): Promise<NewDeck[]> {
  const found = await Promise.all(
    deckQueries(provider, since).map((text) =>
      onTheirMail(ctx, provider, (stack, access, ctl) =>
        stack.mail.search({ access, text, maxResults: searchMost }, ctl)
      )
    )
  );
  const threads = new Map<string, MailMessageSummary>();
  for (const summary of found.flat()) {
    if (summary.labels.includes("SENT")) continue;
    if (receivedAt(summary.date, since) < since) continue;
    threads.set(summary.threadId, summary);
  }
  const decks: NewDeck[] = [];
  const ids = [...threads.keys()];
  /* oxlint-disable eslint/no-await-in-loop -- A few threads at a time, so a big week stays under the mailbox's rate. */
  for (
    let start = 0;
    start < ids.length && decks.length < mostDecks;
    start += 5
  ) {
    const read = await Promise.all(
      ids.slice(start, start + 5).map((threadId) =>
        onTheirMail(ctx, provider, (stack, access, ctl) =>
          stack.mail.readThread({ access, threadId }, ctl)
        ).catch((cause: unknown) => {
          logFailure("deal flow thread", cause);
          return undefined;
        })
      )
    );
    for (const thread of read) {
      for (const message of thread?.messages ?? []) {
        if (message.labels.includes("SENT")) continue;
        decks.push(...decksIn(message));
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return decks.slice(0, mostDecks);
}

async function placeOf(run: DealFlowRunRow) {
  const conversation = await readConversationForProactive(
    db,
    run.conversationId
  );
  const channel = channelIdSchema.safeParse(conversation?.channel);
  if (!conversation || !channel.success) return undefined;
  const ref: ConversationRef = {
    channel: channel.data,
    conversationId: conversation.providerConversationId,
    deliveryHint: conversation.deliveryHint ?? undefined,
  };
  const capabilities = await productionComposition
    .stackFor(run.market)
    .channel.capabilities(ref, {
      market: run.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: run.subjectHash,
    })
    .catch(() => undefined);
  return { ref, capabilities };
}

/**
 * Whether the agent's browser may open a DocSend link for them here (N4, N6): a run at `internal`,
 * a founder's or a closed-beta tester's beside them, who get what the founders get (the founders'
 * decision of 2026-12-08, EON1, opening it to testers).
 */
async function docsendInBrowser(market: string) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.status === "internal";
}

async function cardOf(
  run: DealFlowRunRow,
  buttons: boolean,
  buttonsAtMost: number | undefined
) {
  const thesis = await readThesis(run.userId);
  const rows = (await decksOfRun(run.id)).map(deckRowOf);
  const drawn = drawDealCard({
    tag: run.tag,
    rows,
    criteria: thesis?.criteria ?? emptyCriteria,
    docsendAtInternal: await docsendInBrowser(run.market),
    buttons,
    buttonsAtMost,
  });
  const rowsOfButtons: ButtonRows = drawn.buttons.map((row) =>
    row.map((button) => ({ kind: "callback" as const, ...button }))
  );
  return {
    text: drawn.text,
    content: drawn.text,
    buttons: rowsOfButtons.length > 0 ? rowsOfButtons : undefined,
    settled: run.status !== "reading" && drawn.settled,
  };
}

const emptyCriteria: ThesisCriteria = {
  stages: [],
  sectors: [],
  geographies: [],
  currency: "USD",
  exclude: [],
};

/**
 * The card, sent the first time and changed in place after. Where a channel cannot change a
 * message, it goes once when the run is done, so nobody gets a message per deck.
 */
async function showDealCard(
  runId: string,
  options: { readonly final?: boolean } = {}
) {
  const run = await readDealFlowRun(runId);
  if (!run) return "gone";
  const place = await placeOf(run);
  if (!place?.capabilities) return "refused";
  const buttons = place.capabilities.buttons.callback !== "none";
  const buttonsAtMost = place.capabilities.buttons.maxPerMessage;
  if (!editsInPlace(place.capabilities)) {
    if (run.status === "reading" && options.final !== true) return "waiting";
    const card = await cardOf(run, buttons, buttonsAtMost);
    const sent = await sendOwed({
      conversationId: run.conversationId,
      conversation: place.ref,
      market: run.market,
      subjectHash: run.subjectHash,
      key: `deal-flow:${run.id}:card`,
      body: card.text,
      bubbles: [card.text],
      buttons: card.buttons,
    });
    return sent === "landed" ? "plain" : "refused";
  }
  return showLiving({
    target: {
      conversationId: run.conversationId,
      conversation: place.ref,
      market: run.market,
      subjectHash: run.subjectHash,
      kind: "work",
      subjectId: run.id,
    },
    capabilities: place.capabilities,
    mayStart: true,
    async render() {
      const fresh = (await readDealFlowRun(runId)) ?? run;
      return cardOf(fresh, buttons, buttonsAtMost);
    },
  });
}

/** How long a card waits for the channel's gap between edits, and how many times it tries. */
const cardRetryMs = 1200;
const cardTries = 4;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/**
 * The card shown, waiting out the channel's gap between edits (Telegram's 3 s) or another call's
 * hold on it a few times, as 7G's ticks do, since nothing else would show this change later: what
 * is drawn is read from the rows each time, so the last try shows the last change.
 */
async function showDealCardSoon(
  runId: string,
  options: { readonly final?: boolean } = {}
) {
  /* oxlint-disable eslint/no-await-in-loop -- Each try waits out the gap the one before met. */
  for (let attempt = 1; attempt <= cardTries; attempt += 1) {
    const shown = await showDealCard(runId, options).catch((cause: unknown) => {
      logFailure("deal flow card", cause);
      return "refused" as const;
    });
    if (shown !== "waiting" && shown !== "busy") return shown;
    if (attempt < cardTries) await pause(cardRetryMs);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return "waiting" as const;
}

/** The card's change, behind a tool's answer: nothing waits on it. */
export function refreshDealCard(
  runId: string,
  options: { readonly final?: boolean } = {}
) {
  void showDealCardSoon(runId, options);
}

/** The reader's instructions. The deck is data, and every value comes with its own words. */

/** The deck's reading, from the one JSON object in what the reader said, or nothing that parses. */
function readingIn(text: string) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return deckReadingSchema.safeParse(JSON.parse(text.slice(start, end + 1)))
      .data;
  } catch {
    return undefined;
  }
}

type DeckOutcome =
  | { readonly state: "read"; readonly facts: DeckFacts }
  | { readonly state: "failed"; readonly failure: string };

/** One deck, whole: its bytes from their mailbox, its words, and what stood of the reading. */
async function readOneDeck(
  run: DealFlowRunRow,
  deck: DealFlowDeckRow
): Promise<DeckOutcome> {
  const provider: MailProvider =
    run.provider === "microsoft" ? "microsoft" : "google";
  const owner = {
    userId: run.userId,
    market: run.market,
    subjectHash: run.subjectHash,
    provider,
    ms: deckJobMs,
  };
  const attachmentId = deck.attachmentId;
  if (!attachmentId) return { state: "failed", failure: "gone" };
  let bytes: Uint8Array;
  try {
    bytes = await offTurn(owner, async (stack, access, ctl) => {
      if (!stack.mail.readAttachment) {
        throw new PortError(
          "connector.unsupported",
          "No file can be read here."
        );
      }
      return stack.mail.readAttachment(
        {
          access,
          messageId: deck.messageId,
          attachmentId,
          maxBytes: deckBytes,
        },
        ctl
      );
    });
  } catch (cause) {
    if (cause instanceof PortError && cause.code === "mail.too_large") {
      return { state: "failed", failure: "too_large" };
    }
    if (cause instanceof PortError && cause.code === "connector.not_found") {
      return { state: "failed", failure: "gone" };
    }
    throw cause;
  }
  const stack = productionComposition.stackFor(run.market);
  const ctl = {
    market: run.market,
    signal: AbortSignal.timeout(deckJobMs),
    correlationHash: run.subjectHash,
  };
  const family = sniffMedia(bytes).family;
  let text: string;
  try {
    if (family === "pdf") {
      text = (
        await stack.media.checkPdf(
          { bytes, maxMs: 30_000, maxTextChars: deckChars },
          ctl
        )
      ).text;
    } else if (family === "zip") {
      text = (
        await stack.media.extractText(
          {
            bytes,
            format: "zip",
            maxChars: deckChars,
            maxInflatedBytes: 120 * 1024 * 1024,
            maxMs: 30_000,
          },
          ctl
        )
      ).text;
    } else {
      return { state: "failed", failure: "unreadable" };
    }
  } catch (cause) {
    if (cause instanceof PortError && cause.code === "media.encrypted") {
      return { state: "failed", failure: "locked" };
    }
    if (cause instanceof PortError && cause.code.startsWith("media.")) {
      return { state: "failed", failure: "unreadable" };
    }
    throw cause;
  }
  if (text.trim().length < 20)
    return { state: "failed", failure: "unreadable" };
  const answer = await stack.llm.complete(
    {
      route: "memory",
      maxOutputTokens: readerTokens,
      // A deck's own words, never a group chat's (BV1, MFV3).
      inGroup: false,
      messages: [
        {
          role: "system",
          content: [
            {
              type: "text",
              text: (await callPrompts(ctl)).text("system/deck-reader"),
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: asUntrustedData(
                `The deck, ${deck.fileName}, from ${deck.sender}:\n\n${text}`
              ),
            },
          ],
        },
      ],
    },
    ctl
  );
  const reading = readingIn(answer.text);
  if (!reading) return { state: "failed", failure: "unreadable" };
  return {
    state: "read",
    facts: checkedFacts({
      reading,
      deck: text,
      fileName: deck.fileName,
      sender: deck.sender,
    }),
  };
}

/** Runs being read in this process, so one run never has two sets of readers here. */
const reading = new Set<string>();

/**
 * Reads a run's decks, a few jobs at a time, each claiming one deck and finishing it, then the card
 * once more. A job that throws leaves its deck to its lease, so it is tried again, at most three
 * times in all, and then said as unreadable.
 */
async function readDeals(runId: string) {
  if (reading.has(runId)) return;
  reading.add(runId);
  try {
    const run = await readDealFlowRun(runId);
    if (run?.status !== "reading") return;
    // Nothing of theirs is read for someone paused, stopped, under age or in a crisis pause
    // (A2B5); their stop ends the run itself (`stopDealFlowsOf`).
    const standing = await mayWorkFor({ conversationId: run.conversationId });
    if (standing.action !== "send") return;
    let lastShown = 0;
    const refresh = async () => {
      if (Date.now() - lastShown < 3000) return;
      lastShown = Date.now();
      await showDealCard(runId).catch((cause: unknown) => {
        logFailure("deal flow card", cause);
      });
    };
    const reader = async () => {
      /* oxlint-disable eslint/no-await-in-loop -- Each job takes the next deck once it has finished one. */
      for (;;) {
        const current = await readDealFlowRun(runId);
        if (current?.status !== "reading") return;
        const deck = await claimDeck(runId, Date.now());
        if (!deck) return;
        const started = Date.now();
        try {
          const outcome = await readOneDeck(current, deck);
          await finishDeck(deck.id, outcome);
          traceMetric("deal_flow.deck", 1, {
            market: current.market,
            kind: outcome.state,
            id: String(Math.round((Date.now() - started) / 1000)),
          });
        } catch (cause) {
          logFailure("deal flow deck", cause);
        }
        await refresh();
      }
      /* oxlint-enable eslint/no-await-in-loop */
    };
    await Promise.all(Array.from({ length: readersAtOnce }, reader));
    await giveUpDecks(runId, Date.now());
    // The last change often lands inside the gap after the one before, so it waits it out.
    if (await settleDealFlowRun(runId)) {
      await showDealCardSoon(runId, { final: true });
    }
  } finally {
    reading.delete(runId);
  }
}

/** Begin a run: every deck accounted for at once, the card sent, and the jobs set going. */
export async function startDealFlow(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly provider: MailProvider;
  readonly since: number;
  readonly decks: readonly NewDeck[];
}) {
  const run = await createDealFlowRun({ ...input, now: Date.now() });
  await showDealCard(run.id).catch((cause: unknown) => {
    logFailure("deal flow card", cause);
  });
  // The jobs go on after the turn has answered; the minute's schedule takes up whatever a
  // restart left (`resumeDealFlows`).
  void readDeals(run.id).catch((cause: unknown) => {
    logFailure("deal flow", cause);
  });
  return run;
}

/** After a restart, or on another replica: every run still reading is taken up again. */
export async function resumeDealFlows() {
  const runs = await dealFlowRunsReading();
  await Promise.all(
    runs.map((run) =>
      readDeals(run.id).catch((cause: unknown) => {
        logFailure("deal flow resume", cause);
      })
    )
  );
  return runs.length;
}
