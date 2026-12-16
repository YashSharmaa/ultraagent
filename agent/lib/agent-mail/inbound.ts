/**
 * Mail to the agent's own address (decisions AM1 to AM14, AMH1 to AMH6). A verified webhook says a
 * mail arrived for one of our addresses. The address is guessable (`<handle>.ua@`), so it keeps
 * nobody out by itself. It is fetched only for an address someone holds (or changed away from in
 * the last 30 days), and read only when it is theirs: from one of their own listed addresses and
 * our receiving server confirms that, or forwarded by one of their mailboxes by itself, as the
 * forwarding provider's ARC seal and the envelope show (AM10), or a reply to the reply address of
 * a mail sent for them (its tag), from someone it went to (AM12). A stranger who guessed the
 * address is turned away before any model reads a word (AMH5). Then
 * it is filed: a model proposes facts and only those found word for word in the mail or its
 * attachments are kept (AM6, AM11). A filed trip or bill is followed by a monitor (AM14). The
 * person hears one line in their own direct chat. Nothing filed is ever an instruction, and
 * nothing is sent back to whoever wrote it: a turned-away mail is only counted. The one exception
 * is a mail the person wrote to their agent themselves (EMC1, `message.ts`): from an address they
 * said yes to writing from in their chat (EMC14), its raw message proving its From domain, that it
 * was written to this address, and that it is new (EMC13). Only its own words are their message.
 */
import { productionComposition } from "@compose/production";
import { agentMailMessages } from "@config/settings";
import { promptsFor } from "@agent/lib/registry/call";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import {
  decideInbound,
  localPartOn,
  mailboxOf,
  replyTagOn,
} from "@core/agent-mail/address";
import {
  attachmentLimits,
  attachmentsToRead,
  readAttachment,
} from "@core/agent-mail/attachments";
import type { AttachmentSkip } from "@core/agent-mail/attachments";
import {
  filedFactsSchema,
  filedLine,
  filingMessages,
  groundedFiling,
  parseProposal,
} from "@core/agent-mail/filing";
import type {
  AttachmentWords,
  FiledFacts,
  FiledKind,
} from "@core/agent-mail/filing";
import { decideOwnMessage, provenOwnMail } from "@core/agent-mail/own-message";
import type { UnprovedReason } from "@core/agent-mail/own-message";
import { acknowledgementFiling, replyFiling } from "@core/agent-mail/replies";
import { shownWords } from "@core/monitors/check";
import type { AgentMailNotice, InboundMail } from "@core/ports/agent-mail";
import type { InboundWebhook } from "@core/ports/channel";
import { scanForCards } from "@core/safety/card-guard";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  directChatOf,
  fileItem,
  listUnnotifiedFiled,
  mailMessageKept,
  mailMessageKnown,
  mailMessagesSince,
  markFiledNotified,
  noteTurnedAway,
  ownerOfLocalPart,
  senderIsListed,
  senderWrites,
  sentWithTag,
  stripUntoldReplyWords,
  wasFiled,
} from "@db/services/agent-mail";
import { erasureUnderway } from "@db/services/rights";
import { reachPerson } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { auditLater, logFailure } from "../messaging/trace";
import { followFiled, followingOf } from "../monitors/filed";
import { takeAsMessage, tellHeld } from "./message";
import type { MailTurns } from "./message";

const dayMs = 24 * 60 * 60 * 1000;
/** How long a held line is still worth saying, and how long a reply's words wait to be (C3A3). */
const untoldEdgeMs = 2 * dayMs;
const fetchLimitMs = 15_000;
/** The mail read again, its raw message fetched and its DKIM key looked up, together (EMC13). */
const proofLimitMs = 15_000;
const filingLimitMs = 30_000;
const filingTokens = 600;
/** One attachment's fetch and read, together. */
const attachmentLimitMs = 20_000;

/**
 * The keyed hash a sender is listed under, of the mailbox it names: every spelling of one Gmail
 * account is one key. The address itself is never stored.
 */
export function senderHashOf(address: string) {
  return subjectHash("agent-mail-sender", mailboxOf(address));
}

/** The keyed hash a recipient of a sent mail is kept as, so a reply from them is known (AM12). */
export function recipientHashOf(address: string) {
  return subjectHash("agent-mail-recipient", mailboxOf(address));
}

