/**
 * A tap on a button under a monitor's message (decisions WT6 and WT11), read with no model, from
 * the person the monitor is theirs, and nothing about the tap kept. Under a chaser: [Send] sends
 * exactly what it showed, after one last look that they have not replied meanwhile and the 20 s
 * every send in their name waits for an [Undo] (BD3, decision KT7); [Edit] asks what
 * to change, and the draft is in the chat for the turn that follows; [Later] asks when, and
 * [Tomorrow 9am] or [In 3 days] sets it again. Under a watch that goes on: [Stop watching]. Under a
 * brief: [Prep 1] sends the prep brief for the first meeting it named, and [Draft 1] goes on as
 * their words asking for a reply in their voice to the first reply owed it named, by its thread
 * (F63, CWK9). Under an errand's lines (er-r56): [Done, close it], [Tell them it's sorted], [Escalate]
 * and their [Send it], in `errand-resolve.ts`. Anything that is not one of these keys is left for
 * the next reader.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { errandMail } from "@config/settings";
import type { ChannelEvent, ButtonRows } from "@core/ports/channel";
import { laterAt } from "@core/monitors/chase";
import { outcomeUnknown } from "@core/ports/acting";
import {
  chaserDraftOf,
  errandChaseAnswered,
  errandStanding,
} from "@core/monitors/errand";
import type { ErrandWatchTarget } from "@core/monitors/errand";
import {
  laterButtons,
  owedDraftWords,
  readMonitorKey,
} from "@core/monitors/keys";
import type { MonitorKey } from "@core/monitors/keys";
import type { MonitorCopy } from "@core/monitors/model";
import { stoppedText, timeShown } from "@core/monitors/words";
import { helpCopySchema } from "@core/proactive/help";
import { fillName, senderIsProven } from "@core/turn/entry";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { findChannelIdentity } from "@db/services/messaging";
import {
  claimErrandChaser,
  monitorByHandle,
  monitorById,
  setErrandChaseAt,
  setMonitorStatus,
  settleErrandChaser,
  settleMonitor,
} from "@db/services/monitors";
import type { Monitor } from "@db/services/monitors";
import { claimDoorEvent } from "@db/services/onboarding";
import { readConversationForProactive } from "@db/services/proactive";
import { conversationIdFor } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { senderMayAnswer } from "../channel-signals";
import { sendOwed } from "../messaging/delivery";
import { withUndoIn } from "../messaging/undo";
import { subjectHash } from "../messaging/subject";
import { logFailure, newTraceId } from "../messaging/trace";
import { prepBriefFor } from "../proactive/prep";
import { onConnectedAccount } from "../google-workspace/client";
import { workMailboxOf } from "../work/mailbox";
import { repliedMeanwhile, sendChaser, settledChase } from "./chase";
import { isErrandWatch, watchSentMail } from "./errand";
import {
  closeErrandTap,
  escalateTap,
  furtherTap,
  lodgedTap,
  sendCloseOutTap,
  sendEscalationTap,
  sortedTap,
} from "./errand-resolve";
import { accountOwnerOf } from "./read";
import { monitorCopyOf } from "./switch";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

interface Tapped {
  readonly monitor: Monitor;
  readonly key: MonitorKey;
  readonly subject: string;
  readonly zone: string;
  /** Their own zone, where it is known (ESW9): an escalation's business days are counted in it. */
  readonly knownZone: string | undefined;
  readonly copy: MonitorCopy;
  readonly now: number;
  readonly channel: ChoiceEvent["conversation"]["channel"];
  /** The chat the tap came from, where a held send's countdown goes. */
  readonly conversationId: string;
  readonly conversation: ChoiceEvent["conversation"];
  readonly market: string;
  readonly say: (text: string, buttons?: ButtonRows) => Promise<void>;
  /**
   * A meeting's prep brief, said under the key every transcript reader frames as someone else's
   * words (SBD1, `outsideWordsLabel`).
   */
  readonly sayBrief: (text: string) => Promise<void>;
}

