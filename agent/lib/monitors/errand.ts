/**
 * An errand watch, end to end (ae-r1, "an acknowledgement is not an answer"). A send of theirs that
 * asks something makes one watch here, from the send's own result: its thread, its real
 * Message-ID read back after the send (critic medium 12), every To and CC address, and the
 * mailbox's counter, so a history read sees a reply in a new thread from an address it never named
 * (critic high 4), Spam included (low 19). The send's card named the watch, and the yes to the card
 * is its consent (critic medium 9). It makes an errand row with its own #n (critic medium 8); a
 * later send in the same thread is added to the live watch there, which keeps its id and that #n
 * (core-build, AE123). It ends only when they stop it, mark it done or cancel the errand, or when
 * its time runs out, never on how a reply is read (ae-simplify, AE90) and never on a bounce
 * (ae-nojoin, AE111); its record of kinds, promises and references goes with it (low 21).
 *
 * Each look: the new mail since the counter, placed on a party on positive proof alone
 * (`placeErrandReply`), a bounce proven in code, every other placed reply read by one typed choice
 * over its subject and first words, an acknowledgement's promise read off the screened body when
 * its first words hold none, and an answer's gist written from the screened body, 120 characters
 * at most. Where an escalation could rest on the watch's receipts, an automatic acknowledgement is
 * read whole too, by a second typed choice over the screened body (esc, EX11). No body is kept; a
 * body the screen held gives no gist, and the line says the subject.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { randomUUID } from "node:crypto";
import controlPlane from "@config/control-plane";
import { errandMail, errandResolution } from "@config/settings";
import { workingDays } from "@config/trips";
import { ownEntry } from "@core/control-plane/decide";
import type { Ctl } from "@core/ports/common";
import { batchFor, laterCounter } from "@core/monitors/batch";
import type { MailBatch } from "@core/monitors/batch";
import { addressIn } from "@core/monitors/chase";
import { mailSeenOf, shownWords } from "@core/monitors/check";
import { moneyInWords } from "@core/compute/amounts";
import { statesByForm, statesOnlyWhatStood } from "@core/orchestration/fan-in";
import type { EvidenceItem } from "@core/orchestration/report";
import {
  figuresReadAsClaimed,
  lineRestsOn,
} from "@agent/lib/orchestration/figure-readings";
import type { MailSeen } from "@core/monitors/check";
import {
  claimedParty,
  errandKindRead,
  errandReplyInput,
  errandStanding,
  errandWholeKindRead,
  errandWholeReplyInput,
  errandWholeReplyKey,
  errandWholeReplyQuestions,
  fromDeliverySystem,
  namedParties,
  errandReplyKey,
  errandReplyQuestions,
  placeErrandReply,
  placingParties,
  promisedChaseAt,
  provenAutomatic,
  provenBounce,
  referenceIn,
} from "@core/monitors/errand";
import type {
  ErrandTarget,
  KindedReply,
  PlacedReply,
} from "@core/monitors/errand";
import { afterBusinessDays, holidaysWhere } from "@core/safety/when-promised";
import { zonesForCountries } from "@core/turn/disclosure";
import { weekendOf } from "@core/monitors/errand";
import { monitorLimits } from "@core/monitors/model";
import type {
  ErrandClaimStance,
  MonitorState,
  MonitorTarget,
} from "@core/monitors/model";
import {
  errandClaimInput,
  errandClaimKey,
  errandClaimQuestions,
  errandClaimRead,
} from "@core/monitors/resolution";
import { scanForCards } from "@core/safety/card-guard";
import { asUntrustedData } from "@core/safety/untrusted";
import type { AccessScope } from "@shared/identity/access-scope";
import type { productionComposition } from "@compose/production";
import { db } from "@db";
import { createErrand } from "@db/services/errands";
import { watchErrandSend } from "@db/services/monitors";
import type { Monitor } from "@db/services/monitors";
import { onConnectedAccount } from "../google-workspace/client";
import { readThroughScreen } from "../messaging/screen";
import { subjectHash } from "../messaging/subject";
import { auditLater, logFailure, traceMetric } from "../messaging/trace";
import { accountOwnerOf } from "./read";
import { callPrompts } from "@agent/lib/registry/call";

type GatedStack = ReturnType<(typeof productionComposition)["stackFor"]>;
/** How old a mail claiming a party's name must be before it is read as a claim (EC3). */
const claimSettleMs = 2 * 60_000;
type ReplyTarget = Extract<MonitorTarget, { kind: "reply" }>;
export type ErrandWatchTarget = ReplyTarget & { readonly errand: ErrandTarget };

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

