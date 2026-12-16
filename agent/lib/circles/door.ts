/**
 * Circles at the door, with no model (wave 9, 9A; decisions CR2, CR3 and CR6): an invite's code or
 * start link, an invite a new chat opened before it was through the door, "my circle", simple mode
 * on and off in so many words, and every circle button. None of it runs in a group, and none of it
 * is a turn, apart from a spender's [Go ahead], which goes on as their words to the turn that spends.
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import { featureOnIn } from "@core/control-plane/decide";
import { isCircleKey, readCircleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import {
  asksForCircle,
  asksForConnections,
  atNameIn,
  circleCodeIn,
  connectCodeIn,
  simpleModeIn,
} from "@core/circles/words";
import { db } from "@db";
import { holdInvite, inviteHeldBy } from "@db/services/circles";
import { claimDoorEvent } from "@db/services/onboarding";
import { provenOwnerOf } from "../messaging/board";
import { logFailure } from "../messaging/trace";
import { goAheadWords, tapSpend } from "./approvals";
import { tapCare } from "./care";
import {
  presentHeldInvite,
  presentInviteCode,
  tapConfirm,
  tapInvite,
} from "./invites";
import { setSimpleMode } from "./parent";
import {
  connectLinkReplyKey,
  openConnectLink,
  peopleOn,
  peopleView,
  setAtName,
  tapBlockChoice,
  tapList,
  tapRequest,
} from "./people";
import {
  chatOf,
  circleWords,
  inTheirLanguage,
  languageOf,
  sayIn,
} from "./reach";
import { circleView, tapScope } from "./scopes";
import { tapTime } from "./time";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** What the door knows about a message once it is let in, as the channel words step has it. */
export interface CircleStep {
  readonly door: ChannelDoor;
  readonly message: InboundMessage;
  readonly identity: { readonly userId: string };
  readonly market: string;
  readonly subject: string;
  readonly conversationId: string;
}

/** Claimed for this event first, so a provider's retry never runs it twice. */
async function claimed(
  step: CircleStep,
  work: () => Promise<void>
): Promise<() => Promise<void>> {
  if (
    !(await claimDoorEvent(
      db,
      step.message.conversation.channel,
      step.message.eventId
    ))
  ) {
    return () => Promise.resolve();
  }
  return async () => {
    try {
      await work();
    } catch (cause) {
      logFailure("circle words", cause);
    }
  };
}

/**
 * An invite's code, opened before the chat was through the door (a parent new here): only the
 * chat's keyed hash goes on the invite, and its card comes with their first message after.
 */
export async function holdCircleCodeFrom(
  text: string | undefined,
  subject: string
) {
  const code = circleCodeIn(text);
  if (code === undefined) return;
  await holdInvite(db, { code, subjectHash: subject, now: Date.now() }).catch(
    (cause: unknown) => {
      logFailure("circle hold", cause);
    }
  );
}

/**
 * The door's step for circle words, after the person is let in and before anything is stored: a
 * code, an invite held for this chat, "my circle", and simple mode on or off. Anything else is not
 * ours, and goes on as a message.
 */
export async function passCircleWords(
  step: CircleStep
): Promise<(() => Promise<void>) | undefined> {
  const { message } = step;
  if (message.forwarded === true || message.attachments.length > 0) {
    return undefined;
  }
  const now = Date.now();
  const code = circleCodeIn(message.text);
  const held =
    code === undefined
      ? await inviteHeldBy(db, step.subject, now).catch(() => undefined)
      : undefined;
  const text = message.text.trim();
  const listing = text.length <= 40 && asksForCircle(text);
  const simple = text.length <= 40 ? simpleModeIn(text) : undefined;
  if (code === undefined && !held && !listing && simple === undefined) {
    return undefined;
  }
  return claimed(step, async () => {
    const here = await chatOf(step.conversationId);
    if (!here) return;
    if (code !== undefined || held) {
      // An invite's yes does nothing where circles are off, so none is shown there (B2V10).
      const { plane } = await productionComposition.source.effective();
      if (!featureOnIn(plane, step.market, "circles")) {
        const { copy } = await circleWords();
        const read = inTheirLanguage(
          copy,
          await languageOf(step.identity.userId, step.conversationId)
        );
        await sayIn(here, `circles-off:${message.eventId}`, read.circlesOff);
        return;
      }
    }
    if (code !== undefined) {
      await presentInviteCode({ here, message, code, now });
      return;
    }
    if (held) {
      await presentHeldInvite({ here, message, invite: held, now });
      return;
    }
    if (listing) {
      const view = await circleView(step.identity.userId, step.conversationId);
      await sayIn(here, `circle-list:${message.eventId}`, view.text);
      return;
    }
    if (simple !== undefined) {
      const { copy } = await circleWords();
      const language = simple.on ? simple.language : "en";
      await setSimpleMode({
        userId: step.identity.userId,
        conversationId: step.conversationId,
        on: simple.on,
        language,
        subjectHash: step.subject,
        market: step.market,
        now,
      });
      const read = inTheirLanguage(copy, language);
      await sayIn(
        here,
        `circle-simple:${message.eventId}`,
        simple.on ? read.parentOn : read.parentOff
      );
    }
  });
}