/** [Send]: one last look for a reply, then exactly the words and the address it showed. */
async function send(tap: Tapped) {
  const { monitor, copy } = tap;
  if (isErrandWatch(monitor.target)) {
    await sendErrandChaser(
      tap,
      monitor.target,
      tap.key.action.kind === "send" ? tap.key.action.at : undefined
    );
    return;
  }
  const target = monitor.target;
  const words = monitor.state.reply?.chase?.words;
  if (
    monitor.status !== "waiting" ||
    target.kind !== "reply" ||
    // A chaser is always from someone (`monitorTargetSchema`).
    target.from === undefined ||
    target.chase?.to === undefined ||
    words === undefined
  ) {
    await tap.say(copy.chaseGone);
    return;
  }
  const chased = { ...target, chase: target.chase };
  const to = target.chase.to;
  if (
    await repliedMeanwhile({
      monitor,
      target: chased,
      subject: tap.subject,
      now: tap.now,
    })
  ) {
    await settleMonitor(db, {
      scope: scopeOf(monitor),
      id: monitor.id,
      from: "waiting",
      to: "done",
      state: settledChase(monitor.state, "replied", tap.now),
      now: tap.now,
    });
    await tap.say(fill(copy.chaseRepliedMeanwhile, { who: target.from }));
    return;
  }
  // Settled first, so a second tap finds nothing waiting and sends nothing more.
  const settled = await settleMonitor(db, {
    scope: scopeOf(monitor),
    id: monitor.id,
    from: "waiting",
    to: "done",
    state: settledChase(monitor.state, "sent", tap.now),
    now: tap.now,
  });
  if (!settled) {
    await tap.say(copy.chaseGone);
    return;
  }
  // 20 s to take it back, as every send in their name has (BD3): "Sending in 20 s." with [Undo].
  // Only the hold and the send are its failure path (AE152): once the mail went, nothing after it
  // says it did not, or sets it waiting for a second [Send].
  const held = await withUndoIn({
    where: {
      conversationId: tap.conversationId,
      conversation: tap.conversation,
      market: tap.market,
      subjectHash: tap.subject,
    },
    kind: "mail",
    send: () =>
      sendChaser({
        monitor,
        target: chased,
        words,
        to,
        subject: tap.subject,
        channel: tap.channel,
        traceId: newTraceId(),
      }),
  }).then(
    (outcome) => ({ outcome }),
    (cause: unknown) => ({ cause })
  );
  if ("cause" in held) {
    logFailure("chaser send", held.cause);
    // It did not go, or its answer was lost and it may have (ONP10): either way it waits on their
    // tap again, words and all. A waiting chaser is never looked at by the sweep, so nothing of
    // ours sends it by itself: only their own [Send] does, and a lost answer says it may have gone.
    await settleMonitor(db, {
      scope: scopeOf(monitor),
      id: monitor.id,
      from: "done",
      to: "waiting",
      state: monitor.state,
      now: tap.now,
    });
    await tap.say(
      fill(
        outcomeUnknown(held.cause)
          ? copy.chaseSendUnknown
          : copy.chaseSendFailed,
        { to }
      )
    );
    return;
  }
  if (!held.outcome.sent) {
    // Taken back: it waits again, words and all, and the countdown already says nothing went.
    await settleMonitor(db, {
      scope: scopeOf(monitor),
      id: monitor.id,
      from: "done",
      to: "waiting",
      state: monitor.state,
      now: Date.now(),
    });
    return;
  }
  await tap.say(fill(copy.chaseSent, { to })).catch((cause: unknown) => {
    logFailure("chaser sent line", cause);
  });
}

/** [Tomorrow 9am] or [In 3 days]: the chaser is set again for then, out of their night. */
async function later(tap: Tapped, choice: "tomorrow" | "three_days") {
  const { monitor, copy } = tap;
  const target = monitor.target;
  if (target.kind !== "reply" || target.chase === undefined) {
    await tap.say(copy.chaseGone);
    return;
  }
  const at = laterAt({ choice, zone: tap.zone, now: tap.now });
  // An errand watch's chase is theirs alone to set (AE101): its time and that they named it, in
  // one step, while it goes on looking; the look meanwhile changes nothing of it (AE100).
  if (isErrandWatch(target)) {
    const set = await setErrandChaseAt(db, {
      scope: scopeOf(monitor),
      id: monitor.id,
      at,
      now: tap.now,
    });
    await tap.say(
      set
        ? fill(copy.chaseLaterSet, {
            when: timeShown(new Date(at).toISOString(), tap.zone, tap.now),
          })
        : copy.chaseGone
    );
    return;
  }
  const reply = monitor.state.reply ?? { since: tap.now, seen: [] };
  const rearmed = await settleMonitor(db, {
    scope: scopeOf(monitor),
    id: monitor.id,
    from: monitor.status === "active" ? "active" : "waiting",
    to: "active",
    target: { ...target, chase: { ...target.chase, at } },
    state: { ...monitor.state, reply: { ...reply, chase: {} } },
    nextCheckAt: at,
    now: tap.now,
  });
  await tap.say(
    rearmed
      ? fill(copy.chaseLaterSet, {
          when: timeShown(new Date(at).toISOString(), tap.zone, tap.now),
        })
      : copy.chaseGone
  );
}