/**
 * A market's own countries, as the control plane's file lists them (esc-windows, ESW22): a state's
 * own market (`us-ny`) is its country's (`US`), whose zones and days its errands are counted and
 * shown in. A market's countries are not loosened by a database row (G1 to G4), so the file holds.
 */
export function countriesOfMarket(market: string): readonly string[] {
  return ownEntry(controlPlane.markets, market)?.countries ?? [];
}

/** Whether a reply watch is an errand's, made by code from a send. */
export function isErrandWatch(
  target: MonitorTarget
): target is ErrandWatchTarget {
  return target.kind === "reply" && target.errand !== undefined;
}

/**
 * Not mail of their own: what they sent, a draft, a chat, which an errand never reads as a reply.
 * A history read hands over mail they sent themselves, since it lands in their inbox (R7-12).
 */
const notOurs = ({ labels }: MailSeen) =>
  !(labels ?? []).some(
    (label) => label === "SENT" || label === "DRAFT" || label === "CHAT"
  );

/**
 * The new mail an errand watch looks at: by the mailbox's history since its counter, which sees a
 * new thread from any address; and where there is no counter, or it is too old to read (a watch
 * woken after a lapse longer than Gmail keeps history), every new message since `since` but their
 * own sent mail and drafts, spam included, oldest first (ae-fix, AE86). Its counter is read before
 * that search, so nothing landing between the two is skipped, and it is kept only once the search
 * has read the whole window; until then `readThrough` is the newest message read, all older ones
 * read, and the next look searches on from there. Ids already judged are never read again (AE8).
 * `complete` is the mailbox's own word that nothing newer was left unread (esc, EX4): a history
 * read that reached Gmail's last change, or a search Gmail said holds no more. `max` is how many it
 * reads at most, `errandMail.readsPerLook` unless an escalation's last look asks for more.
 *
 * One history read feeds every mail consumer (round 7, R7-2 and R7-3): where a push look's batch
 * starts at or before its counter, the watch takes from it what came after its counter, with no
 * read of its own, exactly what its own history read would have read; and where its pushed mailbox
 * has handed it everything up to the mailbox's counter (`covered`), a poll reads nothing. Neither
 * is the mailbox's own word that nothing newer was left, so neither is `complete` (SXR2): the last
 * look before an escalation's mail goes passes neither, and reads on its own.
 */
export async function readErrandMail(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly state: MonitorState;
  readonly since: number;
  readonly ctl: () => Ctl;
  /** The push look's one read of their mailbox (R7-2). */
  readonly batch?: MailBatch | undefined;
  /** Its pushed mailbox has handed it everything up to the mailbox's counter (R7-3). */
  readonly covered?: boolean | undefined;
  readonly max?: number | undefined;
}): Promise<{
  readonly mail: readonly MailSeen[];
  readonly historyId: string | undefined;
  readonly readThrough: number | undefined;
  readonly complete: boolean;
  readonly via: "batch" | "own_read" | "covered";
}> {
  const seen = input.state.reply?.seen ?? [];
  const historyId = input.state.reply?.errand?.historyId;
  const max = input.max ?? errandMail.readsPerLook;
  const fromBatch = batchFor(input.batch, historyId);
  if (fromBatch !== undefined && input.batch !== undefined) {
    return {
      mail: fromBatch.filter(({ id }) => !seen.includes(id)).filter(notOurs),
      historyId: laterCounter(historyId, input.batch.through),
      readThrough: undefined,
      complete: false,
      via: "batch",
    };
  }
  if (input.covered === true) {
    return {
      mail: [],
      historyId,
      readThrough: undefined,
      complete: false,
      via: "covered",
    };
  }
  const own = await onConnectedAccount({
    userId: input.userId,
    provider: "google",
    stack: input.stack,
    ability: "mail.read",
    ctl: input.ctl,
    execute: async (gated, access, ctl) => {
      if (historyId !== undefined && gated.mail.messagesAddedSince) {
        const added = await gated.mail.messagesAddedSince(
          { access, historyId, skipIds: seen, max },
          ctl
        );
        if (!("expired" in added)) {
          return {
            mail: added.messages.map(mailSeenOf).filter(notOurs),
            historyId: added.historyId,
            readThrough: undefined,
            complete: added.complete === true,
          };
        }
      }
      const fresh = gated.mail.mailboxCounter
        ? await gated.mail
            .mailboxCounter({ access }, ctl)
            .catch(() => undefined)
        : undefined;
      const after = Math.floor((input.since - 2 * minuteMs) / 1000);
      const found = await gated.mail.search(
        {
          access,
          text: `in:anywhere -in:sent -in:drafts after:${String(after)}`,
          maxResults: max,
          replyHeaders: true,
          skipIds: seen,
          oldestFirst: true,
        },
        ctl
      );
      const mail = found.map(mailSeenOf);
      // Only the mailbox's own word that nothing is left reads the window as read through.
      if (found.more === false) {
        return {
          mail,
          historyId: fresh,
          readThrough: undefined,
          complete: true,
        };
      }
      const times = mail.flatMap(({ receivedAt }) =>
        receivedAt !== undefined && Number.isFinite(receivedAt)
          ? [receivedAt]
          : []
      );
      return {
        mail,
        historyId: undefined,
        readThrough: times.length > 0 ? Math.max(...times) : undefined,
        complete: false,
      };
    },
  });
  return { ...own, via: "own_read" };
}

