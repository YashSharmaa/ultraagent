/**
 * Anything in becomes an action (bets C1, C2 and C5; GAP-49; decisions AC1 to AC9). A forward, a
 * photo of a bill or a poster, a business card or a screenshot of a chat comes back as one card of
 * next steps instead of a question: what it is, its values read by code with where they came from,
 * and our own buttons for that kind of thing. A reminder is set and a calendar file is sent in code
 * on a tap; anything that needs words (a reply, a payment asked again in their app, remembering
 * someone) goes on as the button says, which never carries a value from what they forwarded (AC1).
 *
 * The card is one living message (kind `checklist`), drawn from its row, that ticks in place.
 */
import {
  framedCut,
  framedFromPerson,
  framedFromRecord,
  framedTrimmed,
  framedWithoutEndMarks,
} from "@core/control-plane/registry/framed";
import { slotFromClock } from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import { isoDayOf } from "@core/money/model";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { forwardCard, photoCard, shareCard } from "@core/actions/card";
import type { CardContext, PhotoRead } from "@core/actions/card";
import { readsDayFirst, valuesIn } from "@core/actions/values";
import type { ReadAmount } from "@core/actions/values";
import { channelIdSchema } from "@core/control-plane/types";
import { ownEntry } from "@core/control-plane/decide";
import {
  checklistTag,
  drawChecklist,
  readChecklistKey,
  withRowState,
} from "@core/living/checklist";
import type { Checklist, RowAction } from "@core/living/checklist";
import type { ChannelEvent, ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import type { DecideQuestion, LlmContentPart } from "@core/ports/llm";
import { workerKinds } from "@core/orchestration/kinds";
import { reminderTask } from "@core/orchestration/routine-words";
import { asUntrustedData } from "@core/safety/untrusted";
import {
  anythingIn,
  anythingInCacheKey,
  anythingInThresholds,
  chosenKind,
  forwardArtifacts,
  forwardKinds,
  forwardQuestions,
  photoIntentArtifacts,
  photoIntentQuestions,
  photoKinds,
  yesFrom,
} from "@core/turn/questions";
import type { ForwardKind, PhotoKind } from "@core/turn/questions";
import { spokenClock, spokenDate } from "@core/turn/timezone/clock";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { scheduleConversationChannels } from "@db/schema/schedules";
import {
  expiringActionCards,
  keepActionCard,
  openActionCards,
  readActionCard,
  readActionCardById,
  saveActionCard,
} from "@db/services/action-cards";
import type { ActionCardRow } from "@db/services/action-cards";
import { outboundByKey } from "@db/services/living";
import { claimDoorEvent } from "@db/services/onboarding";
import {
  markBurstDispatched,
  openConversationTurn,
  settleConversationTurn,
  findChannelIdentity,
  zoneFactsOf,
} from "@db/services/messaging";
import { readConversationForProactive } from "@db/services/proactive";
import { createScheduledAgentJob } from "@db/services/scheduled-agent-jobs";
import { conversationIdFor, createTask, readTask } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { armReminder } from "@agent/lib/schedules/exact";
import { grantForKind } from "../errands/restart";
import { tickSoon } from "../orchestration/control";
import { turnPrompts } from "../registry/turn";
import { promptsFor } from "../registry/call";
import { silenceLaterFor } from "../orchestration/status";
import { sendOwed, sendRiders } from "./delivery";
import { offerDraftLink } from "./draft-links";
import { adoptLiving, editsInPlace, showLiving } from "./living";
import { auditLater, logFailure, newTraceId, traceMetric } from "./trace";
import { heldAsGroup } from "./group-calls";
import { callPrompts } from "@agent/lib/registry/call";

type Stack = ReturnType<typeof productionComposition.stackFor>;

const scheduleChannelSchema = z.enum(scheduleConversationChannels);

/** The decision layer answers in under half a second; past this there is no card, and a model runs. */
const askMs = 2500;
/** Reading a photo's values, where a person is waiting. */
const readPhotoMs = 15_000;

// Delivery ------------------------------------------------------------------------------------

async function placeOf(
  row: Pick<ActionCardRow, "conversationId" | "market" | "subjectHash">
) {
  const conversation = await readConversationForProactive(
    db,
    row.conversationId
  );
  const channel = channelIdSchema.safeParse(conversation?.channel);
  if (!conversation || !channel.success) return undefined;
  const ref: ConversationRef = {
    channel: channel.data,
    conversationId: conversation.providerConversationId,
    deliveryHint: conversation.deliveryHint ?? undefined,
  };
  const capabilities = await productionComposition
    .stackFor(row.market)
    .channel.capabilities(ref, {
      market: row.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: row.subjectHash,
    })
    .catch(() => undefined);
  return { ref, capabilities };
}

function drawn(row: ActionCardRow, now: number, buttons: boolean) {
  return drawChecklist(row.card, {
    buttons,
    expired: row.expiresAt.getTime() <= now,
  });
}

/**
 * Brings a card's message up to date: the first time as the turn's reply, threaded to what it
 * answers, and in place after. "plain" where the channel cannot change a message, so a tick is
 * said in a line of its own.
 */
export async function showActionCard(
  cardId: string,
  options: {
    readonly turnKey?: string | undefined;
    readonly inboundId?: bigint | undefined;
    readonly threadTo?: string | undefined;
  } = {}
): Promise<"sent" | "edited" | "unchanged" | "plain" | "waiting" | "refused"> {
  const row = await readActionCardById(db, cardId);
  if (!row) return "refused";
  const place = await placeOf(row);
  if (!place?.capabilities) return "refused";
  const buttons = place.capabilities.buttons.callback !== "none";
  const firstKey = `card:${row.id}:first`;
  const first = await outboundByKey(db, {
    conversationId: row.conversationId,
    key: firstKey,
  });
  if (first === undefined) {
    // The first send is the turn's own reply, so it threads and closes the turn like one.
    const render = drawn(row, Date.now(), buttons);
    const sent = await sendOwed({
      conversationId: row.conversationId,
      conversation: place.ref,
      market: row.market,
      subjectHash: row.subjectHash,
      key: firstKey,
      turnKey: options.turnKey,
      inboundId: options.inboundId,
      body: render.text,
      bubbles: [render.text],
      buttons: render.buttons,
      threadTo: options.threadTo,
    });
    if (sent !== "landed") return "refused";
    if (editsInPlace(place.capabilities)) {
      await adoptLiving({
        target: {
          conversationId: row.conversationId,
          conversation: place.ref,
          kind: "checklist",
          subjectId: row.id,
        },
        key: firstKey,
        content: render.content,
        text: render.text,
      });
      return "sent";
    }
    return "plain";
  }
  if (!editsInPlace(place.capabilities)) return "plain";
  const result = await showLiving({
    target: {
      conversationId: row.conversationId,
      conversation: place.ref,
      market: row.market,
      subjectHash: row.subjectHash,
      kind: "checklist",
      subjectId: row.id,
    },
    capabilities: place.capabilities,
    mayStart: true,
    async render() {
      const fresh = (await readActionCardById(db, row.id)) ?? row;
      return drawn(fresh, Date.now(), buttons);
    },
  });
  if (result === "sent" || result === "edited" || result === "unchanged") {
    return result;
  }
  return result === "waiting" || result === "busy" ? "waiting" : "refused";
}

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * One row of a card changed by code, and the card redrawn, waiting out the channel's gap between
 * edits a few times. False when the card had moved on since it was read.
 */
async function tickActionRow(
  row: ActionCardRow,
  number: number,
  change: Parameters<typeof withRowState>[2]
): Promise<boolean | "plain"> {
  const card = withRowState(row.card, number, change);
  if (!card) return false;
  const saved = await saveActionCard(db, {
    id: row.id,
    card,
    settled: drawChecklist(card, { buttons: false }).settled,
    expect: row.card,
    now: Date.now(),
  });
  if (!saved) return false;
  /* oxlint-disable eslint/no-await-in-loop -- Each try waits for the gap the last one met. */
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const shown = await showActionCard(row.id).catch((cause: unknown) => {
      logFailure("action card", cause);
      return "refused" as const;
    });
    if (shown === "plain") return "plain";
    if (shown !== "waiting") return true;
    await pause(1200);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return true;
}

// Actions in code -------------------------------------------------------------------------------

/** "Thu 4 Dec, 9 am", on their clock. */
function whenOn(at: number, zone: string | undefined) {
  if (zone === undefined) return new Date(at).toISOString().slice(0, 16);
  const clock = spokenClock(at, zone).replace(":00", "");
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
  }).format(at);
  return `${day} ${spokenDate(at, zone).replace(/(\d+) (\w{3})\w*/u, "$1 $2")}, ${clock}`;
}