/**
 * [Send] on an errand's chaser (core-build, AE137; core-fix, AE144): exactly the draft its line
 * showed, by the chase time its button carries, to the address and in reply to the mail kept with
 * it, unless that party answered meanwhile (AE92). A follow-up that moved the chase since changes
 * none of that; a newer draft that replaced it makes this one out of date, said plainly, and
 * nothing goes. A [Send] from before buttons carried a time takes the newest draft no chaser went
 * for. That chase time is taken in hand first, under the row's lock, so a second tap sends nothing;
 * nothing else of the watch is touched and no look is waited on. Once the mail went, no chaser goes
 * for that time again; taken back or failed, the hold is let go and the words are still there, so
 * [Send] can be tapped again at once (AE107).
 */
async function sendErrandChaser(
  tap: Tapped,
  target: ErrandWatchTarget,
  shownFor: number | undefined
) {
  const { monitor, copy } = tap;
  const chase = target.chase;
  const sentFor = chase?.sentFor ?? 0;
  const drafts = monitor.state.reply?.chase?.drafts ?? {};
  const times = Object.keys(drafts).map(Number);
  const newest = Math.max(0, ...times.filter((at) => at > sentFor));
  const of = shownFor ?? newest;
  const held = of === 0 ? undefined : drafts[String(of)];
  const draft = held === undefined ? undefined : chaserDraftOf(held);
  // A draft from before its address was kept goes to the chase's party only while the chase is
  // still the one it was written for.
  const to =
    draft?.to ??
    (draft !== undefined &&
    chase !== undefined &&
    errandStanding(target, monitor.state).chaseAt === of
      ? chase.to
      : undefined);
  const replaced = times.find((at) => at > of && at > sentFor);
  if (
    monitor.status === "active" &&
    chase !== undefined &&
    replaced !== undefined &&
    of > sentFor
  ) {
    const newer = drafts[String(replaced)];
    await tap.say(
      fill(copy.chaseOutOfDate, {
        to:
          (newer === undefined ? undefined : chaserDraftOf(newer).to) ??
          chase.to ??
          target.from ??
          "",
      })
    );
    return;
  }
  if (
    monitor.status !== "active" ||
    chase === undefined ||
    draft === undefined ||
    to === undefined
  ) {
    await tap.say(copy.chaseGone);
    return;
  }
  const words = draft.words;
  // The party and the send the draft chases, as its line showed them.
  const shown = { to, sentAt: draft.sentAt ?? chase.sentAt };
  const claimed = await claimErrandChaser(db, {
    scope: scopeOf(monitor),
    id: monitor.id,
    of,
    now: tap.now,
    claimMs: errandMail.chaserClaimMs,
  });
  if (!claimed) {
    await tap.say(copy.chaseGone);
    return;
  }
  const settle = (sent: boolean) =>
    settleErrandChaser(db, {
      id: monitor.id,
      of,
      claimedAt: tap.now,
      sent,
      now: Date.now(),
    });
  const who = shown.to;
  // The party it chases answered, by the log as it stands: nothing is sent, and the watch goes on.
  if (
    isErrandWatch(claimed.target) &&
    errandChaseAnswered(claimed.target, claimed.state, shown)
  ) {
    await settle(false);
    await tap.say(fill(copy.chaseRepliedMeanwhile, { who }));
    return;
  }
  // 20 s to take it back, as every send in their name has (BD3): "Sending in 20 s." with [Undo].
  // Only the hold and the send are inside the failure path: a failure there means no mail went.
  const sending = await withUndoIn({
    where: {
      conversationId: tap.conversationId,
      conversation: tap.conversation,
      market: tap.market,
      subjectHash: tap.subject,
    },
    kind: "mail",
    send: async () => {
      // Read once more as it is about to go, after the 20 s: a [Stop] or a forget meanwhile means
      // nothing goes (AE150), and an answer a look placed meanwhile stops it too (AE99). No tap
      // waited on a look.
      const now = await monitorById(db, monitor.id);
      if (now?.status !== "active") throw new StoppedMeanwhile();
      // Still this tap's claim, and nothing sent for this chase time yet: a second tap that claimed
      // after this one's lapsed, or a send already recorded, means this one sends nothing (core-cold3).
      const nowChase = "chase" in now.target ? now.target.chase : undefined;
      if (
        (nowChase?.sentFor ?? 0) >= of ||
        nowChase?.sendClaim?.for !== of ||
        nowChase.sendClaim.at !== tap.now
      ) {
        throw new ClaimLost();
      }
      if (
        isErrandWatch(now.target) &&
        errandChaseAnswered(now.target, now.state, shown)
      ) {
        throw new AnsweredMeanwhile();
      }
      return sendChaser({
        monitor,
        target: {
          ...target,
          chase: {
            ...chase,
            to,
            subject: draft.subject ?? chase.subject,
            inReplyTo: draft.inReplyTo ?? chase.inReplyTo,
          },
        },
        words,
        to,
        subject: tap.subject,
        channel: tap.channel,
        traceId: newTraceId(),
        chaseAt: of,
      });
    },
  }).then(
    (outcome) => ({ outcome }),
    (cause: unknown) => ({ cause })
  );
  if ("cause" in sending) {
    await settle(false);
    if (sending.cause instanceof StoppedMeanwhile) {
      await tap.say(copy.chaseStopped);
      return;
    }
    if (sending.cause instanceof AnsweredMeanwhile) {
      await tap.say(fill(copy.chaseRepliedMeanwhile, { who }));
      return;
    }
    if (sending.cause instanceof ClaimLost) {
      await tap.say(copy.chaseGone);
      return;
    }
    logFailure("chaser send", sending.cause);
    // Its hold let go above, the words kept: a lost answer (ONP10) may have sent it, so it is said
    // so, and only their own [Send] sends again; the watch's looks never send a chaser.
    await tap.say(
      fill(
        outcomeUnknown(sending.cause)
          ? copy.chaseSendUnknown
          : copy.chaseSendFailed,
        { to }
      )
    );
    return;
  }
  if (!sending.outcome.sent) {
    // Taken back: the countdown already says nothing went.
    await settle(false);
    return;
  }
  await afterChaserWent(tap, {
    settle: async () => {
      await settle(true);
    },
    mail: sending.outcome.result,
    to,
    subject: draft.subject ?? chase.subject ?? target.errand.subject ?? "",
  });
}