// The line's key (core-build, AE133) ------------------------------------------------------------

/**
 * A reply's line key, without the `proactive:` the outbound row adds: `errand:` and a keyed hash of
 * the person's own account, the mailbox and the mail's own provider id. It names no watch, so a
 * second watch, a later watch in the same thread or a look after a crash all land on the one key,
 * and a reply is told once (I2). The readings on the watch's log are kept by the same hash.
 */
export function errandLineHashOf(
  monitor: Pick<Monitor, "createdByUserId" | "target">,
  providerMessageId: string
) {
  const mailbox =
    monitor.target.kind === "reply"
      ? (monitor.target.mailbox ?? "google")
      : "google";
  return subjectHash(
    "errand-line",
    `${accountOwnerOf(monitor.createdByUserId)}\n${mailbox}\n${providerMessageId}`
  );
}

/**
 * A body, read once, through the screen, card numbers out, at most `errandMail.bodyChars` of it,
 * and whether it was cut to that (esc, EX11: a cut body is never read whole); undefined where the
 * screen held it.
 */
async function screenedRead(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly message: { readonly id: string; readonly threadId: string };
  readonly ctl: () => Ctl;
}) {
  const thread = await onConnectedAccount({
    userId: input.userId,
    provider: "google",
    stack: input.stack,
    ability: "mail.read",
    ctl: input.ctl,
    execute: (gated, access, ctl) =>
      gated.mail.readThread({ access, threadId: input.message.threadId }, ctl),
  });
  const full = thread.messages.find((each) => each.id === input.message.id);
  if (!full) return undefined;
  const scrubbed = scanForCards(asUntrustedData(full.body)).scrubbed;
  const text = scrubbed.slice(0, errandMail.bodyChars);
  const { read } = await readThroughScreen(
    input.stack.contentScreen,
    { text, source: "email" },
    input.ctl(),
    Date.now,
    undefined,
    true,
    false,
    undefined,
    // Inside its own time, read once more where the guard did not answer (TKC13).
    true,
    true
  );
  // An attack held back, or a read the screen could not check: nothing from it reaches a model.
  if (read.status === "injected" || read.status === "unscreened") {
    return undefined;
  }
  return { text: read.text, cut: scrubbed.length > text.length };
}

/** A body, read once, through the screen, card numbers out; undefined where the screen held it. */
async function screenedBody(input: Parameters<typeof screenedRead>[0]) {
  return (await screenedRead(input))?.text;
}

/** One reply's body, read through the screen at most once however many readers ask for it. */
function bodyOnce(input: Parameters<typeof screenedRead>[0]) {
  let read: ReturnType<typeof screenedRead> | undefined;
  return () => {
    read ??= screenedRead(input).catch((cause: unknown) => {
      logFailure("errand reply body", cause);
      return undefined;
    });
    return read;
  };
}

/**
 * An automatic acknowledgement read whole (esc, EX11): its screened body, quoted lines left out, by
 * one typed choice (`errandWholeReplyQuestions`), counted by what it came to (`errand.read_whole`).
 * No reading where there is no body to read (the thread read failed, the screen held it, or it is
 * empty), where it is longer than is read (never cut to fit: a receipt is read whole or not at all),
 * or where the decision layer failed or was unsure: its first words' reading then stands, and it is
 * no receipt.
 */
