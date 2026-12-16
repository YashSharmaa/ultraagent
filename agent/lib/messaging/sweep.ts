/**
 * What happens when the process that held a message died. Every path past the webhook's
 * acknowledgement ends in an answer or an honest line, and this is what holds that when
 * the process itself did not survive: a deploy, a crash, a machine going away.
 *
 * Each step is one atomic claim in the database, so replicas can all run this safely.
 */
import { productionComposition } from "@compose/production";
import {
  declineKeptDays,
  marketsKeepingNoList,
  noCaptureCountries,
} from "@core/compliance/blocks";
import { personZone } from "@core/turn/timezone/person";
import { safeTurnRoute } from "@core/turn/triage";
import { db } from "@db";
import { deleteEndedLocations } from "@db/services/living";
import { recoveryGraceMs } from "@core/orchestration/recovery";
import {
  claimBurst,
  findIdentityForConversation,
  listSilentTurns,
  listStrandedConversations,
  purgeExpiredDeclines,
  reclaimTurnMessages,
  settleConversationTurn,
} from "@db/services/messaging";
import { latestOutageEndedSince } from "@db/services/outages";
import type { ChannelId } from "@core/control-plane/types";
import { channelIdSchema } from "@core/control-plane/types";
import { clearPassedCrisisPauses } from "@db/services/crisis";
import { clearPassedWarmthHolds } from "@db/services/warmth-hold";
import { purgeOnboarding } from "@db/services/onboarding";
import { purgeExpiredFiled } from "@db/services/agent-mail";
import { purgeExpiredWork } from "@db/services/work";
import { retryFiledNotices } from "../agent-mail/inbound";
import { sweepGroups } from "./groups";
import { purgeWaitlist } from "@db/services/waitlist";
import { purgeWaitlistLeads } from "@db/services/waitlist-leads";
import { sendWaitlistInvites } from "./waitlist-invite";
import { sendWaitlistWelcomes } from "./waitlist-welcome";
import { purgePortalVisits } from "@db/services/portal";
import { purgeEndedSignUpCodes } from "@db/services/sign-up-code";
import { retryRightsAnswers } from "../rights/door";
import { runDueErasures } from "../rights/erasure";
import type { SessionEnder } from "../rights/erasure";
import { sweepChannels } from "./channel-sweep";
import { sweepCircles } from "../circles/sweep";
import { resendDueMessages } from "./delivery";
import { refreshActionCards } from "./action-cards";
import { dispatchBurst } from "./inbound";
import type { TurnSender } from "./inbound";
import { apologize } from "./outbound";
import { subjectHash } from "./subject";
import { logFailure, TurnStages } from "./trace";

/** A live handler claims within about two seconds. Past this nobody is coming. */
const strandedAfterMs = 15_000;
/** An outage that ended longer ago than this cut no turn that is still open (NL5). */
const recentOutageMs = 60 * 60 * 1000;
/** Long work keeps recording stages, so this much quiet means it has stopped. */
const silentAfterMs = 5 * 60 * 1000;
/** A question nobody answered in this long is not going to be, and nothing hangs on it. */
const unansweredAfterMs = 24 * 60 * 60 * 1000;
const batchSize = 25;
const dayMs = 24 * 60 * 60 * 1000;

export interface SweepOptions {
  /** How to start a turn on a channel with no webhook in hand. */
  readonly senderFor: (
    channel: ChannelId
  ) => ((conversationId: string) => TurnSender) | undefined;
  readonly strandedAfterMs?: number;
  readonly silentAfterMs?: number;
  readonly unansweredAfterMs?: number;
  /** How to end a session at an address, for a deletion. With none, a deletion waits. */
  readonly endSession?: SessionEnder | undefined;
}

interface ConversationAt {
  readonly conversationId: string;
  readonly providerConversationId: string;
  readonly channel: string;
  readonly deliveryHint: string | null;
  readonly userId: string;
  readonly market: string;
}

/**
 * A burst no live handler has, answered from here: on the safe route, since nobody is waiting on
 * a reaction by now. Says whether it could be sent on at all.
 */