/**
 * What follows a chaser mail that went (AE152): that it went is written first, so no second
 * [Send] goes for that time; then its Message-ID joins the watch (AE146) and they hear it went.
 * Nothing here is the send's failure path: an error is logged, never said as "didn't send", and
 * never lets a hold go.
 */
async function afterChaserWent(
  tap: Tapped,
  went: {
    readonly settle: () => Promise<void>;
    readonly mail: Awaited<ReturnType<typeof sendChaser>>;
    readonly to: string;
    readonly subject: string;
  }
) {
  const { monitor, copy } = tap;
  // Once more if the first write fails: a hold left standing only bars a second send until it is old.
  await went
    .settle()
    .catch(() => went.settle())
    .catch((cause: unknown) => {
      logFailure("chaser settle", cause);
    });
  // The chaser is a send in the watch's thread: its Message-ID joins the watch, so a reply to it
  // is placed, asking nobody again (AE146). A join that fails never undoes the send.
  if (went.mail.threadId !== undefined) {
    await watchSentMail({
      stack: productionComposition.stackFor(monitor.market),
      scope: scopeOf(monitor),
      owner: {
        userId: accountOwnerOf(monitor.createdByUserId),
        conversationId: monitor.conversationId,
        conversationChannel: monitor.conversationChannel,
        channel: tap.channel,
        market: monitor.market,
        subjectHash: tap.subject,
      },
      sent: { id: went.mail.id, threadId: went.mail.threadId },
      mail: { to: [went.to], cc: [], subject: went.subject },
      now: Date.now(),
      asks: false,
    }).catch((cause: unknown) => {
      logFailure("chaser watch", cause);
    });
  }
  await tap
    .say(fill(copy.chaseSent, { to: went.to }))
    .catch((cause: unknown) => {
      logFailure("chaser sent line", cause);
    });
}