async function readWhole(input: {
  readonly stack: GatedStack;
  readonly market: string;
  readonly subject: string;
  readonly message: MailSeen;
  readonly body: Awaited<ReturnType<typeof screenedRead>>;
}) {
  const read = await wholeKindOf(input);
  const outcome =
    read === "no_body" || read === "too_long"
      ? read
      : read === undefined
        ? "unsure"
        : read.receipt
          ? "receipt"
          : read.kind === "acknowledged"
            ? "below_line"
            : "other_kind";
  traceMetric("errand.read_whole", 1, { market: input.market, outcome });
  return read === "no_body" || read === "too_long" ? undefined : read;
}

async function wholeKindOf(input: {
  readonly stack: GatedStack;
  readonly market: string;
  readonly subject: string;
  readonly message: MailSeen;
  readonly body: Awaited<ReturnType<typeof screenedRead>>;
}) {
  const { body } = input;
  if (body === undefined || body.text.trim() === "") return "no_body";
  const asked = body.cut
    ? undefined
    : errandWholeReplyInput(input.message, body.text);
  if (asked === undefined) return "too_long";
  // A registry this process cannot read is a reading that failed, as a late one is.
  const answers = await turnPrompts({ market: input.market })
    .then((prompts) => {
      const questions = errandWholeReplyQuestions(prompts);
      return input.stack.llm.decide(
        {
          route: "triage",
          family: "message",
          input: asked,
          questions,
          oneJudgment: questions,
          promptCacheKey: errandWholeReplyKey(prompts),
        },
        {
          market: input.market,
          signal: AbortSignal.timeout(errandMail.decideTimeoutMs),
          correlationHash: input.subject,
        }
      );
    })
    .then(({ answers: each }) => each)
    .catch((cause: unknown) => {
      logFailure("errand reply whole", cause);
      return undefined;
    });
  return errandWholeKindRead(answers, {
    sureFrom: errandMail.kindSureFrom,
    receiptFrom: errandResolution.receiptSureFrom,
  });
}

/**
 * Every new message placed on a party and read by kind: a bounce proven in code, the rest by one
 * typed choice each, unsure as `answer`. A reference from the subject or first words, a promise
 * from them or, for an acknowledgement whose first words hold none, from the screened body. Where
 * an escalation could rest on the watch's receipts (`wholeReceipts`; esc, EX11), an acknowledgement
 * code proves automatic is read whole as well: the whole text's sure kind stands over the first
 * words' (an answer below a ticket system's boilerplate is an answer), and it is a receipt only
 * where the whole read was an acknowledgement at `errandResolution.receiptSureFrom`. The body is
 * read once for both.
 */