/** A reminder to themselves, set in code with no question, as a reminder needs none (Y1). */
export async function setCardReminder(
  row: ActionCardRow,
  action: RowAction,
  zone: string | undefined
) {
  if (action.at === undefined || action.at <= Date.now()) return undefined;
  const channel = scheduleChannelSchema.safeParse(row.channel);
  if (!channel.success) return undefined;
  const what = cardReminderWhat(action);
  const job = await createScheduledAgentJob(
    accessScopeForUser(`better-auth:${row.userId}`),
    {
      conversationChannel: channel.data,
      conversationId: row.conversationId,
      market: row.market,
      missedRunPolicy: "run_latest",
      prompt: reminderTask(what),
      prompts: await promptsFor({ market: row.market }),
      say: `⏰ Reminder: ${what.words}.`,
      timeNamed: true,
      timing: { kind: "once", at: new Date(action.at).toISOString() },
    }
  );
  armReminder(job);
  // Their tap is the consent for it, kept with what it is.
  auditLater({
    type: "consent.recorded",
    actor: { kind: "user" },
    subject: row.subjectHash,
    market: row.market,
    channel: row.channel,
    target: { kind: "schedule", id: job.id },
    reasonCode: "proactive_requested",
  });
  return whenOn(action.at, zone);
}