type Outcome =
  | "filed"
  | "duplicate"
  | "turned_away"
  | "nobody"
  | "gone"
  /** Theirs, written by them: a message in their own chat (EMC1). */
  | "message"
  /**
   * Theirs, left unread: past a cap, and they hear so (EMC7), or before their chat can take a
   * message (EMC9), on the ledger.
   */
  | "held";

/** A model's reading of the mail, or nothing: a mail it could not read files under its subject. */
async function proposeFiling(
  market: string,
  subject: string,
  mail: {
    readonly subject: string;
    readonly text: string;
    readonly attachments: readonly AttachmentWords[];
  }
) {
  try {
    const { text } = await productionComposition.stackFor(market).llm.complete(
      {
        route: "memory",
        messages: filingMessages(await promptsFor({ market }), mail),
        // A mail to their own address, never a group chat's words (BV1, MFV3).
        inGroup: false,
        maxOutputTokens: filingTokens,
      },
      {
        market,
        signal: AbortSignal.timeout(filingLimitMs),
        correlationHash: subject,
      }
    );
    return parseProposal(text);
  } catch (cause) {
    logFailure("agent mail filing", cause);
    return undefined;
  }
}

/**
 * The words of what is attached, read as a chat file is (decision AM11): PDFs and documents only,
 * three at most, each fetched by itself and dropped if it fails. What was left unread is counted.
 */
async function readAttachments(
  market: string,
  subject: string,
  mail: InboundMail
) {
  const chosen = attachmentsToRead(mail.attachments);
  const attached = mail.attachments.filter((each) => !each.inline).length;
  const stack = productionComposition.stackFor(market);
  const words: AttachmentWords[] = [];
  const skips: AttachmentSkip[] = [];
  for (const attachment of chosen) {
    const ctl = {
      market,
      signal: AbortSignal.timeout(attachmentLimitMs),
      correlationHash: subject,
    };
    try {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- Three at most, one at a time, each under its own limit. */
      const bytes = await stack.agentMail.fetchAttachment(
        {
          mailId: mail.id,
          attachmentId: attachment.id,
          maxBytes: attachmentLimits.maxBytes,
        },
        ctl
      );
      if (!bytes) {
        skips.push("too_large");
        continue;
      }
      /* oxlint-disable-next-line eslint/no-await-in-loop -- As above. */
      const reading = await readAttachment(bytes, stack.media, ctl);
      if (reading.outcome === "read") words.push(reading.words);
      else skips.push(reading.reason);
    } catch (cause) {
      logFailure("agent mail attachment", cause);
      skips.push("unreadable");
    }
  }
  return {
    words,
    unread: attached - words.length,
    cardRemoved: skips.includes("card"),
  };
}

/** The words a filed item is told in, from config's copy. */
function filedText(
  plane: ControlPlane,
  item: {
    readonly kind: FiledKind;
    readonly facts: FiledFacts;
    readonly following?: "trip" | "bill" | "order" | undefined;
    readonly cardRemoved?: boolean | undefined;
  }
) {
  const copy = plane.copy.agentMail;
  if (item.kind === "reply") {
    const who = item.facts.sender ?? "Someone";
    const subject = shownWords(item.facts.subject, 100);
    const words = item.facts.words?.trim() ?? "";
    // The line carries what they wrote, once, as theirs (C3A3, ruling R2): nothing to offer later,
    // since the words are not kept past this. Nothing above the quote says so instead.
    const template =
      subject === undefined
        ? words === ""
          ? copy.repliedEmptyNoSubject
          : copy.repliedNoSubject
        : words === ""
          ? copy.repliedEmpty
          : copy.replied;
    const line = fillName(
      plane,
      template
        .replaceAll("{{who}}", who)
        .replaceAll("{{subject}}", subject ?? "")
    );
    // Their words go in last and as they are, so nothing in them is read as a placeholder of ours
    // or as a replacement pattern. A line with no place for them (an override kept from before
    // C3A3, "Want the gist?") still carries them, after it: they are stripped once told (C3V5).
    return words === "" || line.includes("{{words}}")
      ? line.replaceAll("{{words}}", () => words)
      : `${line}\n\n${words}`;
  }
  const line = copy.filed.replaceAll(
    "{{what}}",
    filedLine(item.kind, item.facts)
  );
  const after = [
    item.following === "trip" ? copy.followTrip : undefined,
    item.following === "bill" ? copy.followBill : undefined,
    item.cardRemoved ? copy.attachmentCard : undefined,
  ].filter((part) => part !== undefined);
  if (after.length === 0) return fillName(plane, line);
  // The filed line has no full stop of its own, as it is often all there is.
  const ended = /[.!?]$/u.test(line) ? line : `${line}.`;
  return fillName(plane, [ended, ...after].join(" "));
}