/** The party a chaser goes to answered while its [Send] waited out its 20 s: nothing went. */
class AnsweredMeanwhile extends Error {}

/** The watch was stopped, forgotten or ended while its [Send] waited out its 20 s: nothing went. */
class StoppedMeanwhile extends Error {}

/** Another [Send] holds this chase time, or its chaser already went: this one sends nothing. */
class ClaimLost extends Error {}

/** [Prep 1]: the prep brief for the meeting the brief named in that place. */
async function prep(tap: Tapped, meeting: number) {
  const { monitor } = tap;
  const named = monitor.state.brief?.meetings?.[meeting - 1];
  const { plane } = await productionComposition.source.effective();
  const helpCopy = helpCopySchema.parse(
    Object.fromEntries(
      Object.entries(plane.copy.help).map(([key, text]) => [
        key,
        fillName(plane, text),
      ])
    )
  );
  if (monitor.target.kind !== "brief" || !named) {
    await tap.say(tap.copy.chaseGone);
    return;
  }
  const stack = productionComposition.stackFor(monitor.market);
  const start = Date.parse(named.start);
  // In their Google Calendar, or their Outlook calendar where that is what they have (CWK7).
  const owner = accountOwnerOf(monitor.createdByUserId);
  const mailbox = await workMailboxOf(owner);
  const events = await onConnectedAccount({
    userId: owner,
    provider: mailbox,
    stack,
    ability: "calendar.read",
    ctl: () => ({
      market: monitor.market,
      signal: AbortSignal.timeout(10_000),
      correlationHash: tap.subject,
    }),
    // Their own tap waits on it: a read of theirs, never background work (OLK18).
    asked: () => Promise.resolve(true),
    execute: (gated, access, ctl) =>
      gated.calendar.listEvents(
        {
          access,
          calendarId: "primary",
          timeMin: new Date(start - 60_000).toISOString(),
          timeMax: new Date(start + 60_000).toISOString(),
          maxResults: 20,
        },
        ctl
      ),
  });
  const event = events.find((each) => each.id === named.eventId);
  if (!event) {
    await tap.say(
      fill(helpCopy.prepNotFound, {
        when: `at ${timeShown(named.start, tap.zone, tap.now)}`,
      })
    );
    return;
  }
  const brief = await prepBriefFor({
    userId: accountOwnerOf(monitor.createdByUserId),
    market: monitor.market,
    subject: tap.subject,
    event,
    zone: tap.zone,
    now: tap.now,
    copy: helpCopy,
    // The mail of the calendar the meeting came from, for the person who tapped (OLK24).
    mailbox,
    asked: true,
  });
  await tap.sayBrief(brief.text);
}

function scopeOf(monitor: Monitor) {
  return { workspaceId: monitor.workspaceId, userId: monitor.createdByUserId };
}

/**
 * "handled", "not_ours", for [Send] the send itself, which waits out its 20 s for an [Undo] and
 * so runs after the tap is acknowledged (KT7), as "undo" typed does, and for [Draft n] the words
 * it goes on as (F63).
 */
export async function passMonitorTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<
  | "handled"
  | "not_ours"
  | { readonly later: () => Promise<void> }
  | { readonly words: string }