/** A calendar file for their phone, made by the document port and sent only to them. */
async function sendCalendarFile(
  row: ActionCardRow,
  action: RowAction,
  ref: ConversationRef,
  zone: string | undefined
) {
  if (action.at === undefined) return false;
  const stack = productionComposition.stackFor(row.market);
  const ctl: Ctl = {
    market: row.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: row.subjectHash,
  };
  const title = (action.title ?? "Reminder").slice(0, 120);
  const day = (at: number) =>
    zone === undefined
      ? new Date(at).toISOString().slice(0, 10)
      : new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  const start = action.allDay
    ? day(action.at)
    : new Date(action.at).toISOString().replace(/\.\d{3}Z$/u, "Z");
  const { plane } = await productionComposition.source.effective();
  const rendered = await stack.document.render(
    {
      spec: {
        format: "ics",
        title,
        events: [
          action.allDay
            ? { title, start }
            : {
                title,
                start,
                end: new Date(action.at + 3_600_000)
                  .toISOString()
                  .replace(/\.\d{3}Z$/u, "Z"),
              },
        ],
      },
      author: plane.product.name,
      createdAt: Date.now(),
    },
    ctl
  );
  const sent = await sendOwed({
    conversationId: row.conversationId,
    conversation: ref,
    market: row.market,
    subjectHash: row.subjectHash,
    key: `card:${row.id}:calendar:${String(action.at)}`,
    body: `[calendar file] ${title}`,
    bubbles: [],
    file: {
      name: rendered.name,
      mediaType: rendered.mediaType,
      bytes: rendered.bytes,
      caption: "Open it to add it to your calendar.",
    },
  });
  return sent === "landed";
}

/**
 * A row's search, started in code as its own errand with its own #n and its own budget, beside the
 * others (decision AC7). It only reads: anything it finds that would book or buy is offered back to
 * them, and asks. Undefined when the market cannot start one, which leaves the row as it was.
 */