/**
 * The one line that says what was filed, in their own direct chat. A line held back by quiet
 * hours or the day's cap is tried again by the sweep, and goes once (decision AM6).
 */
async function tellFiled(item: {
  readonly id: string;
  readonly userId: string;
  readonly kind: FiledKind;
  readonly facts: FiledFacts;
}) {
  const chat = await directChatOf(db, item.userId);
  if (!chat) return;
  const { plane } = await productionComposition.source.effective();
  const text = filedText(plane, {
    ...item,
    following: await followingOf(item.userId, item.id).catch(() => undefined),
    cardRemoved: item.facts.cardRemoved === true,
  });
  const reply = item.kind === "reply";
  const outcome = await reachPerson({
    kind: "report",
    conversationId: chat.conversationId,
    // Stored as `proactive:agent-mail:reply:<id>`, which reads back as the sender's words (C3A3).
    key: reply ? `agent-mail:reply:${item.id}` : `filed:${item.id}`,
    text,
    askedForThisTime: false,
    // Someone else's words, relayed as they wrote them, in one bubble: our own lines' screens and
    // voice do not touch them (ruling R5). Quiet hours and the cap still hold it, as a report.
    theirWords: reply,
  });
  // Sent, or held by the provider in a row the outbound sweep sends: either way it is on its way.
  if (
    "outcome" in outcome &&
    (outcome.outcome === "sent" || outcome.outcome === "deferred")
  ) {
    await markFiledNotified(db, item.id);
  }
  // Dropped for good, such as after a stop: nothing to try again.
  if ("action" in outcome && outcome.action === "drop") {
    await markFiledNotified(db, item.id);
  }
}

/**
 * Filed in the last two days and not yet told. The messaging sweep runs this. A reply untold past
 * that edge is not said any more, so its words go first (C3A3): the store keeps a reply's words
 * only until they are passed on, and never past 2 days.
 */
export async function retryFiledNotices() {
  const edge = new Date(Date.now() - untoldEdgeMs);
  await stripUntoldReplyWords(db, { before: edge });
  const { filed: rows, lost } = await listUnnotifiedFiled(db, {
    since: edge,
    limit: 50,
  });
  // A filing whose facts no key we hold opens can never be told: it goes, counted by its place and
  // never its words, and the rest are told as ever (DAR13).
  for (const row of lost) {
    logFailure("fields at rest", row.why);
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One row at a time, each under its own lock. */
    await markFiledNotified(db, row.id).catch((cause: unknown) => {
      logFailure("agent mail notice", cause);
    });
  }
  let told = 0;
  for (const row of rows) {
    const facts = filedFactsSchema.safeParse(row.facts);
    if (!facts.success) continue;
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One person at a time, each with their own caps. */
    await tellFiled({ ...row, facts: facts.data }).catch((cause: unknown) => {
      logFailure("agent mail notice", cause);
    });
    told += 1;
  }
  return told;
}

/** Whose address of ours a mail came to, and the reply tag on it, if any. */
async function ownerOf(addresses: readonly string[], domain: string) {
  for (const address of addresses) {
    const local = localPartOn(address, domain);
    if (local === undefined) continue;
    /* oxlint-disable-next-line eslint/no-await-in-loop -- A mail names one or two of ours, and the first held is the one. */
    const owner = await ownerOfLocalPart(db, local);
    if (owner) return { owner, tag: replyTagOn(address, domain) };
  }
  return undefined;
}

/** Whether a reply's sender is one the mail its tag names went to (decision AM12). */
async function replyFromRecipient(
  userId: string,
  tag: string | undefined,
  from: string
) {
  if (tag === undefined) return false;
  const sent = await sentWithTag(db, { userId, tag });
  if (!sent || !Array.isArray(sent.recipients)) return false;
  return sent.recipients.includes(recipientHashOf(from));
}