/**
 * The door's step for people-messaging words (PX2, review A15), beside `passCircleWords`, never in a
 * group and with no model. It takes "my handle is yash" (and two other ways of saying it, as the
 * whole message only; never "my username is") and "who am I connected to". Where `peopleMessaging`
 * is off in their market, everything goes on as a message.
 */
export async function passPeopleWords(
  step: CircleStep
): Promise<(() => Promise<void>) | undefined> {
  const { message } = step;
  if (message.forwarded === true || message.attachments.length > 0) {
    return undefined;
  }
  const text = message.text.trim();
  // Off in their market, nothing here is read: every word goes on as a message, a link's code
  // among them, which is never spent, so no request is made of anyone (WD20).
  if (!peopleOn(step.market)) return undefined;
  // A link to connect (WD5), opened here, its code sent, or the link itself pasted whole (WD16),
  // which can run past the length below. The card it may bring asks the switch in both markets
  // itself, and is the one reply (WD19).
  const connectCode = connectCodeIn(text);
  if (connectCode !== undefined) {
    return claimed(step, async () => {
      const here = await chatOf(step.conversationId);
      if (!here) return;
      await openConnectLink({
        chat: here,
        code: connectCode,
        key: connectLinkReplyKey(message.eventId),
        now: Date.now(),
      });
    });
  }
  if (text.length > 60) return undefined;
  const name = atNameIn(text);
  const view = name === undefined && asksForConnections(text);
  if (name === undefined && !view) return undefined;
  return claimed(step, async () => {
    const here = await chatOf(step.conversationId);
    if (!here) return;
    if (name !== undefined) {
      const said = await setAtName({ chat: here, raw: name, now: Date.now() });
      await sayIn(here, `people-name:${message.eventId}`, said.text, {
        buttons: said.buttons,
      });
      return;
    }
    const shown = await peopleView(
      step.identity.userId,
      here.conversation.channel
    );
    await sayIn(here, `people-who:${message.eventId}`, shown.text);
  });
}

export type CircleTapOutcome =
  | { readonly outcome: "handled" }
  | { readonly outcome: "not_ours" }
  /** Their tap, as their own words for the turn that acts on it. */
  | { readonly outcome: "words"; readonly text: string };

/**
 * The taps that still run where `features.circles` is off in the tapper's market (cold audit 34;
 * `config/circles.ts`): a decline, a "that's not them", a reminder marked taken, and a person's own
 * simple mode, which changes only how we speak to them. Each only ends or turns something down.
 * Every other circle tap makes or carries something (a circle, a time in two calendars, a scope, a
 * spend's yes or its go-ahead, a reminder moved) and does nothing there. The people-messaging
 * taps are read by their own switch (`peopleOn`, in `./people`), not this one. A plane that cannot
 * be read throws before here, so nothing runs on a guess.
 */
const runsWithCirclesOff: ReadonlySet<CircleTap["kind"]> = new Set([
  "invite_no",
  "confirm_no",
  "care_done",
  "spend_no",
  "time_no",
  "scope_no",
  "parent_mode",
  "req_yes",
  "req_no",
  "req_block",
  "list_yes",
  "list_no",
  "list_block",
  "list_leave",
  "block_yes",
  "block_mute",
  "name_take",
]);