export async function startRowJob(
  row: ActionCardRow,
  action: RowAction,
  options: {
    readonly turnKey?: string | undefined;
    /** The turn's own stack, where a turn started it. */
    readonly stack?: Stack | undefined;
  } = {}
) {
  const words = rowJobWords(action);
  const asked = words.words;
  if (asked === "") return undefined;
  const kindName = action.jobKind ?? "research";
  const kind = workerKinds[kindName];
  const stack = options.stack ?? productionComposition.stackFor(row.market);
  const ctl: Ctl = {
    market: row.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: row.subjectHash,
  };
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, row.market);
  if (!market) return undefined;
  const grantedTools = await grantForKind(stack, ctl, kindName);
  // It came down to handing back what it has, so it could find nothing to hand back.
  if (grantedTools.length <= 1) return undefined;
  const label = asked.length > 60 ? `${asked.slice(0, 57)}...` : asked;
  const now = Date.now();
  const created = await createTask(db, {
    conversationId: row.conversationId,
    userId: row.userId,
    market: row.market,
    channel: row.channel,
    subjectHash: row.subjectHash,
    originTurnKey: options.turnKey,
    kind: kindName,
    label,
    // Their own words, heard from their voice note or tapped on our button.
    asked: [{ framed: words, read: "card" }],
    vouchedHosts: [],
    told: [{ framed: words, read: "card" }],
    prompts: await promptsFor({ market: row.market }),
    grantedTools,
    readOnly: kind.readOnly,
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt: new Date(now + kind.deadlineMs),
    askedMicros: kind.budgetMicros,
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212, PRG214).
    ceiling: productionComposition.spendFor(row.market, row.subjectHash),
    limits: market.tasks,
    traceIdFor: newTraceId,
    now,
    errand: { label, plan: { kind: kindName, label, vouchedHosts: [] } },
  });
  if (created.outcome === "refused") return undefined;
  silenceLaterFor(created.root.id);
  tickSoon();
  return {
    taskId: created.root.id,
    errandId: created.errand?.id,
    handle: created.errand?.handle,
  };
}

// Taps -------------------------------------------------------------------------------------------

type ChoiceEvent = Extract<ChannelEvent, { type: "choice.in" }>;

/**
 * A tap on a card's button. "handled" when code did it; `words` when it goes on as what the button
 * says, which a model then does; undefined when the tap is not one of ours. Only the card's own
 * person can act on it, and only on a row still open.
 */