/**
 * Whether a mail came to the reply address of a mail we sent for them, from anyone (ae-r1, AE7):
 * the tag names a mail of ours. Proof it answers our mail, never that a person wrote it.
 */
async function answersOurMail(userId: string, tag: string | undefined) {
  if (tag === undefined) return false;
  return (await sentWithTag(db, { userId, tag })) !== undefined;
}

/** One mail, for one of our addresses. */
async function acceptNotice(
  notice: AgentMailNotice,
  domain: string,
  turns: MailTurns
): Promise<Outcome> {
  const found = await ownerOf(notice.to, domain);
  // An address nobody holds: nothing is fetched, and there is nobody to count it against.
  if (!found) return "nobody";
  const { owner } = found;
  if (await erasureUnderway(db, owner.userId)) return "nobody";
  const chat = await directChatOf(db, owner.userId);
  if (!chat) return "nobody";
  const market = chat.market;
  const subject = subjectHash(chat.channel, chat.externalId);
  const { plane } = await productionComposition.source.effective();
  const featureOn =
    ownEntry(plane.markets, market)?.features.agentEmail === true;
  const turnAway = async (reason: string) => {
    await noteTurnedAway(db, owner.userId);
    auditLater({
      type: "agent_mail.turned_away",
      actor: { kind: "system" },
      subject,
      market,
      reasonCode: reason,
    });
    return "turned_away" as const;
  };
  if (!featureOn) return turnAway("feature_off");
  // Filed, or taken as their message, already: a redelivery is the same mail, and is never counted
  // against its own limit as a new one (EMC7).
  if (
    (await wasFiled(db, owner.userId, notice.id)) ||
    (await mailMessageKept(db, { userId: owner.userId, sourceId: notice.id }))
  ) {
    return "duplicate";
  }
  const ctl = {
    market,
    signal: AbortSignal.timeout(fetchLimitMs),
    correlationHash: subject,
  };
  const mail = await productionComposition
    .stackFor(market)
    .agentMail.fetchInbound(notice.id, ctl);
  if (!mail) return "gone";
  // The tag on whichever of their addresses it came to, as the mail itself lists them.
  const tag =
    found.tag ??
    mail.to
      .filter((address) => localPartOn(address, domain) === owner.localPart)
      .map((address) => replyTagOn(address, domain))
      .find((each) => each !== undefined);
  const forward = mail.forwardedBy;
  const verdict = decideInbound({
    listed: await senderIsListed(db, owner.userId, senderHashOf(mail.from)),
    senderAuth: mail.senderAuth,
    autoSubmitted: mail.autoSubmitted,
    // Its own value, so a receipt a machine generated is filed, and a machine's reply never is (92).
    autoSubmittedKind: mail.autoSubmittedKind,
    featureOn,
    // Forwarded to this person's address, by a mailbox on their list.
    forwardedByThem:
      forward !== undefined &&
      localPartOn(forward.to, domain) === owner.localPart &&
      (await senderIsListed(db, owner.userId, senderHashOf(forward.address))),
    replyFromRecipient: await replyFromRecipient(owner.userId, tag, mail.from),
    answersOurMail: await answersOurMail(owner.userId, tag),
    fromOurDomain: mail.from.endsWith(`@${domain.toLowerCase()}`),
  });
  if (verdict.action === "turn_away") return turnAway(verdict.reason);

  const retentionDays =
    ownEntry(plane.markets, market)?.retention.messagesDays ?? 90;
  const receivedAt = new Date(mail.receivedAt);
  const keep = (kind: FiledKind, facts: FiledFacts) =>
    fileItem(db, {
      userId: owner.userId,
      kind,
      sourceId: notice.id,
      facts,
      receivedAt: Number.isNaN(receivedAt.getTime()) ? new Date() : receivedAt,
      expiresAt: new Date(Date.now() + retentionDays * dayMs),
    });

  // A machine's acknowledgement of our mail: filed as a fact, kind, window and reference only, and
  // never relayed or read for action (ae-r1, AE7; finding 92 holds).
  if (verdict.action === "acknowledgement") {
    const filing = acknowledgementFiling(mail);
    const row = await keep(filing.kind, filing.facts);
    if (!row) return "duplicate";
    await markFiledNotified(db, row.id);
    auditLater({
      type: "agent_mail.filed",
      actor: { kind: "agent" },
      subject,
      market,
      reasonCode: "acknowledgement",
    });
    return "filed";
  }

  if (verdict.action === "reply") {
    const reply = replyFiling(mail);
    const row = await keep(reply.kind, reply.facts);
    if (!row) return "duplicate";
    auditLater({
      type: "agent_mail.reply",
      actor: { kind: "agent" },
      subject,
      market,
      reasonCode: "reply",
    });
    await tellFiled({
      id: row.id,
      userId: owner.userId,
      kind: reply.kind,
      facts: reply.facts,
    });
    return "filed";
  }

  // Their own mail, from their own confirmed address, is a message from them where it holds words
  // of theirs (EMC1): only those, and never what it passes on, which is filed below as before. Only
  // from an address they said yes to writing from (EMC14), and only where its raw message proves
  // its From domain and that it was written to their agent now (EMC13): else it is filed.
  let ownWords: string | undefined;
  let fileText = mail.text;
  /** Why a mail of their words was filed and not taken as a message, for the ledger's code. */
  let unproved: UnprovedReason | undefined;
  /** What a proved mail of theirs is known by, keyed, so the same one sent again is found (EMC17). */
  let known: string | undefined;
  /** The mail as its message keeps it: a Subject nothing signed is not echoed (EMC17). */
  let asTaken = mail;
  if (verdict.via === "listed") {
    const now = Date.now();
    const [takenLastHour, takenLastDay, writer] = await Promise.all([
      mailMessagesSince(db, {
        userId: owner.userId,
        since: new Date(now - 60 * 60 * 1000),
      }),
      mailMessagesSince(db, {
        userId: owner.userId,
        since: new Date(now - dayMs),
      }),
      senderWrites(db, owner.userId, senderHashOf(mail.from)),
    ]);
    const decide = (
      proof: UnprovedReason | undefined,
      subjectSigned: boolean
    ) =>
      decideOwnMessage({
        mail,
        subjectSigned,
        autoSubmitted: mail.autoSubmitted,
        loopSigns: mail.loopSigns ?? [],
        unproved: proof,
        takenLastHour,
        takenLastDay,
        limits: agentMailMessages,
      });
    // The raw message is read only for a mail that could be a message: words of theirs, from no
    // machine. A vendor's failure here answers 503, so the mail comes again.
    const mayBe = decide(undefined, true).action !== "file";
    const authorship =
      mayBe && writer
        ? await productionComposition
            .stackFor(market)
            .agentMail.proveAuthorship(notice.id, {
              market,
              signal: AbortSignal.timeout(proofLimitMs),
              correlationHash: subject,
            })
        : undefined;
    unproved = mayBe
      ? provenOwnMail({
          writer,
          from: mail.from,
          authorship,
          localPart: owner.localPart,
          domain,
          forwarded: mail.forwardedBy !== undefined,
          now: Date.now(),
          limits: agentMailMessages,
        })
      : undefined;
    // The same proved mail sent on again, by anyone it went to, is the one message it was, for as
    // long as its row is kept (a day): never a second turn, answer or line (EMC17).
    known =
      mayBe && unproved === undefined && authorship !== undefined
        ? subjectHash("agent-mail-message", authorship.known)
        : undefined;
    if (
      known !== undefined &&
      (await mailMessageKnown(db, { userId: owner.userId, known }))
    ) {
      return "duplicate";
    }
    // Its Subject is their words only where the proof covers it (EMC17).
    const subjectSigned = authorship?.subjectSigned === true;
    if (!subjectSigned) asTaken = { ...mail, subject: "" };
    const own = decide(unproved, subjectSigned);
    if (own.action === "hold") {
      // A redelivery that raced its own first delivery counted that one: it is the same message.
      if (
        await mailMessageKept(db, {
          userId: owner.userId,
          sourceId: notice.id,
        })
      ) {
        return "duplicate";
      }
      await tellHeld({
        conversationId: chat.conversationId,
        market,
        subject,
        reason: own.reason,
      });
      return "held";
    }
    if (own.action === "message") {
      const message = {
        userId: owner.userId,
        subject,
        chat,
        mail: asTaken,
        mailId: notice.id,
        words: own.words,
        known,
        turns,
      };
      // Nothing passed on and nothing attached: their message alone, and nothing to file.
      if (
        own.forwarded.trim() === "" &&
        mail.attachments.every((each) => each.inline)
      ) {
        const taken = await takeAsMessage(message);
        // Their chat could not take it yet: left unread, on the ledger as held (`takeAsMessage`).
        return taken === "not_ready" ? "held" : taken;
      }
      ownWords = own.words;
      fileText = own.forwarded;
    }
  }

  const attachments = await readAttachments(market, subject, mail);
  // The card guard reads the mail's own words too, before any model does.
  const text = scanForCards(fileText).scrubbed;
  const filed = groundedFiling({
    proposal: await proposeFiling(market, subject, {
      subject: mail.subject,
      text,
      attachments: attachments.words,
    }),
    subject: mail.subject,
    text,
    attachments: attachments.words,
  });
  const facts: FiledFacts = { ...filed.facts };
  if (attachments.words.length > 0) {
    facts.attachmentsRead = attachments.words.length;
  }
  if (attachments.unread > 0) {
    facts.attachmentsUnread = Math.min(attachments.unread, 50);
  }
  // Kept with the facts, so a line held by quiet hours still says it when it goes.
  if (attachments.cardRemoved) facts.cardRemoved = true;
  const row = await keep(filed.kind, facts);
  if (!row) return "duplicate";
  auditLater({
    type: "agent_mail.filed",
    actor: { kind: "agent" },
    subject,
    market,
    // Words of theirs filed and not taken as a message say why (EMC13, EMC14): `other_unproved`.
    reasonCode:
      verdict.via === "forward"
        ? `${filed.kind}_forwarded`
        : unproved === undefined
          ? filed.kind
          : `${filed.kind}_${unproved}`,
  });
  // A trip or a bill is followed; a later mail under a followed trip's reference says its change.
  const followed = await followFiled({
    userId: owner.userId,
    market,
    conversation: chat,
    item: { id: row.id, kind: filed.kind, facts },
  }).catch((cause: unknown) => {
    logFailure("agent mail follow", cause);
    return { said: false };
  });
  // Their message, with what it passed on as its filed line: the turn's one reply answers both, so
  // the filed line is not said on its own (the one-reply rule, EMC2).
  if (ownWords !== undefined) {
    await markFiledNotified(db, row.id);
    const taken = await takeAsMessage({
      userId: owner.userId,
      subject,
      chat,
      mail: asTaken,
      mailId: notice.id,
      words: ownWords,
      known,
      filed: filedLine(filed.kind, facts),
      turns,
    });
    if (taken === "message") return "message";
    if (taken === "duplicate") return "duplicate";
    // Their chat could not take it as a message: the filed line is told on its own, as before.
  }
  if (followed.said) {
    await markFiledNotified(db, row.id);
    return "filed";
  }
  // One line in their own chat. A reminder's rules hold: quiet hours, the day's cap, a stop.
  await tellFiled({
    id: row.id,
    userId: owner.userId,
    kind: filed.kind,
    facts,
  });
  return "filed";
}

/**
 * The webhook, whole. A signature that fails is refused before anything is read. A mail that
 * could not be fetched answers 503, so the vendor sends it again, and a redelivery files once.
 */
export async function acceptAgentMailWebhook(
  webhook: InboundWebhook,
  turns: MailTurns
): Promise<{ readonly status: number; readonly outcomes: readonly Outcome[] }> {
  const door = await productionComposition.openMailDoor();
  if (!door) return { status: 404, outcomes: [] };
  const receipt = await door.receive(webhook, {
    market: "door",
    signal: AbortSignal.timeout(5000),
  });
  if (receipt.outcome === "rejected") {
    return { status: receipt.status, outcomes: [] };
  }
  const domain = door.domain();
  if (!domain) return { status: 503, outcomes: [] };
  const outcomes: Outcome[] = [];
  for (const notice of receipt.notices) {
    try {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- A webhook carries one mail. */
      outcomes.push(await acceptNotice(notice, domain, turns));
    } catch (cause) {
      logFailure("agent mail inbound", cause);
      return { status: 503, outcomes };
    }
  }
  return { status: 200, outcomes };
}