> {
  const { door, event } = input;
  const key = readMonitorKey(event.optionId);
  if (!key) return "not_ours";
  const channel = event.conversation.channel;
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  if (!conversationId) return "not_ours";
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity) return "not_ours";
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone: identity.phoneE164 ?? undefined,
    })
  ) {
    return "not_ours";
  }
  const scope = accessScopeForUser(`better-auth:${identity.userId}`);
  const monitor = await monitorByHandle(db, { scope, handle: key.monitor });
  const subject = subjectHash(channel, event.senderId);
  const market = monitor?.market ?? identity.market;
  if (!(await senderMayAnswer(door, market, channel, subject))) {
    return "not_ours";
  }
  // A provider's retry of the same tap does the same once.
  if (!(await claimDoorEvent(db, channel, event.eventId))) return "handled";
  const copy = monitorCopyOf(plane);
  let sent = 0;
  const sayAs = async (
    text: string,
    buttons: ButtonRows | undefined,
    mark: "" | "prep:"
  ) => {
    sent += 1;
    await sendOwed({
      conversationId,
      conversation: event.conversation,
      market,
      subjectHash: subject,
      key: `monitor-tap:${event.eventId}:${mark}${String(sent)}`,
      body: fillName(plane, text),
      bubbles: [fillName(plane, text)],
      buttons,
    });
  };
  const say = (text: string, buttons?: ButtonRows) => sayAs(text, buttons, "");
  if (!monitor) {
    await say(copy.chaseGone);
    return "handled";
  }
  const now = Date.now();
  const row = await readConversationForProactive(db, monitor.conversationId);
  const knownZone = row ? personZone(row, now).zone : undefined;
  const tapped: Tapped = {
    monitor,
    key,
    subject,
    zone: knownZone ?? "UTC",
    knownZone,
    copy,
    now,
    channel,
    conversationId,
    conversation: event.conversation,
    market,
    say,
    sayBrief: (text) => sayAs(text, undefined, "prep:"),
  };
  // An escalation's or a close-out's [Send it] waits out its 20 s for an [Undo], as [Send] does, and
  // [Escalate] reads their mailbox and the organisation's own page before it shows anything (esc,
  // EX4), so each runs after the tap is acknowledged.
  if (
    key.action.kind === "send_escalation" ||
    key.action.kind === "send_close_out" ||
    key.action.kind === "escalate"
  ) {
    const sends =
      key.action.kind === "send_escalation"
        ? sendEscalationTap
        : key.action.kind === "escalate"
          ? escalateTap
          : sendCloseOutTap;
    return {
      later: async () => {
        try {
          await sends(tapped);
        } catch (cause) {
          logFailure("monitor tap", cause);
          await say(copy.chaseGone).catch(() => undefined);
        }
      },
    };
  }
  if (key.action.kind === "send") {
    return {
      later: async () => {
        try {
          await send(tapped);
        } catch (cause) {
          logFailure("monitor tap", cause);
          await say(copy.chaseGone).catch(() => undefined);
        }
      },
    };
  }
  // [Draft n]: a reply in their voice needs a model, so it goes on as their words (F63, CWK9).
  if (key.action.kind === "draft") {
    const words =
      monitor.target.kind === "brief"
        ? owedDraftWords(monitor.state.brief?.owed, key.action.owed)
        : undefined;
    if (words === undefined) {
      await say(copy.chaseGone);
      return "handled";
    }
    return { words };
  }
  try {
    switch (key.action.kind) {
      case "edit":
        await say(copy.chaseEditAsk);
        break;
      case "later":
        await say(copy.chaseLaterAsk, laterButtons(monitor.id, copy));
        break;
      case "tomorrow":
      case "three_days":
        await later(tapped, key.action.kind);
        break;
      case "stop": {
        const stopped = await setMonitorStatus(db, {
          scope,
          id: monitor.id,
          status: "stopped",
          now,
        });
        await say(stoppedText(stopped ? [stopped] : [], copy));
        break;
      }
      case "prep":
        await prep(tapped, key.action.meeting);
        break;
      case "close":
        await closeErrandTap(tapped);
        break;
      case "sorted":
        await sortedTap(tapped);
        break;
      // An escalation's portal step lodged on their word (ESW6), and a step given on their choice
      // (ESW7): each reads the row and writes or shows, with no mailbox read and nothing sent.
      case "lodged":
        await lodgedTap(tapped);
        break;
      case "further":
        await furtherTap(tapped);
        break;
    }
  } catch (cause) {
    logFailure("monitor tap", cause);
    await say(copy.chaseGone).catch(() => undefined);
  }
  return "handled";
}