export async function passActionCardTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | { readonly words: string } | undefined> {
  const { event } = input;
  const key = readChecklistKey(event.optionId);
  if (!key) return undefined;
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return "handled";
  const row = await readActionCard(db, { conversationId, tag: key.tag });
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!row || !identity || identity.userId !== row.userId) return "handled";
  // A provider's retry of this very tap does nothing twice (finding 214), as the other taps.
  if (!(await claimDoorEvent(db, channel, event.eventId))) return "handled";
  const say = (text: string) =>
    sendOwed({
      conversationId: row.conversationId,
      conversation: event.conversation,
      market: row.market,
      subjectHash: row.subjectHash,
      key: `card-tap:${event.eventId}`,
      body: text,
      bubbles: [text],
    });
  if (row.expiresAt.getTime() <= Date.now()) {
    await say("That card has run out. Say what you need and I'll pick it up.");
    return "handled";
  }
  const target = row.card.rows[key.row - 1];
  const action = target?.actions[key.action - 1];
  if (!target || !action) return "handled";
  if (target.state !== "open" && target.state !== "waiting") {
    await say("That one's done already.");
    return "handled";
  }
  traceMetric("action_card.tap", 1, {
    market: row.market,
    kind: action.kind,
    id: row.source,
  });
  // The card's own clock, the one its buttons were worked out on, else theirs as it stands.
  const zone = row.card.zone ?? (await zoneOf(row));
  if (action.kind === "job") {
    // The row is marked running first, on the card as this tap read it, so of two taps at once
    // only the one that moved it starts a job (finding 214).
    const claimedCard = withRowState(row.card, key.row, {
      state: "running",
      tick: "on it",
    });
    const claimed =
      claimedCard !== undefined &&
      (await saveActionCard(db, {
        id: row.id,
        card: claimedCard,
        settled: drawChecklist(claimedCard, { buttons: false }).settled,
        expect: row.card,
        now: Date.now(),
      }));
    if (!claimed) return "handled";
    const started = await startRowJob(row, action).catch((cause: unknown) => {
      logFailure("card job", cause);
      return undefined;
    });
    if (started === undefined) {
      // Nothing could start here: the row is open again, and a model hears the words, as a
      // typed message would.
      await saveActionCard(db, {
        id: row.id,
        card: row.card,
        settled: drawChecklist(row.card, { buttons: false }).settled,
        expect: claimedCard,
        now: Date.now(),
      }).catch((cause: unknown) => {
        logFailure("card job reopen", cause);
      });
      return { words: action.words ?? action.label };
    }
    await tickActionRow({ ...row, card: claimedCard }, key.row, {
      state: "running",
      tick:
        started.handle === undefined
          ? "on it"
          : `on it, #${String(started.handle)}`,
      taskId: started.taskId,
      errandId: started.errandId,
    });
    return "handled";
  }
  if (action.kind === "words") {
    // What it says goes on as theirs. It never carries a value from what they forwarded (AC1).
    await tickActionRow(row, key.row, { state: "done", tick: "asked" });
    return { words: action.words ?? action.label };
  }
  if (action.kind === "draft") {
    const turnKey = `card-draft:${event.eventId}`;
    const offered = await offerDraftLink({
      turn: {
        channel,
        conversationId: row.conversationId,
        conversation: event.conversation,
        market: row.market,
        route: "tools",
        turnKey,
        inboundId: 0n,
        subjectHash: row.subjectHash,
        wordsToSend: true,
      },
      key: turnKey,
      text: action.words ?? "",
    }).catch((cause: unknown) => {
      logFailure("card draft", cause);
      return { shown: false };
    });
    if (offered.shown) {
      await tickActionRow(row, key.row, {
        state: "done",
        tick: "ready to send",
      });
    } else {
      await say(action.words ?? "");
    }
    return "handled";
  }
  if (action.kind === "remind") {
    const when = await setCardReminder(row, action, zone).catch(
      (cause: unknown) => {
        logFailure("card reminder", cause);
        return undefined;
      }
    );
    if (when === undefined) {
      await say(
        "That reminder didn't set, and nothing changed. Say when you'd like it."
      );
      return "handled";
    }
    const ticked = await tickActionRow(row, key.row, {
      state: "done",
      tick: `set for ${when}`,
    });
    if (ticked === "plain") await say(`I'll remind you ${when}.`);
    return "handled";
  }
  // What is left is a calendar entry.
  const sent = await sendCalendarFile(
    row,
    action,
    event.conversation,
    zone
  ).catch((cause: unknown) => {
    logFailure("card calendar", cause);
    return false;
  });
  if (!sent) {
    await say(
      "The calendar file didn't go, and nothing changed. Try again in a moment."
    );
    return "handled";
  }
  await tickActionRow(row, key.row, {
    state: "done",
    tick: "calendar file sent",
  });
  return "handled";
}