async function dispatchFromSweep(
  options: SweepOptions,
  row: ConversationAt,
  burst: {
    readonly turnKey: string;
    readonly throughId: bigint;
    readonly claimed: Parameters<typeof dispatchBurst>[0]["claimed"];
  },
  now: number
) {
  const channel = channelIdSchema.safeParse(row.channel);
  const sender = channel.success ? options.senderFor(channel.data) : undefined;
  const identity = await findIdentityForConversation(
    db,
    row.channel,
    row.userId
  );
  if (!channel.success || !sender || !identity) return false;
  await dispatchBurst({
    conversationId: row.conversationId,
    conversation: {
      channel: channel.data,
      conversationId: row.providerConversationId,
      deliveryHint: row.deliveryHint ?? undefined,
    },
    userId: row.userId,
    senderId: identity.externalId,
    phoneE164: identity.phoneE164,
    zone: personZone(identity, now),
    country: identity.country,
    market: row.market,
    subject: subjectHash(channel.data, identity.externalId),
    turnKey: burst.turnKey,
    throughId: burst.throughId,
    claimed: burst.claimed,
    // Nobody is waiting on a reaction by now, and the safe route needs no answer.
    decideRoute: () =>
      Promise.resolve({ route: safeTurnRoute, triage: "recovered" }),
    wasDisclosed: identity.disclosedAt !== null,
    stages: new TurnStages(now),
    sender: sender(row.conversationId),
  }).catch((cause: unknown) => {
    logFailure("sweep dispatch", cause);
  });
  return true;
}

