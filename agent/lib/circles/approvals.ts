/**
 * Two-person approvals (wave 9, 9A; bet 22, CR-02, decision CR10). Two people who agreed a cap
 * (`spend_approval`) each have their spends over it wait for the other's tap, in the other's own
 * chat, bound to exactly where the money goes and how much. The spender's own yes is still asked by
 * the tool that spends, every time: the second yes is on top of theirs, never in place of it. One
 * approval covers one spend, for a day; a decline stands for that spend for a day too, so asking
 * again is not a way round it. A spend in another currency than the cap's waits as well (fail
 * closed). Nothing here moves money: payment rails stay off (BK13).
 */
import type { ChannelEvent } from "@core/ports/channel";
import { circleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import { capSaid } from "@core/circles/lines";
import {
  approvalBinding,
  capThatHolds,
  circleLimits,
} from "@core/circles/model";
import { capAmountOf } from "@core/browser/commit";
import { priceText } from "@core/turn/disclosure";
import { personZone } from "@core/turn/timezone/person";
import { shownIn } from "@core/work/slots";
import { db } from "@db";
import {
  askByShort,
  createAsk,
  linkById,
  liveScopesOfSubject,
  moveAsk,
  spendAskFor,
} from "@db/services/circles";
import { readTask } from "@db/services/tasks";
import { auditLater } from "../messaging/trace";
import type { Tapper } from "./invites";
import { chatOf, circleWords, homeChatOf, reachMember, sayIn } from "./reach";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

export type SecondYes =
  /** No cap of theirs holds this spend. */
  | { readonly outcome: "clear" }
  /** The other person approved exactly this; that approval is now spent. */
  | { readonly outcome: "approved"; readonly approver: string }
  /** It waits for their tap, asked now or before. */
  | {
      readonly outcome: "waiting";
      readonly approver: string;
      readonly cap: string;
      readonly askedNow: boolean;
    }
  | { readonly outcome: "declined"; readonly approver: string };

/** Names each side uses, from the link: what the spender calls the approver, and the reverse. */
async function namesOn(linkId: string, spenderUserId: string) {
  const link = await linkById(db, linkId);
  if (!link) return { approver: "them", spender: "Someone" };
  const spenderIsA = link.aUserId === spenderUserId;
  return {
    approver: spenderIsA ? link.aCallsB : link.bCallsA,
    spender: spenderIsA ? link.bCallsA : link.aCallsB,
  };
}

/**
 * The second yes a spend of theirs needs, if any: what every tool that spends calls once their own
 * yes is in hand and before any rail or store hears of it.
 */
export async function secondYesFor(input: {
  readonly userId: string;
  readonly conversationId: string;
  /** Where the money goes: the store's site, or the payee's name. */
  readonly payee: string;
  /** What it is, in a few words, as the spender was shown it. */
  readonly what: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}): Promise<SecondYes> {
  const caps = await liveScopesOfSubject(db, {
    scope: "spend_approval",
    subjectUserId: input.userId,
  });
  const held = capThatHolds(
    caps.flatMap((scope) =>
      scope.capMinor === null || scope.currency === null
        ? []
        : [{ ...scope, capMinor: scope.capMinor, currency: scope.currency }]
    ),
    { amountMinor: input.amountMinor, currency: input.currency }
  );
  if (!held) return { outcome: "clear" };
  const names = await namesOn(held.linkId, input.userId);
  const binding = approvalBinding({
    payee: input.payee,
    amountMinor: input.amountMinor,
    currency: input.currency,
  });
  const existing = await spendAskFor(db, {
    askerUserId: input.userId,
    binding,
    now: input.now,
  });
  if (existing?.state === "approved") {
    const used = await moveAsk(db, {
      id: existing.id,
      from: ["approved"],
      to: "used",
      now: input.now,
    });
    if (used) {
      auditLater({
        type: "circle.spend_answered",
        actor: { kind: "user" },
        subject: input.subjectHash,
        market: input.market,
        target: { kind: "circle_ask", id: existing.id },
        reasonCode: "approval_used",
        money: true,
      });
      return { outcome: "approved", approver: names.approver };
    }
  }
  if (existing?.state === "declined") {
    return { outcome: "declined", approver: names.approver };
  }
  const cap = capSaid(held);
  if (existing?.state === "asked") {
    return {
      outcome: "waiting",
      approver: names.approver,
      cap,
      askedNow: false,
    };
  }
  const approverChat = await homeChatOf(held.viewerUserId);
  if (!approverChat) {
    return {
      outcome: "waiting",
      approver: names.approver,
      cap,
      askedNow: false,
    };
  }
  const ask = await createAsk(db, {
    kind: "spend",
    linkId: held.linkId,
    askerUserId: input.userId,
    answererUserId: held.viewerUserId,
    askerConversationId: input.conversationId,
    answererConversationId: approverChat.conversationId,
    binding,
    payee: input.payee.slice(0, 200),
    what: input.what.slice(0, 200),
    amountMinor: input.amountMinor,
    currency: input.currency,
    capMinor: held.capMinor,
    expiresAt: new Date(input.now + circleLimits.approvalAskMs),
    now: input.now,
  });
  const { copy, fill } = await circleWords();
  const amount = priceText({
    amountMinor: input.amountMinor,
    currency: input.currency,
  });
  await reachMember({
    userId: held.viewerUserId,
    key: `circle-spend:${ask.id}`,
    text: fill(copy.spendAsk, {
      subject: names.spender,
      amount,
      payee: input.payee,
      what: input.what,
      cap,
    }),
    buttons: [
      [
        {
          kind: "callback",
          label: fill(copy.spendApproveButton, { amount }).slice(0, 64),
          value: circleKey({ kind: "spend_yes", id: ask.id }),
        },
      ],
      [
        {
          kind: "callback",
          label: copy.spendDeclineButton,
          value: circleKey({ kind: "spend_no", id: ask.id }),
        },
      ],
    ],
    urgent: true,
    about: input.userId,
    now: input.now,
  });
  auditLater({
    type: "circle.spend_asked",
    actor: { kind: "user" },
    subject: input.subjectHash,
    market: input.market,
    target: { kind: "circle_ask", id: ask.id },
    money: true,
    detail: {
      amountMinor: input.amountMinor,
      currency: input.currency,
      payee: input.payee.slice(0, 200),
    },
  });
  return { outcome: "waiting", approver: names.approver, cap, askedNow: true };
}

/** What a tool says to the model when a spend waits on, or was declined by, the other person. */
export function secondYesNote(
  result: Exclude<SecondYes, { outcome: "clear" | "approved" }>
) {
  if (result.outcome === "declined") {
    return `${result.approver} declined this spend in their own chat, so nothing was asked of any store or wallet and nothing was paid. Tell them in a line; it can't be asked again today.`;
  }
  return result.askedNow
    ? `This is over the ${result.cap} they and ${result.approver} agreed, so it waits for ${result.approver}'s tap in ${result.approver}'s own chat. I've asked ${result.approver} with the exact amount and where it goes. Nothing was paid. Tell them in one line, and say nothing more: once ${result.approver} approves they get a [Go ahead] to carry on.`
    : `This still waits for ${result.approver}'s tap: it is over the ${result.cap} they agreed, and ${result.approver} has been asked already. Nothing was paid. Tell them in one line.`;
}

/**
 * The same, said to the spender in fixed words where no model speaks: a tap on the money card's
 * [Pay] (XJ2).
 */
export async function secondYesSaid(
  result: Exclude<SecondYes, { outcome: "clear" | "approved" }>
) {
  const { copy, fill } = await circleWords();
  if (result.outcome === "declined") {
    return fill(copy.spendDeclinedStands, { other: result.approver });
  }
  return fill(result.askedNow ? copy.spendWaitsAsked : copy.spendStillWaits, {
    other: result.approver,
    cap: result.cap,
  });
}

/**
 * [Approve] or [Decline] from the one asked, or the spender's [Go ahead] once approved, which goes
 * on as their words for the turn that spends: their own yes is still asked there.
 */
export async function tapSpend(input: {
  readonly tap: Extract<CircleTap, { readonly kind: "spend_yes" | "spend_no" }>;
  readonly event: ChoiceEvent;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, event, tapper, now } = input;
  const ask = await askByShort(db, tap.id);
  if (
    ask?.kind !== "spend" ||
    ask.answererUserId !== tapper.userId ||
    ask.amountMinor === null ||
    ask.currency === null ||
    ask.payee === null
  ) {
    return;
  }
  const here = await chatOf(tapper.conversationId);
  if (!here) return;
  const { copy, fill } = await circleWords();
  const key = `circle-spend-tap:${event.eventId}`;
  if (ask.expiresAt.getTime() <= now) {
    await sayIn(here, key, copy.codeSpent);
    return;
  }
  const yes = tap.kind === "spend_yes";
  const moved = await moveAsk(db, {
    id: ask.id,
    from: ["asked"],
    to: yes ? "approved" : "declined",
    byUserId: tapper.userId,
    now,
    // An approval holds a day from when it was given, and is spent by one purchase.
    expiresAt: yes ? now + circleLimits.approvalHoldsMs : undefined,
  });
  if (!moved) {
    await sayIn(here, key, copy.codeSpent);
    return;
  }
  const names = await namesOn(ask.linkId, ask.askerUserId);
  const amount = priceText({
    amountMinor: ask.amountMinor,
    currency: ask.currency,
  });
  const values = {
    other: names.approver,
    subject: names.spender,
    amount,
    payee: ask.payee,
    what: ask.what ?? "",
  };
  await sayIn(
    here,
    key,
    fill(yes ? copy.spendApprovedApprover : copy.spendDeclinedApprover, values)
  );
  await reachMember({
    userId: ask.askerUserId,
    key: `circle-spend-answer:${ask.id}`,
    text: fill(
      yes ? copy.spendApprovedSpender : copy.spendDeclinedSpender,
      values
    ),
    buttons: yes
      ? [
          [
            {
              kind: "callback",
              label: copy.spendGoAheadButton,
              value: circleKey({ kind: "spend_go", id: ask.id }),
            },
          ],
        ]
      : undefined,
    urgent: true,
    now,
  });
  auditLater({
    type: "circle.spend_answered",
    actor: { kind: "user" },
    subject: tapper.subjectHash,
    market: tapper.market,
    target: { kind: "circle_ask", id: ask.id },
    reasonCode: yes ? "approved" : "declined",
    money: true,
  });
}

/** The spender's [Go ahead]: their own words for the turn that spends, which asks them again. */
export async function goAheadWords(input: {
  readonly tap: Extract<CircleTap, { readonly kind: "spend_go" }>;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const ask = await askByShort(db, input.tap.id);
  if (
    ask?.kind !== "spend" ||
    ask.askerUserId !== input.tapper.userId ||
    ask.state !== "approved" ||
    ask.amountMinor === null ||
    ask.currency === null ||
    ask.payee === null ||
    ask.expiresAt.getTime() <= input.now
  ) {
    return undefined;
  }
  const { copy, fill } = await circleWords();
  const names = await namesOn(ask.linkId, ask.askerUserId);
  return fill(copy.spendGoAheadWords, {
    other: names.approver,
    what: ask.what ?? "it",
    payee: ask.payee,
    amount: priceText({ amountMinor: ask.amountMinor, currency: ask.currency }),
  });
}

/** Asks whose time ran out unanswered: whoever asked hears once that nothing came of it. */
export async function tellExpiredAsks(
  expired: readonly {
    readonly id: string;
    readonly kind: string;
    readonly askerUserId: string;
    readonly linkId: string;
    readonly payee: string | null;
    readonly amountMinor: number | null;
    readonly currency: string | null;
    readonly startsAt: Date | null;
  }[],
  now: number
) {
  const { copy, fill } = await circleWords();
  for (const ask of expired) {
    if (ask.kind === "time" && ask.startsAt !== null) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A few a day at most.
      const names = await namesOn(ask.linkId, ask.askerUserId);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const asker = await homeChatOf(ask.askerUserId);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await reachMember({
        userId: ask.askerUserId,
        key: `circle-time-expired:${ask.id}`,
        text: fill(copy.timeExpired, {
          other: names.approver,
          when: shownIn(
            ask.startsAt.getTime(),
            (asker ? personZone(asker.row, now).zone : undefined) ?? "UTC"
          ),
        }),
        now,
      });
      continue;
    }
    if (
      ask.kind !== "spend" ||
      ask.amountMinor === null ||
      ask.currency === null ||
      ask.payee === null
    ) {
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- A few a day at most.
    const names = await namesOn(ask.linkId, ask.askerUserId);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await reachMember({
      userId: ask.askerUserId,
      key: `circle-spend-expired:${ask.id}`,
      text: fill(copy.spendExpired, {
        other: names.approver,
        amount: priceText({
          amountMinor: ask.amountMinor,
          currency: ask.currency,
        }),
        payee: ask.payee,
      }),
      now,
    });
  }
}

/**
 * The same second yes for a press that commits them on a site (the browser's `actGate`): the total
 * the press is bound to, read as one amount by its own mark (`moneyOfTotal`; a bare dollar is
 * their market's where it pays in dollars), and the site as where it goes. A total in another
 * currency than the cap's waits, as any spend does. A total with no amount in a currency in it
 * waits where a cap could hold it (cold audit 33, 280), and otherwise the press is still asked of
 * them, saying no total could be read (decision XJ2).
 * Undefined when nothing holds it, else the reason the press waits.
 */
export async function secondYesForPress(input: {
  readonly taskId: string;
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly site: string;
  readonly button: string;
  readonly total: string;
  /** The page's later charge, where it names one: a trial's renewal (`repeatShown`, C3F5). */
  readonly repeat?: string | undefined;
  readonly currency: string;
}): Promise<string | undefined> {
  // Nothing due now with a charge to come ("$0.00 today, then $499.00/year") is measured on what
  // comes later, so a trial over the cap waits too (C3F5, finding 99).
  const amount = capAmountOf(
    input.total,
    input.repeat ?? "",
    input.currency || undefined
  );
  if (amount === undefined) {
    // No amount in a currency could be read. Where a cap in their circle could hold this press,
    // it waits rather than slipping past the cap unread (cold audit 33, 280; A2D4); with no cap there
    // is nothing to hold, and the press is still asked of them.
    const caps = await liveScopesOfSubject(db, {
      scope: "spend_approval",
      subjectUserId: input.userId,
    });
    return caps.some((cap) => cap.capMinor !== null && cap.currency !== null)
      ? "The total on this page could not be read as an amount in one currency, and a spend cap in their circle holds presses like this. Nothing was pressed: stop here and hand back."
      : undefined;
  }
  // A read that fails throws, and the gate refuses the press: no answer is never a pass.
  const task = await readTask(db, input.taskId);
  if (!task) {
    return "This errand is no longer on record. Nothing was pressed: stop here and hand back.";
  }
  const second = await secondYesFor({
    userId: input.userId,
    conversationId: task.conversationId,
    payee: input.site,
    what: input.button.slice(0, 80),
    amountMinor: amount.minor,
    currency: amount.currency,
    subjectHash: input.subjectHash,
    market: input.market,
    now: Date.now(),
  });
  return second.outcome === "waiting" || second.outcome === "declined"
    ? `${secondYesNote(second)} Nothing was pressed: stop here and hand back.`
    : undefined;
}
