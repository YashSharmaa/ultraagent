/**
 * A circle invite, from the ask to the link (wave 9, 9A; bet G1, decisions CR2 and CR3). The inviter
 * says who and what; they get a link and a code to pass on; the person invited opens it in their own
 * chat and sees every line of what was asked, one tap each to keep or drop, then [Agree]; the
 * inviter then sees who opened it and what they agreed to, and confirms it is them. Only then is
 * anything shared: a code can be passed on, so the person invited agrees to the lines and the
 * inviter agrees to the person. No model reads or writes any of it.
 */
import { randomInt } from "node:crypto";
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import { circleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import { scopeLineText, scopeShortText } from "@core/circles/lines";
import {
  circleLimits,
  grantsOf,
  keptGrants,
  messagesScope,
} from "@core/circles/model";
import { safeName } from "@core/circles/names";
import type {
  CircleRelation,
  InviteAsk,
  ScopeGrant,
} from "@core/circles/model";
import type { CareLanguage, CircleCopy } from "@core/circles/copy";
import { circleStartPayload, shownCircleCode } from "@core/circles/words";
import { greetingName } from "@core/turn/greeting";
import { db } from "@db";
import {
  createInvite,
  inviteByCode,
  inviteByShort,
  joinCircle,
  linksOf,
  moveInvite,
  openInvitesOf,
  scopesOfLink,
} from "@db/services/circles";
import type { CircleInviteRow } from "@db/services/circles";
import { missedTooOften, noteMissedCode } from "@db/services/channel-links";
import { callNameOf } from "@db/services/portal";
import { auditLater, logFailure } from "../messaging/trace";
import {
  chatOf,
  circleWords,
  inTheirLanguage,
  languageOf,
  sayIn,
} from "./reach";
import type { Chat } from "./reach";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** Eight digits, from a strong source. */
function newCode() {
  return String(randomInt(0, 100_000_000)).padStart(8, "0");
}

/** The grants of an invite, from the asks it holds. */
function grantsOfInvite(invite: CircleInviteRow) {
  return grantsOf(invite.asks);
}

/** One grant's line, to the person invited (`joiner`) or to the inviter. */
function grantLine(input: {
  readonly copy: CircleCopy;
  readonly language: CareLanguage;
  readonly grant: ScopeGrant;
  readonly reader: "joiner" | "inviter";
  readonly other: string;
}) {
  return scopeLineText({
    copy: input.copy,
    language: input.language,
    scope: input.grant,
    readerIsSubject:
      input.reader === "inviter"
        ? input.grant.subjectIsInviter
        : !input.grant.subjectIsInviter,
    other: input.other,
  });
}

// Making one -------------------------------------------------------------------------------------

/**
 * How many people are in their circle in the care sense: a link that carries only `messages` (a
 * connection made by name) counts against `people.connections` instead, so being reachable by
 * friends never fills the circle a parent needs (PXL3).
 */
async function circleCount(userId: string) {
  const links = await linksOf(db, userId);
  const carries = await Promise.all(
    links.map(async (link) => {
      const scopes = await scopesOfLink(db, link.link.id);
      return (
        scopes.length === 0 ||
        scopes.some((scope) => scope.scope !== messagesScope)
      );
    })
  );
  return carries.filter(Boolean).length;
}

export type InviteOutcome =
  | { readonly made: true; readonly id: string; readonly shownCode: string }
  | {
      readonly made: false;
      readonly reason: "too_many_open" | "circle_full" | "not_here";
    };

/**
 * An invite, made from their own chat and sent there with its link and code. Nothing is shared by
 * it: the person invited has to agree to each line, and they have to confirm it is that person.
 */
export async function makeInvite(input: {
  readonly conversationId: string;
  readonly userId: string;
  readonly called: string;
  readonly relation: CircleRelation;
  readonly asks: readonly InviteAsk[];
  readonly subjectHash: string;
  readonly now: number;
}): Promise<InviteOutcome> {
  const here = await chatOf(input.conversationId);
  if (!here || here.userId !== input.userId) {
    return { made: false, reason: "not_here" };
  }
  if (
    (await openInvitesOf(db, input.userId, input.now)) >=
    circleLimits.openInvitesPerPerson
  ) {
    return { made: false, reason: "too_many_open" };
  }
  if (input.asks.some((ask) => ask.scope === messagesScope)) {
    return { made: false, reason: "not_here" };
  }
  if ((await circleCount(input.userId)) >= circleLimits.peoplePerPerson) {
    return { made: false, reason: "circle_full" };
  }
  const { copy, fill } = await circleWords();
  const kept = await callNameOf(
    db,
    here.conversation.channel,
    here.row.externalId
  ).catch(() => undefined);
  const inviterName = safeName(greetingName(kept)) ?? "";
  const code = newCode();
  const invite = await createInvite(db, {
    code,
    inviterUserId: input.userId,
    inviterConversationId: input.conversationId,
    market: here.market,
    called: input.called,
    inviterName: inviterName === "" ? "Someone you know" : inviterName,
    relation: input.relation,
    asks: input.asks,
    grants: grantsOf(input.asks).length,
    expiresAt: input.now + circleLimits.inviteMs,
    now: input.now,
  });
  const shown = shownCircleCode(code);
  const door = await openDoor(productionComposition, "telegram").catch(
    () => undefined
  );
  const { plane } = await productionComposition.source.effective();
  const telegramOn =
    ownEntry(plane.markets, here.market)?.channels.telegram?.enabled === true;
  const reach =
    door && telegramOn
      ? await door
          .reachLink?.({ market: "door", signal: AbortSignal.timeout(5000) })
          .catch(() => undefined)
      : undefined;
  const text =
    reach?.startsWith("https://") === true
      ? fill(copy.inviteMade, {
          called: input.called,
          link: `${reach}?start=${circleStartPayload(code)}`,
          code: shown,
        })
      : fill(copy.inviteMadeNoLink, { called: input.called, code: shown });
  await sayIn(here, `circle-invite:${invite.id}`, text, {
    buttons: [[{ kind: "copy", label: copy.inviteCopyButton, value: shown }]],
  });
  auditLater({
    type: "circle.invited",
    actor: { kind: "user" },
    subject: input.subjectHash,
    market: here.market,
    channel: here.conversation.channel,
    target: { kind: "circle_invite", id: invite.id },
    reasonCode: input.asks.map((ask) => ask.scope).join("."),
  });
  return { made: true, id: invite.id, shownCode: shown };
}

// The card the person invited sees ------------------------------------------------------------

/** The invite card, drawn from its row in the language it is set to. */
async function inviteCard(invite: CircleInviteRow) {
  const { copy, fill } = await circleWords();
  const language = invite.language;
  const read = inTheirLanguage(copy, language);
  const grants = grantsOfInvite(invite);
  const on = new Set(invite.kept);
  const lines = grants.map(
    (grant, index) =>
      `${on.has(index) ? "✅" : "⬜"} ${String(index + 1)}. ${grantLine({
        copy,
        language,
        grant,
        reader: "joiner",
        other: invite.inviterName,
      })}`
  );
  const text = [
    fill(read.inviteCard, { inviter: invite.inviterName }),
    "",
    ...lines,
  ].join("\n");
  const toggles = grants.map((grant, index) => [
    {
      kind: "callback" as const,
      label: `${on.has(index) ? "✅" : "⬜"} ${String(index + 1)}. ${scopeShortText(copy, language, grant.scope)}`,
      value: circleKey({ kind: "invite_toggle", id: invite.id, line: index }),
    },
  ]);
  return {
    text,
    buttons: [
      ...toggles,
      [
        {
          kind: "callback" as const,
          label: read.inviteAgreeButton,
          value: circleKey({ kind: "invite_yes", id: invite.id }),
        },
      ],
      [
        {
          kind: "callback" as const,
          label: read.inviteNoButton,
          value: circleKey({ kind: "invite_no", id: invite.id }),
        },
      ],
      [
        language === "hi"
          ? {
              kind: "callback" as const,
              label: copy.inviteEnglishButton,
              value: circleKey({
                kind: "invite_language",
                id: invite.id,
                language: "en",
              }),
            }
          : {
              kind: "callback" as const,
              label: copy.inviteHindiButton,
              value: circleKey({
                kind: "invite_language",
                id: invite.id,
                language: "hi",
              }),
            },
      ],
    ],
  };
}

/** The app's own name, as the inviter is shown it. */
function appNameOf(channel: string) {
  if (channel === "imessage") return "iMessage";
  if (channel === "whatsapp") return "WhatsApp";
  return channel === "telegram" ? "Telegram" : "chat";
}

/** Who opened the invite, as the inviter is shown them: a first name and the app, or less. */
function joinerShownOf(message: InboundMessage) {
  const name = safeName(greetingName(message.senderName));
  const app = appNameOf(message.conversation.channel);
  return name === undefined ? `Someone on ${app}` : `${name} on ${app}`;
}

/**
 * A code sent in a chat that is through the door. The card goes to that chat, and the invite is
 * theirs to answer from then on, nobody else's.
 */
export async function presentInviteCode(input: {
  readonly here: Chat;
  readonly message: InboundMessage;
  readonly code: string;
  readonly now: number;
}) {
  const { here, message, code, now } = input;
  const { copy, fill } = await circleWords();
  const key = `circle-code:${message.eventId}`;
  const channel = message.conversation.channel;
  if (
    await missedTooOften(db, { channel, subjectHash: here.subjectHash, now })
  ) {
    await sayIn(here, key, copy.codeTooMany);
    return;
  }
  const invite = await inviteByCode(db, code, now);
  if (!invite) {
    await noteMissedCode(db, { channel, subjectHash: here.subjectHash, now });
    await sayIn(here, key, copy.codeWrong);
    return;
  }
  await presentInvite({ here, message, invite, key, now, fill, copy });
}

/** An invite this chat opened before it was through the door, brought now it is. */
export async function presentHeldInvite(input: {
  readonly here: Chat;
  readonly message: InboundMessage;
  readonly invite: CircleInviteRow;
  readonly now: number;
}) {
  const { copy, fill } = await circleWords();
  await presentInvite({
    ...input,
    key: `circle-held:${input.invite.id}`,
    fill,
    copy,
  });
}

async function presentInvite(input: {
  readonly here: Chat;
  readonly message: InboundMessage;
  readonly invite: CircleInviteRow;
  readonly key: string;
  readonly now: number;
  readonly copy: CircleCopy;
  readonly fill: Awaited<ReturnType<typeof circleWords>>["fill"];
}) {
  const { here, message, invite, key, now, copy } = input;
  if (invite.inviterUserId === here.userId) {
    await sayIn(here, key, copy.codeOwn);
    return;
  }
  const openedByThem =
    invite.state === "presented" && invite.joinerUserId === here.userId;
  if (invite.state !== "waiting" && !openedByThem) {
    await sayIn(here, key, copy.codeSpent);
    return;
  }
  const language = openedByThem
    ? invite.language
    : await languageOf(here.userId, here.conversationId, message.languageCode);
  const moved = await moveInvite(db, {
    id: invite.id,
    from: openedByThem ? ["presented"] : ["waiting"],
    to: "presented",
    now,
    set: {
      joinerUserId: here.userId,
      joinerConversationId: here.conversationId,
      joinerShown: joinerShownOf(message),
      language: language === "hinglish" ? "en" : language,
    },
  });
  if (!moved) {
    await sayIn(here, key, copy.codeSpent);
    return;
  }
  const card = await inviteCard(moved);
  await sayIn(here, `circle-card:${moved.id}:${message.eventId}`, card.text, {
    buttons: card.buttons,
  });
}

// Taps on the card, and the inviter's confirm ------------------------------------------------

/** Who tapped, proven by the door, as the tap handlers need them. */
export interface Tapper {
  readonly userId: string;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
}

async function editCard(
  event: ChoiceEvent,
  market: string,
  invite: CircleInviteRow
) {
  const card = await inviteCard(invite);
  await productionComposition
    .stackFor(market)
    .channel.edit(
      event.message,
      card.text,
      {
        market,
        signal: AbortSignal.timeout(10_000),
      },
      { buttons: card.buttons }
    )
    .catch((cause: unknown) => {
      logFailure("circle card", cause);
    });
}

export async function tapInvite(input: {
  readonly tap: Extract<
    CircleTap,
    {
      readonly kind:
        | "invite_toggle"
        | "invite_yes"
        | "invite_no"
        | "invite_language";
    }
  >;
  readonly event: ChoiceEvent;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, event, tapper, now } = input;
  const invite = await inviteByShort(db, tap.id);
  if (!invite || invite.joinerUserId !== tapper.userId) return;
  const here = await chatOf(tapper.conversationId);
  if (!here) return;
  const { copy, fill } = await circleWords();
  const read = inTheirLanguage(copy, invite.language);
  const key = `circle-tap:${event.eventId}`;
  if (invite.state !== "presented") {
    await sayIn(here, key, copy.codeSpent);
    return;
  }
  if (tap.kind === "invite_toggle") {
    const grants = grantsOfInvite(invite);
    if (tap.line < 0 || tap.line >= grants.length) return;
    const kept = invite.kept.includes(tap.line)
      ? invite.kept.filter((line) => line !== tap.line)
      : [...invite.kept, tap.line].toSorted((a, b) => a - b);
    const moved = await moveInvite(db, {
      id: invite.id,
      from: ["presented"],
      to: "presented",
      joinerUserId: tapper.userId,
      now,
      set: { kept },
    });
    if (moved) await editCard(event, tapper.market, moved);
    return;
  }
  if (tap.kind === "invite_language") {
    const moved = await moveInvite(db, {
      id: invite.id,
      from: ["presented"],
      to: "presented",
      joinerUserId: tapper.userId,
      now,
      set: { language: tap.language },
    });
    if (moved) await editCard(event, tapper.market, moved);
    return;
  }
  if (tap.kind === "invite_no") {
    const moved = await moveInvite(db, {
      id: invite.id,
      from: ["presented"],
      to: "declined",
      joinerUserId: tapper.userId,
      now,
    });
    if (!moved) return;
    await sayIn(
      here,
      key,
      fill(read.inviteDeclinedJoiner, { inviter: invite.inviterName })
    );
    const inviter = await chatOf(invite.inviterConversationId);
    if (inviter) {
      await sayIn(
        inviter,
        `circle-declined:${invite.id}`,
        fill(copy.inviteDeclinedInviter, { called: invite.called })
      );
    }
    return;
  }
  // [Agree]: at least one line kept, then the inviter is asked whether this is them.
  if (invite.kept.length === 0) {
    await sayIn(here, key, read.inviteNothingKept);
    return;
  }
  const questionKey = `circle-confirm:${invite.id}`;
  const moved = await moveInvite(db, {
    id: invite.id,
    from: ["presented"],
    to: "confirming",
    joinerUserId: tapper.userId,
    now,
    set: {
      questionKey,
      expiresAt: new Date(
        Math.max(invite.expiresAt.getTime(), now + circleLimits.confirmMs)
      ),
    },
  });
  if (!moved) return;
  await sayIn(
    here,
    key,
    fill(read.inviteWaitingInviter, { inviter: invite.inviterName })
  );
  const inviter = await chatOf(invite.inviterConversationId);
  if (!inviter) return;
  const grants = keptGrants(grantsOfInvite(moved), moved.kept);
  const lines = grants
    .map(
      (grant) =>
        `• ${grantLine({ copy, language: "en", grant, reader: "inviter", other: moved.called })}`
    )
    .join("\n");
  await sayIn(
    inviter,
    questionKey,
    fill(copy.confirmQuestion, {
      who: moved.joinerShown ?? "Someone",
      called: moved.called,
      lines,
    }),
    {
      buttons: [
        [
          {
            kind: "callback",
            label: fill(copy.confirmYesButton, { called: moved.called }).slice(
              0,
              64
            ),
            value: circleKey({ kind: "confirm_yes", id: moved.id }),
          },
        ],
        [
          {
            kind: "callback",
            label: copy.confirmNoButton,
            value: circleKey({ kind: "confirm_no", id: moved.id }),
          },
        ],
      ],
    }
  );
}

/** The inviter's "that's them" or "that isn't them". Only theirs to tap. */
export async function tapConfirm(input: {
  readonly tap: Extract<
    CircleTap,
    { readonly kind: "confirm_yes" | "confirm_no" }
  >;
  readonly event: ChoiceEvent;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, tapper, now } = input;
  const invite = await inviteByShort(db, tap.id);
  if (!invite || invite.inviterUserId !== tapper.userId) return;
  const { copy, fill } = await circleWords();
  const here = await chatOf(tapper.conversationId);
  if (!here) return;
  const key = `circle-confirmed:${invite.id}:${tap.kind}`;
  const joiner =
    invite.joinerConversationId === null
      ? undefined
      : await chatOf(invite.joinerConversationId);
  const joinerRead = inTheirLanguage(copy, invite.language);
  if (invite.state !== "confirming" || invite.expiresAt.getTime() <= now) {
    await sayIn(here, key, copy.inviteRanOut);
    return;
  }
  if (tap.kind === "confirm_no") {
    const moved = await moveInvite(db, {
      id: invite.id,
      from: ["confirming"],
      to: "declined",
      now,
    });
    if (!moved) return;
    await sayIn(here, key, copy.notThemInviter);
    if (joiner) {
      await sayIn(
        joiner,
        `circle-not-them:${invite.id}`,
        fill(joinerRead.notThemJoiner, { inviter: invite.inviterName })
      );
    }
    return;
  }
  const joinerUserId = invite.joinerUserId;
  if (joinerUserId === null || !joiner) return;
  // The cap was held for the inviter when the invite was made, and never for the joiner: both are
  // held again here, unless the pair is already linked (cold audit 206).
  const linked = (await linksOf(db, invite.inviterUserId)).some(
    (each) => each.otherUserId === joinerUserId
  );
  if (
    !linked &&
    ((await circleCount(invite.inviterUserId)) >=
      circleLimits.peoplePerPerson ||
      (await circleCount(joinerUserId)) >= circleLimits.peoplePerPerson)
  ) {
    const declined = await moveInvite(db, {
      id: invite.id,
      from: ["confirming"],
      to: "declined",
      now,
    });
    if (!declined) return;
    const limit = String(circleLimits.peoplePerPerson);
    await sayIn(
      here,
      key,
      fill(copy.circleFullInviter, { called: invite.called, limit })
    );
    await sayIn(
      joiner,
      `circle-full:${invite.id}`,
      fill(joinerRead.circleFullJoiner, { inviter: invite.inviterName, limit })
    );
    return;
  }
  const moved = await moveInvite(db, {
    id: invite.id,
    from: ["confirming"],
    to: "joined",
    now,
  });
  if (!moved) return;
  const grants = keptGrants(grantsOfInvite(moved), moved.kept);
  const link = await joinCircle(db, {
    inviterUserId: moved.inviterUserId,
    joinerUserId,
    inviterCallsJoiner: moved.called,
    joinerCallsInviter: moved.inviterName,
    relation: moved.relation,
    grants: grants.map((grant) => ({
      scope: grant.scope,
      subjectUserId: grant.subjectIsInviter
        ? moved.inviterUserId
        : joinerUserId,
      viewerUserId: grant.subjectIsInviter ? joinerUserId : moved.inviterUserId,
      capMinor: grant.capMinor,
      currency: grant.currency,
      windowMinutes: grant.windowMinutes,
    })),
    inviterYesAt: now,
    joinerYesAt: moved.updatedAt.getTime(),
    now,
  });
  await moveInvite(db, {
    id: moved.id,
    from: ["joined"],
    to: "joined",
    now,
    set: { linkId: link.id },
  }).catch(() => undefined);
  const inviterLines = grants
    .map(
      (grant) =>
        `• ${grantLine({ copy, language: "en", grant, reader: "inviter", other: moved.called })}`
    )
    .join("\n");
  const joinerLines = grants
    .map(
      (grant) =>
        `• ${grantLine({ copy, language: moved.language, grant, reader: "joiner", other: moved.inviterName })}`
    )
    .join("\n");
  await sayIn(
    here,
    key,
    fill(copy.joinedInviter, { called: moved.called, lines: inviterLines })
  );
  await sayIn(
    joiner,
    `circle-joined:${moved.id}`,
    fill(joinerRead.joinedJoiner, {
      inviter: moved.inviterName,
      lines: joinerLines,
    })
  );
  for (const grant of grants) {
    auditLater({
      type: "circle.scope_granted",
      actor: { kind: "user" },
      subject: tapper.subjectHash,
      market: tapper.market,
      target: { kind: "circle_link", id: link.id },
      reasonCode: grant.scope,
    });
  }
  // A care circle offers the person cared for simple mode, once, in their own chat (CR6).
  const caredFor = grants.some(
    (grant) =>
      !grant.subjectIsInviter &&
      (grant.scope === "care_reminders" || grant.scope === "escalate")
  );
  if (caredFor) {
    await sayIn(joiner, `circle-simple-offer:${moved.id}`, copy.parentOffer, {
      buttons: [
        [
          {
            kind: "callback",
            label: copy.parentOfferHindi,
            value: circleKey({ kind: "parent_mode", language: "hi" }),
          },
        ],
        [
          {
            kind: "callback",
            label: copy.parentOfferHinglish,
            value: circleKey({ kind: "parent_mode", language: "hinglish" }),
          },
        ],
        [
          {
            kind: "callback",
            label: copy.parentOfferEnglish,
            value: circleKey({ kind: "parent_mode", language: "en" }),
          },
        ],
        [
          {
            kind: "callback",
            label: copy.parentOfferNo,
            value: circleKey({ kind: "parent_mode", language: "off" }),
          },
        ],
      ],
    });
  }
}