export async function kindErrandReplies(input: {
  readonly stack: GatedStack;
  readonly market: string;
  readonly userId: string;
  readonly target: ErrandWatchTarget;
  readonly state: MonitorState;
  readonly mail: readonly MailSeen[];
  readonly zone: string;
  readonly subject: string;
  /**
   * The look's time: mail placement left aside that claims a party's name is read as a claim only
   * once it is two minutes old (er-r4, EC3), as a follow-up may still make its sender a party.
   */
  readonly now?: number | undefined;
  /**
   * Whether an escalation could rest on this watch's receipts (esc, EX11): escalation on where it
   * runs and its organisation's ladder has a sourced window (`receiptsCanEscalate`). Only then is an
   * automatic acknowledgement read whole; left out, none is, and none is a receipt.
   */
  readonly wholeReceipts?: boolean | undefined;
}): Promise<readonly KindedReply[]> {
  const { target } = input;
  const parties = placingParties(errandStanding(target, input.state));
  const named = namedParties(target, input.state);
  const ctl = (ms: number) => (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: input.subject,
    consumer: "errand",
  });
  const placed = input.mail.flatMap((message): readonly PlacedReply[] => {
    const one = placeErrandReply({ target, parties, message });
    if (one) return [one];
    // A mail claiming a party's name with none of the proof (er-r4, EC3): never theirs, read only
    // for whether it asks them for something, its body never fetched.
    const old =
      input.now === undefined ||
      (message.receivedAt ?? 0) <= input.now - claimSettleMs;
    const claim = old ? claimedParty({ parties: named, message }) : undefined;
    return claim === undefined
      ? []
      : [{ message, party: undefined, proof: "claimed", claimedAs: claim.who }];
  });
  const kinded: KindedReply[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A handful of replies a look, each its own question. */
  for (const reply of placed) {
    const bounced = provenBounce(reply, parties);
    if (bounced) {
      kinded.push({ ...reply, party: bounced, kind: "bounce", sure: true });
      continue;
    }
    // A delivery system's notice that proves no failure of a party's (a delay, a success, a
    // failure of someone else's address) is no reply: set aside, it stops no chaser (AE85).
    if (fromDeliverySystem(reply.message)) continue;
    // A registry this process cannot read is a reading that failed, as a late one is.
    const answers = await turnPrompts({ market: input.market })
      .then((prompts) => {
        const questions = errandReplyQuestions(prompts);
        return input.stack.llm.decide(
          {
            route: "triage",
            family: "message",
            input: errandReplyInput(reply.message),
            questions,
            oneJudgment: questions,
            promptCacheKey: errandReplyKey(prompts),
          },
          ctl(errandMail.decideTimeoutMs)()
        );
      })
      .then(({ answers: each }) => each)
      .catch((cause: unknown) => {
        logFailure("errand reply kind", cause);
        return undefined;
      });
    const first = errandKindRead(answers, errandMail.kindSureFrom);
    if (reply.proof === "claimed") {
      kinded.push({ ...reply, ...first });
      continue;
    }
    const bodyOf = bodyOnce({
      stack: input.stack,
      userId: input.userId,
      message: reply.message,
      ctl: ctl(10_000),
    });
    // Read whole where an escalation could rest on it (esc, EX11): only a sure acknowledgement
    // code proves automatic could ever be a receipt.
    const whole =
      input.wholeReceipts === true &&
      first.kind === "acknowledged" &&
      first.sure &&
      provenAutomatic(reply.message, target.errand.ours)
        ? await readWhole({
            stack: input.stack,
            market: input.market,
            subject: input.subject,
            message: reply.message,
            body: await bodyOf(),
          })
        : undefined;
    const kind = whole?.kind ?? first.kind;
    const { sure } = first;
    const ref = referenceIn({
      subject: reply.message.subject,
      snippet: reply.message.snippet,
      ourSubject: target.errand.subject,
    });
    const receivedAt =
      reply.message.receivedAt ??
      (Date.parse(reply.message.date ?? "") || Date.now());
    const promised = (text: string | undefined) =>
      promisedChaseAt({
        text,
        receivedAt,
        sender: reply.message.from,
        zone: input.zone,
        marginHours: errandMail.promiseMarginHours,
        capBusinessDays: errandMail.promiseCapBusinessDays,
        // Each state their zone could be in (ESW15): the look's zone tells one, two, or none.
        holidays: holidaysWhere(workingDays, input.market, input.zone),
      });
    let promisedBy =
      kind === "acknowledged"
        ? promised(
            `${reply.message.subject ?? ""}\n${reply.message.snippet ?? ""}`
          )
        : undefined;
    // Only a To party's promise moves the chase (critic medium 13), so only theirs is read for one.
    if (
      kind === "acknowledged" &&
      promisedBy === undefined &&
      reply.party?.role === "to"
    ) {
      promisedBy = promised((await bodyOf())?.text);
    }
    kinded.push({
      ...reply,
      kind,
      sure,
      ref,
      promisedBy,
      wholeAck: whole?.receipt === true ? true : undefined,
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return kinded;
}

/**
 * An answer's gist (AE6): the body read once through the screen and written as one line by a
 * cheap model, cleaned as an alert quotes anything (`shownWords`). Undefined where the screen held
 * the body or the model failed: the line says the subject then. Nothing of it is kept.
 */
export async function gistOf(input: {
  readonly stack: GatedStack;
  readonly market: string;
  readonly userId: string;
  readonly subject: string;
  readonly message: { readonly id: string; readonly threadId: string };
}) {
  const ctl = (ms: number) => (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: input.subject,
    consumer: "errand",
  });
  try {
    const body = await screenedBody({
      stack: input.stack,
      userId: input.userId,
      message: input.message,
      ctl: ctl(10_000),
    });
    if (body === undefined || body.trim() === "") return undefined;
    const { text } = await input.stack.llm.complete(
      {
        route: "memory",
        inGroup: false,
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: (await callPrompts({ market: input.market })).text(
                  "system/errand-gist"
                ),
              },
            ],
          },
          {
            role: "user",
            content: [{ type: "text", text: `<reply>\n${body}\n</reply>` }],
          },
        ],
        maxOutputTokens: errandMail.gistTokens,
      },
      ctl(errandMail.gistTimeoutMs)()
    );
    const gist = shownWords(scanForCards(text).scrubbed, errandMail.gistChars);
    // Every figure, date and link in it is one the reply itself states, by the one reader (sc-fix,
    // live on main before): a gist that says "A$500" of a reply's "A$50" is not said, and the line
    // says the subject, as for a held body. By form (fx-final, the final verifier's medium), since
    // nothing reads a gist's figures after code: "3 weeks" never stands on the reply's "3 days",
    // nor "A$20 per person" on "A$20 total".
    if (gist === undefined) return undefined;
    const job = gistJob(input);
    if (
      !statesByForm(gist, [body]) &&
      !(await gistReadOnTheDecisionLayer(job, gist, body))
    ) {
      return undefined;
    }
    // And what it says agrees with the reply, read once on the decision layer (fd-close OWN198, the
    // figures verifier's low): its figures by form never prove who pays, nor that a "can't" is not
    // a "can", so "They agreed to 10% off." is never said of "We can't do 10% off.". Only its clear
    // yes says the gist; otherwise the line says the subject.
    return (await lineRestsOn(job, gist, body)) ? gist : undefined;
  } catch (cause) {
    logFailure("errand reply gist", cause);
    return undefined;
  }
}