/** Their clock, from the conversation the card is in. */
async function zoneOf(row: Pick<ActionCardRow, "conversationId">) {
  const facts = await zoneFactsOf(db, row.conversationId).catch(
    () => undefined
  );
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

// Making a card ----------------------------------------------------------------------------------

/** The decision layer, asked one judgment to a question. Undefined when it is late or failed. */
async function ask(
  stack: Stack,
  ctl: Ctl,
  input: {
    readonly family: "message" | "picture";
    readonly channel: ConversationRef["channel"];
    readonly content: readonly LlmContentPart[];
    /** The questions' seeds, which the turn's view of the registry words (decision PRG80). */
    readonly artifacts: readonly string[];
    readonly questions: (prompts: RegistryView) => readonly DecideQuestion[];
  }
) {
  try {
    // One view for the turn: a registry this process cannot read fails as the call does.
    const prompts = await turnPrompts({
      turnKey: ctl.trace?.turnKey,
      market: ctl.market,
      population: ctl.trace?.population,
    });
    const questions = input.questions(prompts);
    const result = await stack.llm.decide(
      {
        route: "triage",
        family: input.family,
        channel: input.channel,
        input: [{ role: "user", content: input.content }],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf(
          `${anythingInCacheKey}-${input.family}`,
          input.artifacts
        ),
      },
      {
        ...ctl,
        signal: AbortSignal.timeout(askMs),
        trace: ctl.trace && { ...ctl.trace, artifactSet: prompts.set },
      }
    );
    return result.answers;
  } catch (cause) {
    logFailure("anything in", cause);
    return undefined;
  }
}

/** The first JSON object in a model's text, parsed by the schema, or undefined. */
export function jsonIn<T>(text: string, schema: z.ZodType<T>): T | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const photoReadSchema = z.object({
  title: z.string().max(200).optional(),
  amount: z.number().nonnegative().optional(),
  currency: z.string().max(8).optional(),
  date: z.string().max(20).optional(),
  time: z.string().max(10).optional(),
  upi: z.string().max(320).optional(),
  name: z.string().max(120).optional(),
  phone: z.string().max(40).optional(),
  email: z.string().max(200).optional(),
  company: z.string().max(120).optional(),
  medicine: z.string().max(120).optional(),
  drafts: z
    .array(z.object({ label: z.string().max(40), text: z.string().max(1200) }))
    .max(3)
    .optional(),
});

const photoAsks: Readonly<Record<PhotoKind, string>> = {
  bill_or_payment:
    'Read the bill: {"title": who it is from or what it is for, in two to four words, "amount": the total to pay as a number, "currency": its ISO code, "date": the due date as YYYY-MM-DD, "upi": a UPI ID printed on it, if any}.',
  event_poster_or_ticket:
    'Read the event: {"title": its name in two to five words, "date": YYYY-MM-DD, "time": HH:MM in 24 hours if shown}.',
  business_card:
    'Read the card: {"name": the person\'s name, "company": their company, "phone": their phone number, "email": their email}.',
  medicine: '{"medicine": the medicine\'s name as printed}.',
  chat_screenshot:
    'Write three short replies the user could send next in this chat, in the chat\'s own language and tone, each a different approach (for example firm, friendly, and one that asks for what they want): {"drafts": [{"label": one or two words naming the approach, "text": the reply}]}.',
  product: "{}",
  document_or_form: "{}",
};

/** What a model reads off a photo, as JSON, held to a schema; nothing it says is an instruction. */
async function readPhoto(
  stack: Stack,
  ctl: Ctl,
  image: { readonly bytes: Uint8Array; readonly mediaType: string },
  kind: PhotoKind,
  /** Today's date, as the clock read it: slot text, made where it was read (PRG210). */
  today: SlotText,
  inGroup: boolean
): Promise<PhotoRead | undefined> {
  try {
    const result = await stack.llm.complete(
      {
        route: "vision",
        maxOutputTokens: 700,
        // A group's photo stays on OpenAI alone (BV1, MFV3).
        inGroup,
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: (await callPrompts(ctl)).text(
                  "system/action-card-photo",
                  { today }
                ),
              },
            ],
          },
          {
            role: "user",
            content: [
              { type: "text", text: photoAsks[kind] },
              { type: "image", mediaType: image.mediaType, bytes: image.bytes },
            ],
          },
        ],
      },
      { ...ctl, signal: AbortSignal.timeout(readPhotoMs) }
    );
    return jsonIn(result.text, photoReadSchema);
  } catch (cause) {
    logFailure("photo read", cause);
    return undefined;
  }
}

const marketCurrency = (market: string): ReadAmount["currency"] =>
  market === "in" ? "INR" : market === "au" ? "AUD" : "USD";

/** Reading a page someone shared, where a person is waiting. */
const readShareMs = 8000;

export interface CardBurst {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly stages: Readonly<Record<string, number>>;
  readonly zone: string | undefined;
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** The forwarded words of the burst, where it is only a forward. */
  readonly forwarded?: string | undefined;
  /** Their own words with it. */
  readonly ownWords: string;
  /** The one link, where the burst is only a link of theirs with no words (S-32). */
  readonly shared?: string | undefined;
  /** The one photo, where the burst is only a photo. */
  readonly photo?:
    | { readonly bytes: Uint8Array; readonly mediaType: string }
    | undefined;
  /** What the provider calls the message it answers, to thread the card to it. */
  readonly threadTo?: string | undefined;
}

/** Whether a market has this wave's cards on, as the gate reads its features. */
async function cardsOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  return {
    on: entry?.features.actionCards === true,
    moneyLastMile:
      entry?.features.moneyLastMile === true &&
      (entry.status === "internal" || entry.devOnly),
  };
}

