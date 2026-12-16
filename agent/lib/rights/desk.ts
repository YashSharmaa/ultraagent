/**
 * A person's rights over what we hold, whichever way they asked: a whole message at the door, or
 * a tool a model called because they worded it another way. Everything said here is written by
 * this code from our own records, and goes by the door, so what a model has in its context,
 * or wants to say, is not what they hear. A copy of what is said is not kept anywhere: the
 * transcript gets one line saying that it was said. See docs/architecture.md section 14.
 */
import { randomBytes, createHash } from "node:crypto";
import { freezeCounts } from "../usage/count";
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { regimeTable } from "@config/regimes";
import { ageModeNow } from "@core/compliance/blocks";
import { storePeriods } from "@core/rights/store-periods";
import { ownEntry } from "@core/control-plane/decide";
import type { ChannelId } from "@core/control-plane/types";
import { everyBubbleLanded } from "@core/ports/channel";
import type { ConversationRef, Outcome } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { consentStanding, consentScopes } from "@core/rights/consent";
import type { ConsentScope, ConsentSource } from "@core/rights/consent";
import { channelNameOf } from "@core/rights/copy";
import type { RightsCopy } from "@core/rights/copy";
import { knownList, momentListLine } from "@core/memory/known-list";
import { momentOf } from "@core/memory/moments";
import {
  asSaidToThem,
  dayOnClock,
  isHealthLine,
  memoryEntries,
  memoryToday,
} from "@core/rights/memory";
import type { MemoryEntry } from "@core/rights/memory";
import {
  foldsInAnswer,
  recordLine,
  rowsThatCouldBe,
  typesOfKind,
} from "@core/rights/record-words";
import type { AskedWhether } from "@core/rights/record-words";
import { rightsTimer } from "@core/rights/timer";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { listAuditEventsForSubject } from "@db/services/audit/ledger";
import { identitiesOfPerson } from "@db/services/proactive";
import { zoneOfUser } from "@db/services/memory-documents";
import {
  bodiesOfSteeredTurn,
  findConversationId,
  finishOutboundMessage,
  reserveOutboundMessage,
  recordTurnProgress,
} from "@db/services/messaging";
import { openTasksOfConversation } from "@db/services/tasks";
import { removeMemoryEntries } from "@db/services/retention";
import {
  closeRightsRequest,
  createExportLink,
  openRightsRequest,
  readWhatWeHold,
  recordConsent,
} from "@db/services/rights";
import type { RightsKind } from "@db/services/rights";
import { publicOrigin } from "@shared/environment/origin";
import { accessScopeForUser } from "@shared/identity/access-scope";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed, withNoticeIfDue } from "@agent/lib/messaging/delivery";
import { oneReplyIn } from "@agent/lib/messaging/one-reply";
import { subjectHash } from "@agent/lib/messaging/subject";
import {
  auditLater,
  currentTrace,
  logFailure,
} from "@agent/lib/messaging/trace";

export interface RightsPerson {
  readonly userId: string;
  readonly workspaceId: string;
  readonly subject: string;
  readonly channel: ChannelId;
  readonly market: string;
  readonly conversation: ConversationRef;
  /** A tool runs outside the webhook's scope, so a turn's trace has to come along by hand. */
  readonly traceId?: string | undefined;
}

export function personFromIdentity(input: {
  readonly userId: string;
  readonly channel: ChannelId;
  readonly senderId: string;
  readonly market: string;
  readonly conversation: ConversationRef;
}): RightsPerson {
  return {
    userId: input.userId,
    workspaceId: accessScopeForUser(`better-auth:${input.userId}`).workspaceId,
    subject: subjectHash(input.channel, input.senderId),
    channel: input.channel,
    market: input.market,
    conversation: input.conversation,
  };
}

/** The person a turn is about. The principal says who, and the attributes say the rest. */
export function personFromTurn(
  turn: TurnAttributes,
  principalId: string
): RightsPerson {
  const userId = principalId.replace(/^better-auth:/u, "");
  return {
    userId,
    workspaceId: accessScopeForUser(`better-auth:${userId}`).workspaceId,
    subject: turn.subjectHash,
    channel: turn.channel,
    market: turn.market,
    conversation: turn.conversation,
    traceId: turn.traceId,
  };
}