/** Whose reading an errand gist's is: no task, so the registry's current view (OWN194). */
const gistJob = (input: {
  readonly market: string;
  readonly subject: string;
}) => ({
  market: input.market,
  channel: "",
  subjectHash: input.subject,
  traceId: randomUUID().replaceAll("-", ""),
});

/** The id the reply's body is read under, as the one read a gist's figures may stand on. */
const replyReadId = "reply";

/**
 * Whether a gist that rephrases the reply, every figure of it a value the reply writes, reads on
 * the decision layer as stating each as what the reply states it to be (fd-fix, OWN194, the figures
 * verifier's medium; as OWN182 does for a job's gaps): "They need A$200 as a deposit." of the
 * reply's "Deposit: A$200" is said on that clear yes, never lost to the subject line. A gist with
 * a figure the reply does not write, or money named in words, is never asked. Each token not stated
 * by form is read as what the gist says it is, on the reply's own words (`figuresReadAsClaimed`,
 * research mode: the gist and the reply each screened first); a no, an unsure, a refusal, a
 * failure or a held text leaves the gist unsaid. Never throws.
 */
async function gistReadOnTheDecisionLayer(
  job: ReturnType<typeof gistJob>,
  gist: string,
  body: string
) {
  if (moneyInWords(gist) || !statesOnlyWhatStood(gist, [body])) return false;
  const reply: EvidenceItem = {
    id: replyReadId,
    kind: "connector",
    source: "errand_reply",
    text: body,
  };
  const read = await figuresReadAsClaimed(
    { ...job, request: "" },
    [{ text: gist, evidence: [replyReadId] }],
    [reply],
    "research"
  );
  return [...read].some(({ text }) => text === gist);
}

/**
 * What an answer's gist says to their question (er-r56, plan round 5's reconcile): one typed choice
 * over the question and the gist, `unsure` below the sure line and `unclear` only where it is sure
 * the reply does not answer (er-esc). Undefined where the decision layer failed. None of the three
 * is a plain answer, and none earns an escalation (EG1).
 */
export async function claimOf(input: {
  readonly stack: GatedStack;
  readonly market: string;
  readonly subject: string;
  readonly question: string;
  readonly gist: string;
}): Promise<ErrandClaimStance | undefined> {
  try {
    // A registry this process cannot read is a reading that failed: no stance.
    const prompts = await turnPrompts({ market: input.market });
    const questions = errandClaimQuestions(prompts);
    const { answers } = await input.stack.llm.decide(
      {
        route: "triage",
        family: "message",
        // Both made ready as data here, as the input asks (SCV-PV20): the gist was written from a
        // body the screen passed (`gistOf`).
        input: errandClaimInput(
          asUntrustedData(input.question),
          asUntrustedData(input.gist)
        ),
        questions,
        oneJudgment: questions,
        promptCacheKey: errandClaimKey(prompts),
      },
      {
        market: input.market,
        signal: AbortSignal.timeout(errandMail.decideTimeoutMs),
        correlationHash: input.subject,
      }
    );
    return errandClaimRead(answers, errandResolution.claimSureFrom);
  } catch (cause) {
    logFailure("errand claim", cause);
    return undefined;
  }
}

// Making the watch from a send ---------------------------------------------------------------

/** Every address in a list of recipients, lower case, once. */
function addressesOf(list: readonly string[]) {
  return [
    ...new Set(
      list.flatMap((each) => {
        const address = addressIn(each);
        return address === undefined ? [] : [address];
      })
    ),
  ];
}