/** One fixed line for a tap that did nothing because circles are off, once per tap. */
async function sayCirclesOff(
  event: ChoiceEvent,
  tapper: { readonly userId: string; readonly conversationId: string }
) {
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return;
  }
  try {
    const here = await chatOf(tapper.conversationId);
    if (!here) return;
    const { copy } = await circleWords();
    const read = inTheirLanguage(
      copy,
      await languageOf(tapper.userId, tapper.conversationId)
    );
    await sayIn(here, `circles-off:${event.eventId}`, read.circlesOff);
  } catch (cause) {
    logFailure("circle tap", cause);
  }
}

/** A circle's button, read by its key with no model, from whoever it is theirs to tap. */
export async function passCircleTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<CircleTapOutcome> {
  const { door, event } = input;
  if (!isCircleKey(event.optionId)) return { outcome: "not_ours" };
  const tap = readCircleKey(event.optionId);
  if (!tap) return { outcome: "handled" };
  const proven = await provenOwnerOf(door, event);
  if (!proven) return { outcome: "handled" };
  const tapper = proven;
  const now = Date.now();
  if (!runsWithCirclesOff.has(tap.kind)) {
    const { plane } = await productionComposition.source.effective();
    if (!featureOnIn(plane, tapper.market, "circles")) {
      await sayCirclesOff(event, tapper);
      return { outcome: "handled" };
    }
  }
  if (tap.kind === "spend_go") {
    const words = await goAheadWords({ tap, tapper, now }).catch(
      (cause: unknown) => {
        logFailure("circle go ahead", cause);
        return undefined;
      }
    );
    return words === undefined
      ? { outcome: "handled" }
      : { outcome: "words", text: words };
  }
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return { outcome: "handled" };
  }
  try {
    switch (tap.kind) {
      case "invite_toggle":
      case "invite_yes":
      case "invite_no":
      case "invite_language":
        await tapInvite({ tap, event, tapper, now });
        break;
      case "confirm_yes":
      case "confirm_no":
        await tapConfirm({ tap, event, tapper, now });
        break;
      case "care_done":
      case "care_snooze":
        await tapCare({ tap, event, tapper, now });
        break;
      case "spend_yes":
      case "spend_no":
        await tapSpend({ tap, event, tapper, now });
        break;
      case "time_yes":
      case "time_other":
      case "time_no":
        await tapTime({ tap, event, tapper, now });
        break;
      case "scope_yes":
      case "scope_no":
        await tapScope({ tap, event, tapper, now });
        break;
      case "req_yes":
      case "req_no":
      case "req_block":
        await tapRequest({ tap, tapper, now });
        break;
      case "list_yes":
      case "list_no":
      case "list_block":
      case "list_leave":
        await tapList({ tap, tapper, now });
        break;
      case "block_yes":
      case "block_mute":
        await tapBlockChoice({ tap, tapper, now });
        break;
      case "name_take": {
        const here = await chatOf(tapper.conversationId);
        if (!here || here.userId !== tapper.userId) break;
        const said = await setAtName({ chat: here, raw: tap.name, now });
        await sayIn(here, `people-name-tap:${event.eventId}`, said.text, {
          buttons: said.buttons,
        });
        break;
      }
      case "parent_mode": {
        const here = await chatOf(tapper.conversationId);
        if (!here) break;
        const { copy } = await circleWords();
        const language = tap.language === "off" ? undefined : tap.language;
        await setSimpleMode({
          userId: tapper.userId,
          conversationId: tapper.conversationId,
          on: language !== undefined,
          language: language ?? "en",
          subjectHash: tapper.subjectHash,
          market: tapper.market,
          now,
        });
        const on = language !== undefined;
        const read = inTheirLanguage(copy, language ?? "en");
        await sayIn(
          here,
          `circle-simple-tap:${event.eventId}`,
          on ? read.parentOn : read.parentOff
        );
        break;
      }
      default:
        break;
    }
  } catch (cause) {
    logFailure("circle tap", cause);
  }
  return { outcome: "handled" };
}