async function answerStranded(options: SweepOptions, now: number) {
  const stranded = await listStrandedConversations(db, {
    olderThanMs: options.strandedAfterMs ?? strandedAfterMs,
    limit: batchSize,
    now,
  });
  let answered = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time keeps a backlog after an outage from arriving as a spike. */
  for (const row of stranded) {
    const channel = channelIdSchema.safeParse(row.channel);
    // Nothing is claimed that nobody could answer: no way to send, or nobody to send to.
    if (
      channel.success &&
      options.senderFor(channel.data) &&
      row.throughId !== null &&
      (await findIdentityForConversation(db, row.channel, row.userId))
    ) {
      const turnKey = `turn-${row.throughId.toString()}`;
      // One person's messages that cannot be read (words no key we hold opens, DAR13) leave that
      // person unanswered, never everyone the sweep has yet to reach.
      const claimed = await claimBurst(db, {
        conversationId: row.conversationId,
        throughId: row.throughId,
        claimKey: turnKey,
      }).catch((cause: unknown) => {
        logFailure("sweep dispatch", cause);
        return [];
      });
      if (
        claimed.length > 0 &&
        (await dispatchFromSweep(
          options,
          row,
          { turnKey, throughId: row.throughId, claimed },
          now
        ))
      ) {
        answered += 1;
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return answered;
}

/**
 * A reply the deployment went down in the middle of (decision NL5). For two minutes after the
 * process came back it is left to the framework, which re-runs the step it was in; one that has
 * still not moved by then is answered again from the start, in a session started over with what
 * was said, and they never hear "Something broke" for what was our outage. Says what it did.
 */
async function answerAgainAfterOutage(
  options: SweepOptions,
  row: Awaited<ReturnType<typeof listSilentTurns>>[number],
  outageEndedAt: number,
  now: number
): Promise<"left" | "answered" | "nothing"> {
  if (now < outageEndedAt + recoveryGraceMs) return "left";
  // Settled first, so the turn that answers again starts its session over with what was said.
  await settleConversationTurn(db, {
    turnKey: row.turnKey,
    conversationId: row.conversationId,
    outcome: "abandoned",
    errorCode: "outage",
    settledAt: now,
  });
  const turnKey = `${row.turnKey}-again`;
  const claimed = await reclaimTurnMessages(db, {
    conversationId: row.conversationId,
    turnKey: row.turnKey,
    claimKey: turnKey,
  });
  const throughId = claimed.reduce<bigint | undefined>(
    (most, message) =>
      most === undefined || message.id > most ? message.id : most,
    undefined
  );
  if (throughId === undefined) return "nothing";
  const sent = await dispatchFromSweep(
    options,
    row,
    { turnKey, throughId, claimed },
    now
  );
  return sent ? "answered" : "nothing";
}

/**
 * Turns that went quiet get the honest line, and their session is retired next time. A turn the
 * deployment went down in the middle of is answered again instead (NL5).
 */
async function giveUpOnSilentTurns(options: SweepOptions, now: number) {
  const silent = await listSilentTurns(db, {
    noProgressMs: options.silentAfterMs ?? silentAfterMs,
    noAnswerMs: options.unansweredAfterMs ?? unansweredAfterMs,
    limit: batchSize,
    now,
  });
  // Only an outage that ended lately can have cut a turn that is still open.
  const outage =
    silent.length === 0
      ? undefined
      : await latestOutageEndedSince(db, new Date(now - recentOutageMs)).catch(
          () => undefined
        );
  // A turn the outage cut was still moving when it began. One already quiet longer than that
  // before it began (an old turn an older sweep never reached) is not answered again (B2V1).
  const noProgressMs = options.silentAfterMs ?? silentAfterMs;
  let abandoned = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time: each is a message to a person. */
  for (const row of silent) {
    const lastAt = Math.max(0, ...Object.values(row.stages));
    // A message that came in after it last moved took it over (W12): that turn answers its words
    // too, and has its own sweep if it goes quiet, so nothing broke here to tell them about. S09's
    // "Something broke" in the run of 2026-11-20 was for a turn the next message had steered.
    if (row.laterDispatchedAt !== undefined && row.laterDispatchedAt > lastAt) {
      await settleConversationTurn(db, {
        turnKey: row.turnKey,
        conversationId: row.conversationId,
        outcome: "superseded",
        settledAt: now,
        alone: true,
      });
      continue;
    }
    if (
      outage?.endedAt &&
      !row.waitingOnAnswer &&
      lastAt < outage.endedAt.getTime() &&
      lastAt >= outage.startedAt.getTime() - noProgressMs
    ) {
      const done = await answerAgainAfterOutage(
        options,
        row,
        outage.endedAt.getTime(),
        now
      ).catch((cause: unknown) => {
        logFailure("sweep answer again", cause);
        return "left" as const;
      });
      if (done !== "left") abandoned += 1;
      continue;
    }
    const channel = channelIdSchema.safeParse(row.channel);
    const identity = await findIdentityForConversation(
      db,
      row.channel,
      row.userId
    );
    if (!channel.success || !identity) {
      // Nobody left to tell (an erased person, a channel no longer served): settled, with no
      // line sent, so it never comes back to fill the next sweep's page (cold audit 133).
      await settleConversationTurn(db, {
        turnKey: row.turnKey,
        conversationId: row.conversationId,
        outcome: "abandoned",
        errorCode: "no_identity",
        settledAt: now,
      });
      continue;
    }
    // Asked and not answered: that is theirs to leave, and nothing broke to tell them about.
    // A turn quiet for longer than a day (one an older sweep never reached) is settled with no
    // line: an apology for a message from last week tells them nothing (cold audit 133).
    if (
      !row.waitingOnAnswer &&
      now - lastAt < (options.unansweredAfterMs ?? unansweredAfterMs)
    ) {
      await apologize(
        {
          channel: channel.data,
          conversationId: row.conversationId,
          conversation: {
            channel: channel.data,
            conversationId: row.providerConversationId,
            deliveryHint: row.deliveryHint ?? undefined,
          },
          market: row.market,
          route: safeTurnRoute,
          turnKey: row.turnKey,
          inboundId: 0n,
          subjectHash: subjectHash(channel.data, identity.externalId),
        },
        "turn_failed"
      );
    }
    await settleConversationTurn(db, {
      turnKey: row.turnKey,
      conversationId: row.conversationId,
      outcome: "abandoned",
      settledAt: now,
    });
    abandoned += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return abandoned;
}

/** The contract's section 13: a held country's hash for 30 days, the rest for a year. */
async function purgeDeclines(now: number) {
  const { plane, signoffs } = await productionComposition.source.effective();
  // A number from the page goes on its date, and at once from a place that keeps no list now.
  await purgeWaitlist(db, {
    closedMarkets: marketsKeepingNoList({ plane, now, signoffs }),
    now,
  });
  // A name and an email from the landing site's form go on the same date (JWL8).
  await purgeWaitlistLeads(db, now);
  const purged = await purgeExpiredDeclines(db, {
    heldCountries: noCaptureCountries(plane),
    heldWindowMs: declineKeptDays.no_capture * dayMs,
    defaultWindowMs: declineKeptDays.waitlist * dayMs,
    now,
  });
  // Where they got to on the way in goes with the record of turning them away.
  await purgeOnboarding(db, {
    doorEventsBefore: new Date(now - 7 * dayMs),
    abandonedBefore: new Date(now - 365 * dayMs),
    declinedBefore: new Date(now - dayMs),
  });
  // A visit of the sign-up page lives 30 minutes, and goes a day after that (decision FI1). Its
  // own failure stops nothing else here, and the next sweep takes it.
  await purgePortalVisits(db, new Date(now)).catch((cause: unknown) => {
    logFailure("portal purge", cause);
  });
  // A code by text past its 10 minutes, a number's reference past the vendor's window, and a
  // proved number no chat took once its link has run out, each within a minute (SMS6, SMS11).
  await purgeEndedSignUpCodes(db, new Date(now)).catch((cause: unknown) => {
    logFailure("sign-up code purge", cause);
  });
  return purged;
}

export async function sweepMessaging(options: SweepOptions) {
  const now = Date.now();
  // A deletion someone said yes to goes ahead of anything else on this list.
  if (options.endSession) {
    await runDueErasures({ end: options.endSession }).catch(
      (cause: unknown) => {
        logFailure("sweep erasure", cause);
      }
    );
  }
  return {
    resent: await resendDueMessages(now),
    rightsRetried: await retryRightsAnswers(now),
    answered: await answerStranded(options, now),
    abandoned: await giveUpOnSilentTurns(options, now),
    declinesPurged: await purgeDeclines(now),
    // The landing site's list's welcome note, once, to a lead whose consent named it (WLM3).
    waitlistWelcomes: await sendWaitlistWelcomes(now).catch(
      (cause: unknown) => {
        logFailure("sweep waitlist welcome", cause);
        return { sent: 0, failed: 0, late: 0, held: 0 };
      }
    ),
    // A founder's invite from the console, mailed once, in the welcome notes' day's room (WLM31).
    waitlistInvites: await sendWaitlistInvites(now).catch((cause: unknown) => {
      logFailure("sweep waitlist invite", cause);
      return { sent: 0, failed: 0, held: 0 };
    }),
    // A pause that has passed says nothing to anyone, so it does not stay on their row.
    crisisPausesCleared: await clearPassedCrisisPauses(db, now),
    // The same for a warmth hold a grave turn set (EQ19): a time with no reason, gone once passed.
    warmthHoldsCleared: await clearPassedWarmthHolds(db, now).catch(
      (cause: unknown) => {
        logFailure("sweep warmth holds", cause);
        return 0;
      }
    ),
    // What others said in a group, and the agent's conversations there, past their hours (GR3).
    groups: await sweepGroups().catch((cause: unknown) => {
      logFailure("sweep groups", cause);
      return { lines: 0, conversations: 0 };
    }),
    // Filed mail past its market's retention, and nothing else of anyone's (AM6).
    filedPurged: await purgeExpiredFiled(db).catch((cause: unknown) => {
      logFailure("sweep filed", cause);
      return 0;
    }),
    // The work desk's cards and drafts past their 48 hours, for everyone (finding 145).
    workPurged: await purgeExpiredWork(new Date(now)).catch(
      (cause: unknown) => {
        logFailure("sweep work desk", cause);
        return { cards: 0, drafts: 0 };
      }
    ),
    // A line about something filed that quiet hours or the day's cap held back.
    filedTold: await retryFiledNotices().catch((cause: unknown) => {
      logFailure("sweep filed notices", cause);
      return 0;
    }),
    // A live location's point goes once its share has ended, so nothing keeps a trail (LM8).
    liveSharesEnded: await deleteEndedLocations(db, now).then(
      () => true,
      (cause: unknown) => {
        logFailure("sweep live locations", cause);
        return false;
      }
    ),
    // The urgent ladder, pairings, emptied accounts and the presence store (8F: ID7, LOC1).
    channels: await sweepChannels(now),
    // Care reminders due, circle asks nobody answered, ETA watches between moves (9A, CR5).
    circles: await sweepCircles(now).catch((cause: unknown) => {
      logFailure("sweep circles", cause);
      return { careSent: 0, asksExpired: 0, etaFired: 0, heldSent: 0 };
    }),
    // Cards and voice lists whose jobs ended tick in place, and ones past their time settle (AC7).
    actionCards: await refreshActionCards(now).then(
      () => true,
      (cause: unknown) => {
        logFailure("sweep action cards", cause);
        return false;
      }
    ),
  };
}