export type SentWatch =
  | {
      readonly outcome: "watching";
      readonly id: string;
      /** The send was added to the live watch of its thread, which keeps its id (AE123). */
      readonly added?: true | undefined;
    }
  | { readonly outcome: "full" }
  /** A send that asks nothing, in a thread no watch of theirs is live in (AE146). */
  | { readonly outcome: "none" }
  | { readonly outcome: "not_watched"; readonly why: "no_message_id" };

/**
 * The watch a send that asked something carries (AE1), made from what the send itself returned.
 * A live watch of the same thread takes the send in one update (`watchErrandSend`, core-build,
 * AE123): its Message-ID, its parties asked again, its chase and time limit; else a new watch with
 * its own errand row. "watching" names a watch that exists, made or added to in the same
 * transaction. Looks every `errandMail.everyMinutes` (the card named the watch, so their yes is
 * its consent, MN2), with a chaser after the default working days until a promise moves it. A
 * send that asks nothing (`asks: false`, core-fix, AE146) only joins the live watch of its thread,
 * so a reply to it is placed by its Message-ID and parties, asking nobody again; with none live it
 * makes nothing (`none`).
 */
export async function watchSentMail(input: {
  readonly stack: GatedStack;
  readonly scope: AccessScope;
  readonly owner: {
    readonly userId: string;
    readonly conversationId: string;
    readonly conversationChannel: string;
    readonly channel: string;
    readonly market: string;
    readonly subjectHash: string;
    readonly traceId?: string | undefined;
  };
  readonly sent: { readonly id: string; readonly threadId: string | undefined };
  readonly mail: {
    readonly to: readonly string[];
    readonly cc: readonly string[];
    readonly subject: string;
  };
  readonly now: number;
  /**
   * When the mail was about to go, taken before the send (core-build, AE135): when they asked, so a
   * reply the mailbox stamped after the send is never read as before the question. Left out, `now`.
   */
  readonly askedAt?: number | undefined;
  /**
   * False where a chain's watch step takes the watch as its own (ae-fix, AE84): the chain is the
   * errand they see, so the watch gets no errand row of its own.
   */
  readonly errandRow?: boolean | undefined;
  /**
   * The mailbox's counter read just before the send (ae-fix, AE87): the history read starts there,
   * so a bounce or an auto-acknowledgement a second after the send is never older than it (their
   * own sent mail is left out of that read). Without one the watch keeps no counter, and its first
   * look searches every message since the send instead.
   */
  readonly historyFrom?: string | undefined;
  /** False for a send that asks nothing: it only joins a live watch (AE146). Left out, it asks. */
  readonly asks?: boolean | undefined;
  /** The one question the send asked, in their own words (er-r56), for a new watch's record. */
  readonly question?: string | undefined;
}): Promise<SentWatch> {
  const { owner, now } = input;
  const asked = Math.min(input.askedAt ?? now, now);
  const ctl = (): Ctl => ({
    market: owner.market,
    signal: AbortSignal.timeout(10_000),
    correlationHash: owner.subjectHash,
    consumer: "errand",
  });
  // The Message-ID Gmail really sent it with. The counter is never read here, after the send.
  const messageId = await onConnectedAccount({
    userId: owner.userId,
    provider: "google",
    stack: input.stack,
    ability: "mail.read",
    ctl,
    execute: async (gated, access, callCtl) =>
      gated.mail.sentMessageId?.({ access, id: input.sent.id }, callCtl),
  });
  if (messageId === undefined) {
    return { outcome: "not_watched", why: "no_message_id" };
  }
  const to = addressesOf(input.mail.to);
  const cc = addressesOf(input.mail.cc).filter((each) => !to.includes(each));
  const parties = [
    ...to.map((address) => ({ address, role: "to" as const })),
    ...cc.map((address) => ({ address, role: "cc" as const })),
  ].slice(0, 12);
  const first = to[0];
  if (first === undefined) {
    return input.asks === false
      ? { outcome: "none" }
      : { outcome: "not_watched", why: "no_message_id" };
  }
  const subject = shownWords(input.mail.subject, 200);
  // The desk's working days as they fall where the person could be (ESW9, ESW22): no zone of theirs
  // is to hand here, so every zone their market's own countries span (a state's market, its
  // country's), with the holidays of every state they could be in, the latest end kept (ESW15).
  const chaseAt = afterBusinessDays(now, errandMail.defaultChaseBusinessDays, {
    weekend: weekendOf(first),
    zones: zonesForCountries(undefined, countriesOfMarket(owner.market)),
    holidays: holidaysWhere(workingDays, owner.market, undefined),
  });
  const chase = {
    at: chaseAt,
    about: subject?.slice(0, 80),
    to: first,
    subject: subject,
    inReplyTo: messageId,
    sentAt: asked,
  };
  const target = {
    kind: "reply" as const,
    from: first,
    threadId: input.sent.threadId,
    mailbox: "google" as const,
    chase,
    errand: {
      ours: [messageId],
      parties: parties.map((party) => ({
        ...party,
        roleAt: asked,
        askedAt: asked,
      })),
      subject,
      sentAt: asked,
      question: input.question,
    },
  };
  const state: MonitorState = {
    reply: {
      since: asked,
      seen: [input.sent.id],
      errand:
        input.historyFrom === undefined
          ? undefined
          : { historyId: input.historyFrom },
    },
  };
  const id = randomUUID();
  const label = `Replies: ${subject ?? first}`.slice(0, 120);
  const made = await watchErrandSend(db, {
    fresh: {
      id,
      scope: input.scope,
      market: owner.market,
      conversationChannel: owner.conversationChannel,
      conversationId: owner.conversationId,
      label,
      target,
      state,
      host: undefined,
      everyMinutes: errandMail.everyMinutes,
      // The card named the watch, and their yes to it is the yes a look this often takes (MN2).
      fasterAgreed: true,
      afterHit: "keep",
      offer: "none",
      nextCheckAt: now + errandMail.everyMinutes * minuteMs,
      expiresAt: Math.max(now + errandMail.days * dayMs, chaseAt + 14 * dayMs),
      now,
    },
    send: {
      messageId,
      parties,
      subject,
      sentAt: asked,
      chase,
      asks: input.asks,
    },
  });
  if (made.outcome === "full") return { outcome: "full" };
  if (made.outcome === "none") return { outcome: "none" };
  const watching = made.monitor.id;
  // The live watch it was added to keeps its errand row and its #n (AE123).
  if (made.outcome === "added") {
    // A send that asks nothing joins under the yes the watch already has: no new consent.
    if (input.asks !== false) auditConsent(owner, watching);
    return { outcome: "watching", id: watching, added: true };
  }
  if (input.errandRow === false) {
    auditConsent(owner, watching);
    return { outcome: "watching", id: watching };
  }
  await createErrand(db, {
    conversationId: owner.conversationId,
    userId: owner.userId,
    market: owner.market,
    channel: owner.channel,
    subjectHash: owner.subjectHash,
    kind: "watch",
    sourceId: watching,
    label,
    now,
  }).catch((cause: unknown) => {
    // Adopted at the next read of their errands instead: never lost.
    logFailure("errand watch errand", cause);
  });
  auditConsent(owner, watching);
  return { outcome: "watching", id: watching };
}