/** Their own words are only a nod at what came in, such as "?" or "this", not a request of their own. */
export function onlyANod(words: string) {
  const trimmed = words.trim();
  return (
    trimmed === "" ||
    (trimmed.length <= 24 &&
      /^(?:\?+|this|see this|look|fyi|pls|please|handle (?:this|it)|sort (?:this|it)|help|kya karna hai|dekho)[?.!]*$/iu.test(
        trimmed
      ))
  );
}

/**
 * A card for what came in, sent as the turn's one reply with no model, or "not_mine" and nothing
 * said, where there is nothing a card can do: the turn then goes to a model as before.
 */
export async function answerWithActionCard(
  input: CardBurst
): Promise<"answered" | "not_mine"> {
  if (!onlyANod(input.ownWords)) return "not_mine";
  if (
    input.forwarded === undefined &&
    input.photo === undefined &&
    input.shared === undefined
  ) {
    return "not_mine";
  }
  const settings = await cardsOn(input.market);
  if (!settings.on) return "not_mine";
  const now = Date.now();
  const context: CardContext = {
    tag: checklistTag(randomBytes(8)),
    now,
    zone: input.zone,
    currency: marketCurrency(input.market),
    moneyLastMile: settings.moneyLastMile,
  };
  let made:
    | {
        readonly card: Checklist;
        readonly kind: string;
        readonly source: "forward" | "photo" | "share";
      }
    | undefined;
  if (input.forwarded !== undefined && input.forwarded.trim() !== "") {
    const text = input.forwarded.slice(0, 4000);
    const answers = await ask(input.stack, input.ctl, {
      family: "message",
      channel: input.conversation.channel,
      content: [
        {
          type: "text",
          text: asUntrustedData(
            JSON.stringify({
              forwarded: text,
              own_words: input.ownWords.slice(0, 300),
            })
          ),
        },
      ],
      artifacts: forwardArtifacts,
      questions: forwardQuestions,
    });
    const kind =
      answers === undefined
        ? undefined
        : chosenKind<ForwardKind>(
            answers,
            anythingIn.forwardKind,
            forwardKinds
          );
    if (
      answers !== undefined &&
      kind !== undefined &&
      (kind === "code_or_password" ||
        yesFrom(
          answers,
          anythingIn.forwardNextStep,
          anythingInThresholds.nextStepFrom
        ))
    ) {
      const card = forwardCard({
        kind,
        text,
        values: valuesIn(text, {
          now,
          zone: input.zone ?? "UTC",
          dayFirst: readsDayFirst(input.market),
          currency: context.currency,
        }),
        asksAssistant: yesFrom(
          answers,
          anythingIn.forwardAsksAssistant,
          anythingInThresholds.asksAssistantFrom
        ),
        context,
      });
      if (card) made = { card, kind, source: "forward" };
    }
  } else if (input.photo !== undefined) {
    const answers = await ask(input.stack, input.ctl, {
      family: "picture",
      channel: input.conversation.channel,
      content: [
        {
          type: "text",
          text: input.ownWords === "" ? "[a photo, no words]" : input.ownWords,
        },
        {
          type: "image",
          mediaType: input.photo.mediaType,
          bytes: input.photo.bytes,
        },
      ],
      artifacts: photoIntentArtifacts,
      questions: photoIntentQuestions,
    });
    const kind =
      answers === undefined
        ? undefined
        : chosenKind<PhotoKind>(answers, anythingIn.photoKind, photoKinds);
    if (
      answers !== undefined &&
      kind !== undefined &&
      kind !== "product" &&
      kind !== "document_or_form" &&
      yesFrom(
        answers,
        anythingIn.photoNextStep,
        anythingInThresholds.nextStepFrom
      )
    ) {
      const read = await readPhoto(
        input.stack,
        input.ctl,
        input.photo,
        kind,
        slotFromClock(isoDayOf(now, "UTC")),
        await heldAsGroup(input.conversationId)
      );
      const card =
        read === undefined ? undefined : photoCard({ kind, read, context });
      if (card) made = { card, kind, source: "photo" };
    }
  }
  if (input.shared !== undefined && made === undefined) {
    // A link of theirs with no words: the page's own markup says whether it is a product or a place.
    const page = await input.stack.pageRead
      .read(
        { url: input.shared },
        { ...input.ctl, signal: AbortSignal.timeout(readShareMs) }
      )
      .catch((cause: unknown) => {
        logFailure("shared link", cause);
        return undefined;
      });
    const card =
      page?.media === undefined
        ? undefined
        : shareCard({
            url: input.shared,
            media: page.media,
            pageText: page.text,
            context,
          });
    if (card && page?.media)
      made = { card, kind: page.media.kind, source: "share" };
  }
  if (!made) return "not_mine";
  const row = await keepActionCard(db, {
    conversationId: input.conversationId,
    userId: input.userId,
    market: input.market,
    channel: input.conversation.channel,
    subjectHash: input.subject,
    source: made.source,
    kind: made.kind,
    card: made.card,
    now,
  });
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "card", triage: made.kind, card: made.source },
  });
  const shown = await showActionCard(row.id, {
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    threadTo: input.threadTo,
  }).catch((cause: unknown) => {
    logFailure("action card", cause);
    return "refused" as const;
  });
  if (shown === "refused") return "not_mine";
  traceMetric("action_card.sent", 1, {
    market: input.market,
    kind: made.kind,
    id: made.source,
  });
  await markBurstDispatched(db, input.turnKey);
  await settleConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("card turn", cause);
  });
  // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
  // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
  await sendRiders({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
  }).catch((cause: unknown) => {
    logFailure("riders", cause);
  });
  return "answered";
}