const copyOf = (): RightsCopy => controlPlane.copy.rights;

function fill(template: string, values: Readonly<Record<string, string>> = {}) {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{{${key}}}`, value),
    fillName(controlPlane, template)
  );
}

/**
 * Their own clock, for the days an answer says (MEM-LOCAL-DAY): `today` decides which dated lines
 * an answer about what we remember holds, a line good until Friday being in it through their
 * Friday and not after, and `dayOf` is the day something on the record happened, as they count
 * days. Where nothing says where they are, today is anywhere on Earth's, so no line is left out
 * early, and a day on the record is UTC's, as their memory page shows it.
 */
async function theirClock(person: Pick<RightsPerson, "userId">) {
  const now = Date.now();
  const zone = await zoneOfUser(db, person.userId, now);
  return {
    today: memoryToday(now, zone),
    dayOf: (at: Date) => dayOnClock(at.getTime(), zone ?? "UTC"),
  };
}

/** A message a person can read in a chat is not one long enough to hold all of this. */
const bubbleChars = 1800;

function bubblesOf(text: string) {
  const bubbles: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    if (current !== "" && current.length + line.length + 1 > bubbleChars) {
      bubbles.push(current);
      current = line;
    } else {
      current = current === "" ? line : `${current}\n${line}`;
    }
  }
  if (current !== "") bubbles.push(current);
  return bubbles;
}

interface Told {
  readonly landed: boolean;
  readonly ids: readonly string[];
  /** A provider said to wait this long, and it may go then. See `retryRightsAnswers`. */
  readonly retryAfter?: string | undefined;
}

const nobodyHeard: Told = { landed: false, ids: [] };

/**
 * Says this to them, whatever their market's status, because someone in a closed market still
 * has every right to know and to leave, and nothing here needs a model.
 */
export async function tellPerson(
  person: Pick<RightsPerson, "channel" | "market" | "subject" | "conversation">,
  key: string,
  text: string
): Promise<Told> {
  const door = await openDoor(productionComposition, person.channel);
  if (!door) return nobodyHeard;
  const { text: said, landed } = await withNoticeIfDue(
    person.conversation,
    text,
    "say_so",
    person.market
  );
  const ctl: Ctl = {
    market: "door",
    signal: AbortSignal.timeout(20_000),
    correlationHash: person.subject,
    trace: currentTrace(),
  };
  const outcomes: Outcome[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- In order, or they would read it out of order. */
  for (const [index, bubble] of bubblesOf(said).entries()) {
    outcomes.push(
      ...(await door.tell(
        person.conversation,
        bubble,
        { idempotencyKey: `${key}:${String(index)}`, dismissPrompt: true },
        ctl
      ))
    );
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const told = everyBubbleLanded(outcomes);
  if (told) landed();
  return {
    landed: told,
    ids: outcomes.flatMap((outcome) =>
      "id" in outcome && outcome.id ? [outcome.id] : []
    ),
    retryAfter: outcomes.flatMap((outcome) =>
      outcome.mode === "blocked" && outcome.reason === "rate"
        ? [outcome.retryAfter ?? ""]
        : []
    )[0],
  };
}

/**
 * Whether a record answer rides in the turn's one message (JM4): one reply holds in the market, the
 * turn is no crisis turn, the answer is one bubble, and the turn holds more than one message of
 * theirs, read as `deliverText` reads it for BST1. A read that fails is one message: it goes now.
 */
async function ridesWithTheRest(turn: TurnAttributes, text: string) {
  if (!oneReplyIn(turn.market) || turn.crisis === true) return false;
  if (bubblesOf(text).length !== 1) return false;
  const bodies = await bodiesOfSteeredTurn(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
  }).catch((cause: unknown) => {
    logFailure("burst size", cause);
    return [];
  });
  return bodies.length > 1;
}

/**
 * Said from inside a turn, as that turn's answer. The row this leaves is what stops anything
 * the model goes on to write from reaching them, in `deliverText`, and it holds one line
 * saying an answer was given, and not the answer.
 */
export async function answerInTurn(
  turn: TurnAttributes,
  person: RightsPerson,
  /** What this answers, in the key and on the row. It does not have to be a kind of request. */
  kind: string,
  text: string
) {
  const key = `${turn.turnKey}:reply:rights-${kind}`;
  const reserved = await reserveOutboundMessage(db, {
    conversationId: turn.conversationId,
    channel: turn.channel,
    idempotencyKey: key,
    turnKey: turn.turnKey,
    body: `[answered from the record: ${kind}]`,
  });
  // A retry of a step that already spoke.
  if (reserved === undefined) return true;
  // Beside other messages of theirs the model goes on to answer (BST1), where one reply holds, it
  // rides in that answer's one message, ahead of it, and goes alone as the turn settles if nothing
  // carries it (RBC5); held, only its row's send holds the words, until it goes (JM4).
  if (await ridesWithTheRest(turn, text)) {
    const held = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      key,
      reserved,
      body: text,
      bubbles: [text],
      threadTo: turn.threadTo,
      ride: "turn",
    }).catch((cause: unknown) => {
      logFailure("rights answer", cause);
      return undefined;
    });
    if (held === "deferred" || held === "landed") return true;
  }
  const said = await tellPerson(person, key, text).catch((cause: unknown) => {
    logFailure("rights answer", cause);
    return nobodyHeard;
  });
  await finishOutboundMessage(
    db,
    reserved,
    said.landed ? "sent" : "failed",
    said.ids
  );
  return said.landed;
}

// The timer -------------------------------------------------------------------------------

/** On the record and on a clock from the moment it is asked, whichever way it was asked. */
export async function openRequest(
  person: RightsPerson,
  kind: RightsKind,
  status: "asked" | "approved" | "running"
) {
  const openedAt = Date.now();
  const market = ownEntry(controlPlane.markets, person.market);
  const id = await openRightsRequest(db, {
    kind,
    status,
    subjectHash: person.subject,
    userId: person.userId,
    workspaceId: person.workspaceId,
    channel: person.channel,
    market: person.market,
    providerConversationId: person.conversation.conversationId,
    deliveryHint: person.conversation.deliveryHint,
    timer: rightsTimer({
      regimes: regimeTable,
      marketRegimes: market?.regimes ?? [],
      openedAt,
    }),
    openedAt: new Date(openedAt),
  });
  auditLater({
    type: "rights.request_opened",
    actor: { kind: "user" },
    subject: person.subject,
    market: person.market,
    channel: person.channel,
    reasonCode: kind,
    target: { kind: "rights_request", id },
    traceId: person.traceId ?? currentTrace()?.traceId,
    dedupeKey: `rights:${id}:opened`,
  });
  return id;
}

export async function closeRequest(
  person: Pick<RightsPerson, "subject" | "market" | "channel" | "traceId">,
  id: string,
  kind: RightsKind,
  outcome: string,
  receiptId?: string
) {
  await closeRightsRequest(db, id, { outcome, at: new Date(), receiptId });
  auditLater({
    type: "rights.request_closed",
    actor: { kind: "system" },
    subject: person.subject,
    market: person.market,
    channel: person.channel,
    traceId: person.traceId ?? currentTrace()?.traceId,
    reasonCode: kind,
    decision: outcome,
    target: { kind: "rights_request", id },
    dedupeKey: `rights:${id}:closed`,
  });
}

// What we hold ----------------------------------------------------------------------------

const consentWords = {
  ai_processing: "consentAi",
  proactive: "consentProactive",
  health_facts: "consentHealth",
  proactive_help: "consentHelp",
  checkins: "consentCheckins",
} as const satisfies Readonly<Record<ConsentScope, keyof RightsCopy>>;

const profileFields = [
  ["firstName", "first name"],
  ["lastName", "last name"],
  ["email", "email"],
  ["phone", "phone"],
  ["dateOfBirth", "date of birth"],
  ["addressLine1", "address"],
  ["addressLine2", "address"],
  ["city", "city"],
  ["region", "region"],
  ["postalCode", "postal code"],
  ["countryCode", "country"],
] as const;

/**
 * "What do you remember about me?", in a short list, from what is saved and nothing else: what
 * they said apart from what was worked out, the rules they set, what is still being carried, and
 * how to ask for the rest. Someone asking this wants what is remembered, and a page of consents
 * and retention periods is not an answer to it. Asked for, that page is one message away.
 */
export async function whatWeRememberText(person: RightsPerson) {
  const copy = copyOf();
  const held = await readWhatWeHold(db, {
    userId: person.userId,
    workspaceId: person.workspaceId,
    subjectHash: person.subject,
  });
  const market = ownEntry(controlPlane.markets, person.market);
  if (market !== undefined && ageModeNow(market, Date.now()) !== "full") {
    return `${fill(copy.rememberOff)} ${fill(copy.rememberTail)}`;
  }
  const { today } = await theirClock(person);
  const remembered = held.memoryDocuments.flatMap((document) =>
    memoryEntries(document).filter(
      (entry) => entry.until === undefined || entry.until >= today
    )
  );
  const conversationId = await findConversationId(
    db,
    person.channel,
    person.conversation.conversationId
  );
  const running =
    conversationId === undefined
      ? []
      : await openTasksOfConversation(db, conversationId).catch(
          (): readonly [] => []
        );
  const lines = knownList({
    entries: remembered,
    open: [
      ...running.map(({ label }) => ({ title: label })),
      ...held.work.flatMap(({ content }) =>
        content?.status === "active" || content?.status === "waiting"
          ? [{ title: content.title, nextStep: content.nextStep }]
          : []
      ),
    ],
    recipes: held.siteRecipes,
    copy,
  });
  if (lines.length === 0) {
    return `${fill(copy.rememberNone)} ${fill(copy.rememberTail)}`;
  }
  return [...lines.map((line) => fill(line)), fill(copy.rememberTail)].join(
    "\n"
  );
}

/** One line of the full record: what it is, what it says, and what it used to say. */
function rememberedLine(entry: MemoryEntry, copy: RightsCopy) {
  // Something coming up reads as its words and its day, never as its tag.
  const moment = momentOf(entry);
  if (moment) return `${String(entry.index)}. ${momentListLine(moment, copy)}`;
  const label =
    entry.kind === "rule"
      ? `${copy.knowMemoryRule} `
      : entry.kind === "inferred"
        ? `${copy.knowMemoryInferred} `
        : "";
  const earlier = entry.earlier.map(({ until, text }) =>
    fill(copy.knowMemoryEarlier, { date: until, text })
  );
  const notes = [...(entry.until ? [`until ${entry.until}`] : []), ...earlier];
  return `${String(entry.index)}. ${label}${asSaidToThem(entry.text)}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`;
}

/**
 * Everything, from where it is all kept, and nothing else. A fact that has run out is not in
 * this because a read does not return it, and the purge takes it for good.
 */
export async function whatWeHoldText(person: RightsPerson) {
  const copy = copyOf();
  const held = await readWhatWeHold(db, {
    userId: person.userId,
    workspaceId: person.workspaceId,
    subjectHash: person.subject,
  });
  const market = ownEntry(controlPlane.markets, person.market);
  const memoryOff =
    market !== undefined && ageModeNow(market, Date.now()) !== "full";
  const { today, dayOf } = await theirClock(person);
  const remembered = held.memoryDocuments.flatMap((document) =>
    memoryEntries(document).filter(
      (entry) => entry.until === undefined || entry.until >= today
    )
  );
  const identity = held.identities.find(
    (row) => row.channel === person.channel
  );
  const profile = held.profile;
  const fields = profile
    ? profileFields.flatMap(([key, name]) => {
        const value = profile[key];
        return value ? [`${name} ${value}`] : [];
      })
    : [];
  const titles = held.work.flatMap((row) =>
    row.content ? [row.content.title] : []
  );
  const standing = consentStanding(held.consent);
  const consentLines = consentScopes.map((scope) => {
    const what = fill(copy[consentWords[scope]]);
    const now = standing[scope];
    if (now.state === "none") return fill(copy.consentNone, { what });
    return fill(
      now.state === "given" ? copy.consentGiven : copy.consentWithdrawn,
      { what, date: dayOf(now.since) }
    );
  });
  const year = (
    await Promise.all(
      (await hashesOfPerson(person)).map((hash) =>
        listAuditEventsForSubject(db, {
          subjectHash: hash,
          since: new Date(Date.now() - 366 * 24 * 60 * 60 * 1000),
          limit: 1000,
          types: ["send.third_party"],
        })
      )
    )
  ).flat();
  const passedOn = year.filter((row) => row.type === "send.third_party").length;
  const memoryLines =
    remembered.length > 0
      ? [
          copy.knowMemoryHeading,
          ...remembered.map((entry) => rememberedLine(entry, copy)),
        ]
      : [memoryOff ? copy.knowMemoryOff : copy.knowMemoryNone];
  return [
    copy.knowHeading,
    fill(copy.knowAccount, { channel: channelNameOf(person.channel) }),
    ...(identity?.phoneE164
      ? [fill(copy.knowNumber, { ending: identity.phoneE164.slice(-4) })]
      : []),
    ...memoryLines,
    ...(fields.length > 0
      ? [fill(copy.knowProfile, { fields: fields.join(", ") })]
      : []),
    ...(titles.length > 0
      ? [fill(copy.knowWork, { names: titles.join(", ") })]
      : []),
    held.messageCount > 0 && held.oldestMessageAt
      ? fill(copy.knowMessages, {
          count: String(held.messageCount),
          date: dayOf(held.oldestMessageAt),
          days: String(market?.retention.messagesDays ?? 90),
        })
      : copy.knowMessagesNone,
    copy.knowConsentHeading,
    ...consentLines,
    ...(passedOn > 0
      ? [fill(copy.knowDisclosures, { count: String(passedOn) })]
      : []),
    copy.knowTail,
  ]
    .map((text) => fill(text))
    .join("\n");
}

const newestShown = 20;

/**
 * "What did you do?", from the ledger and from nowhere else. Every row it holds about them gets
 * a line, read or not, and nothing that is not a row can get one, whatever a model remembers
 * doing. This is the whole reason the ledger exists from a person's side of it.
 */
export async function whatWeDidText(
  person: Pick<RightsPerson, "subject" | "userId">
) {
  const copy = copyOf();
  const { dayOf } = await theirClock(person);
  // Every chat of theirs, as one record, newest first (finding 65).
  const rows = (
    await Promise.all(
      (await hashesOfPerson(person)).map((hash) =>
        listAuditEventsForSubject(db, { subjectHash: hash, limit: 1000 })
      )
    )
  )
    .flat()
    .toSorted((one, other) => other.at.getTime() - one.at.getTime());
  if (rows.length === 0) return fill(copy.didNone);
  const worthALine = rows.filter((row) => !foldsInAnswer(row.type));
  const folded = rows.length - worthALine.length;
  const shown = worthALine.slice(0, newestShown);
  return [
    copy.didHeading,
    ...shown.map((row) => `${dayOf(row.at)}: ${recordLine(row)}`),
    ...(folded > 0 ? [fill(copy.didFolded, { count: String(folded) })] : []),
    ...(worthALine.length > shown.length
      ? [
          fill(copy.didMore, {
            count: String(worthALine.length - shown.length),
          }),
        ]
      : []),
  ]
    .map((text) => fill(text))
    .join("\n");
}

/** The asking chat's hash and every other chat of the same account's (finding 65). */
async function hashesOfPerson(
  person: Pick<RightsPerson, "subject" | "userId">
) {
  const identities = await identitiesOfPerson(db, {
    userId: person.userId,
  }).catch(() => []);
  return [
    ...new Set([
      person.subject,
      ...identities.map((identity) =>
        subjectHash(identity.channel, identity.externalId)
      ),
    ]),
  ];
}

/**
 * "Did you send that correction?", from the ledger alone: a plain no when nothing on it could be
 * that, and otherwise the rows that could, since a row does not say what it was about. Asked
 * that, the whole record buried the answer in nine lines and never said no (decision WQ1).
 */
export async function whetherWeDidText(
  person: Pick<RightsPerson, "subject" | "userId">,
  kind: AskedWhether
) {
  const copy = copyOf();
  const { dayOf } = await theirClock(person);
  // Under every chat of theirs (finding 65), and only the types that could be it (finding 59).
  const subjects = await hashesOfPerson(person);
  const rows = (
    await Promise.all(
      subjects.map((hash) =>
        listAuditEventsForSubject(db, {
          subjectHash: hash,
          limit: 1000,
          types: typesOfKind(kind),
        })
      )
    )
  )
    .flat()
    .toSorted((one, other) => other.at.getTime() - one.at.getTime());
  const could = rowsThatCouldBe(kind, rows);
  if (could.length === 0) {
    const none = {
      sent: copy.didNotSent,
      paid: copy.didNotPaid,
      booked: copy.didNotBooked,
      updated: copy.didNotUpdated,
    }[kind];
    return fill(none);
  }
  return [
    fill(copy.didMaybe, { count: String(could.length) }),
    ...could
      .slice(0, newestShown)
      .map((row) => `${dayOf(row.at)}: ${recordLine(row)}`),
  ]
    .map((text) => fill(text))
    .join("\n");
}

// A copy of it ----------------------------------------------------------------------------

const exportLinkMinutes = storePeriods.exportLinkMinutes;

export function exportTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * A link that opens a page, and a button on that page that fetches the file. So a preview
 * bot that fetches every link it sees reads a page with nothing on it and uses nothing up. The
 * token goes to them and nowhere else: its hash is what is kept, and no model sees either. Only
 * on an address a phone can open: everywhere else the file itself goes (`exportGoesAsFile`, LK4),
 * and this is never reached (LK6).
 */
export async function makeExportLink(
  person: RightsPerson,
  /** It has been asked already, and this is another go at telling them. */
  asked?: string
) {
  const origin = publicOrigin();
  if (origin === undefined) {
    throw new Error("An export link needs an address a phone can open.");
  }
  const requestId = asked ?? (await openRequest(person, "export", "running"));
  const token = randomBytes(32).toString("base64url");
  await createExportLink(db, {
    tokenHash: exportTokenHash(token),
    requestId,
    userId: person.userId,
    expiresAt: new Date(Date.now() + exportLinkMinutes * 60_000),
  });
  return {
    requestId,
    text: fill(copyOf().exportLink, {
      url: `${origin}/rights/export/${token}`,
      minutes: String(exportLinkMinutes),
    }),
  };
}

// Consent ---------------------------------------------------------------------------------

/** One entry on the consent ledger and one row on the audit ledger, whoever wrote either. */
export async function noteConsent(input: {
  readonly subject: string;
  readonly channel: string;
  readonly market?: string | undefined;
  readonly scope: ConsentScope;
  readonly action: "given" | "withdrawn";
  readonly source: ConsentSource;
  readonly template?: string | undefined;
}) {
  await recordConsent(db, {
    subjectHash: input.subject,
    channel: input.channel,
    market: input.market,
    scope: input.scope,
    action: input.action,
    source: input.source,
    template: input.template,
  });
  auditLater({
    type: input.action === "given" ? "consent.recorded" : "consent.revoked",
    actor: { kind: "user" },
    subject: input.subject,
    market: input.market,
    channel: input.channel,
    reasonCode: input.scope,
    detail: input.template ? { consentTemplate: input.template } : undefined,
  });
  // Withdrawing AI processing counts nothing more, and freezes what was counted (D14).
  if (input.action === "withdrawn" && input.scope === "ai_processing") {
    freezeCounts(input.subject);
  }
}

/**
 * They took back their say on health facts. It holds from this moment: nothing more goes in
 * without asking, and every line recall treats as one comes out of what is remembered: one kept
 * with the health tag, and one the word list reads, in any wording it has had (`isHealthLine`).
 */
export async function withdrawHealthConsent(
  person: RightsPerson,
  source: ConsentSource
) {
  await noteConsent({
    subject: person.subject,
    channel: person.channel,
    market: person.market,
    scope: "health_facts",
    action: "withdrawn",
    source,
  });
  const removed = await removeMemoryEntries(db, {
    workspaceId: person.workspaceId,
    // What it used to say counts too: a correction does not make an old diagnosis any less one.
    drop: isHealthLine,
  });
  return fill(copyOf().withdrewHealth, { count: String(removed) });
}

/** For the end of a turn: a deletion was asked for in it, and this runs once it has settled. */
export async function noteErasureRequested(
  turn: TurnAttributes,
  requestId: string
) {
  await recordTurnProgress(db, turn.turnKey, {
    tags: { erasure_requested: requestId },
  });
}