/**
 * The mailbox's change counter now, read just before a send whose watch reads history from it
 * (ae-fix, AE87). Undefined where it cannot be read: the send never waits on it or fails for it.
 */
export async function counterBeforeSend(input: {
  readonly stack: GatedStack;
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
}) {
  try {
    return await onConnectedAccount({
      userId: input.userId,
      provider: "google",
      stack: input.stack,
      ability: "mail.read",
      ctl: () => ({
        market: input.market,
        signal: AbortSignal.timeout(5000),
        correlationHash: input.subjectHash,
        consumer: "errand",
      }),
      execute: async (gated, access, callCtl) =>
        gated.mail.mailboxCounter
          ? await gated.mail.mailboxCounter({ access }, callCtl)
          : undefined,
    });
  } catch (cause) {
    logFailure("errand watch counter", cause);
    return undefined;
  }
}

/** The send's card named the watch: their yes to it is the consent, on the record. */
function auditConsent(
  owner: {
    readonly market: string;
    readonly channel: string;
    readonly subjectHash: string;
    readonly traceId?: string | undefined;
  },
  id: string
) {
  auditLater({
    type: "consent.recorded",
    actor: { kind: "user" },
    subject: owner.subjectHash,
    market: owner.market,
    channel: owner.channel,
    target: { kind: "monitor", id },
    traceId: owner.traceId,
    reasonCode: "errand_watch_on_send",
  });
}

/** Whether they have room for one more watch, for the card's line (critic medium 9). */
export function watchRoomOf(watching: readonly Monitor[]) {
  const counted = watching.filter(
    (each) =>
      each.kind !== "filed" &&
      each.kind !== "brief" &&
      each.kind !== "unconfirmed"
  ).length;
  return { full: counted >= monitorLimits.perPerson, count: counted };
}