// The sweep ---------------------------------------------------------------------------------------

/**
 * Ticks a card's rows whose jobs have ended, and settles cards whose time is up (decision AC7). The
 * sweep calls it each minute, so a row says it is done within a minute of its job, in place; the
 * job's own result still goes as a new message, which notifies.
 */
export async function refreshActionCards(now = Date.now()) {
  const moving = await openActionCards(db, { now, limit: 50 }).catch(() => []);
  /* oxlint-disable eslint/no-await-in-loop -- A few cards a minute, one after another. */
  for (const row of moving) {
    let card = row.card;
    for (const [index, each] of row.card.rows.entries()) {
      if (each.state !== "running" || each.taskId === undefined) continue;
      const task = await readTask(db, each.taskId).catch(() => undefined);
      if (!task) continue;
      const ended =
        task.status === "done"
          ? "done"
          : task.status === "failed" || task.status === "cancelled"
            ? "failed"
            : undefined;
      if (ended === undefined) continue;
      const handle = /#\d+/u.exec(each.tick ?? "")?.[0];
      card =
        withRowState(card, index + 1, {
          state: ended,
          tick:
            ended === "done"
              ? handle === undefined
                ? "found, see above"
                : `found, see ${handle}`
              : task.status === "cancelled"
                ? "stopped"
                : "didn't work",
        }) ?? card;
    }
    if (card === row.card) continue;
    const saved = await saveActionCard(db, {
      id: row.id,
      card,
      settled: drawChecklist(card, { buttons: false }).settled,
      expect: row.card,
      now,
    }).catch(() => false);
    if (saved) {
      await showActionCard(row.id).catch((cause: unknown) => {
        logFailure("card tick", cause);
      });
    }
  }
  const expired = await expiringActionCards(db, { now, limit: 50 }).catch(
    () => []
  );
  for (const row of expired) {
    const saved = await saveActionCard(db, {
      id: row.id,
      card: row.card,
      settled: true,
      expect: row.card,
      now,
    }).catch(() => false);
    if (saved) {
      await showActionCard(row.id).catch((cause: unknown) => {
        logFailure("card expiry", cause);
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * What a card's reminder is for, as the card's row keeps it: the record's words, with no end mark,
 * as "Remind them:" is followed (registry batch 7b, decision PRG239).
 */
export function cardReminderWhat(action: Pick<RowAction, "title" | "label">) {
  return framedWithoutEndMarks(framedFromRecord(action.title ?? action.label));
}

/**
 * What a row's job is asked and told: their own words, heard from their voice note or tapped on
 * our button, as the card's row keeps them, framed as theirs where the row is read (PRG238), trimmed
 * and cut as they always were.
 */
export function rowJobWords(action: Pick<RowAction, "words" | "label">) {
  return framedCut(
    framedTrimmed(framedFromPerson(action.words ?? action.label)),
    600
  );
}
