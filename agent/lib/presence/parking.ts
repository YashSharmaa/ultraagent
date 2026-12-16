/**
 * "I parked here" and "where did I park?", and the day of history they can turn on (LC-04;
 * decisions LOC2 to LOC4), at the door in fixed words with no model. The pin is the location they
 * sent with the words or just before them, or the one they send next when asked, or where their
 * live share says they are; it is kept for 24 hours. The answer is the pin, when it was dropped,
 * how far it is in a straight line from where they are now if they are sharing, and a walking link
 * their own channel makes. Nothing here runs in a group.
 */
import { productionComposition } from "@compose/production";
import {
  aboutDistance,
  isFresh,
  pointText,
  presenceLimits,
  straightLineM,
} from "@core/presence/latest";
import { parkingWordsIn } from "@core/presence/parking";
import type { ParkingWords, PresenceCopy } from "@core/presence/parking";
import { whenText } from "@core/errands/note";
import { sharedLocationsOfBody } from "@core/turn/inbound-body";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { recentTranscript } from "@db/services/messaging";
import { claimDoorEvent } from "@db/services/onboarding";
import {
  awaitParkingPin,
  forgetPresence,
  newestKept,
  saveParkedPin,
  setPresenceHistory,
  takeAwaitedPin,
} from "@db/services/presence";
import { sendOwed } from "../messaging/delivery";
import type { ChannelStep } from "../messaging/pairing";
import { logFailure } from "../messaging/trace";
import { latestPointOf, notePresence } from "./live";

function fill(text: string, values: Readonly<Record<string, string>>) {
  return text.replaceAll(/\{\{(\w+)\}\}/gu, (whole, key: string) =>
    Object.hasOwn(values, key) ? (values[key] ?? whole) : whole
  );
}

async function presenceCopy(): Promise<PresenceCopy> {
  const { plane } = await productionComposition.source.effective();
  return plane.copy.presence;
}

function zoneOf(step: ChannelStep, now: number) {
  return personZone(step.identity, now).zone;
}

async function say(
  step: ChannelStep,
  key: string,
  text: string,
  extra: {
    readonly options?:
      | readonly {
          readonly id: string;
          readonly label: string;
          readonly requests?: "location";
        }[]
      | undefined;
  } = {}
) {
  await sendOwed({
    conversationId: step.conversationId,
    conversation: step.message.conversation,
    market: step.market,
    subjectHash: step.subject,
    key,
    body: text,
    bubbles: [text],
    options: extra.options,
  });
}

/** The location they sent in the last few minutes, here, as it was stored. */
async function recentPin(conversationId: string, now: number) {
  const rows = await recentTranscript(db, conversationId, 6);
  for (const row of rows) {
    // Their own pin only: another person's line is never where they parked (A2).
    if (row.direction !== "in" || row.fromPerson) continue;
    if (now - row.createdAt.getTime() > presenceLimits.pinLooksBackMs) break;
    const [place] = sharedLocationsOfBody(row.body);
    if (place) return { ...place, at: row.createdAt.getTime() };
  }
  return undefined;
}

/**
 * The door's step for a location or these words, after the person is let in and before anything
 * is stored. A location they were asked for is the pin; a live share's first point goes to the
 * store and on to its turn as before; and the words are answered here.
 */
export async function passPresenceWords(
  step: ChannelStep
): Promise<(() => Promise<void>) | undefined> {
  const { message } = step;
  if (message.forwarded === true) return undefined;
  const now = Date.now();
  const shared = message.shared;
  if (shared?.kind === "location") {
    if (shared.livePeriodSeconds !== undefined) {
      const sentAt = Date.parse(message.occurredAt);
      await notePresence({
        userId: step.identity.userId,
        conversationId: step.conversationId,
        providerMessageId: message.message.messageId,
        latitude: shared.latitude,
        longitude: shared.longitude,
        sharedAt: Number.isNaN(sentAt) ? now : sentAt,
        livePeriodSeconds: shared.livePeriodSeconds,
        now,
      });
    }
    if (!(await takeAwaitedPin(db, { userId: step.identity.userId, now }))) {
      return undefined;
    }
    return claimedThen(step, async () => {
      await saveParkedPin(db, {
        userId: step.identity.userId,
        latitude: shared.latitude,
        longitude: shared.longitude,
        at: now,
      });
      const copy = await presenceCopy();
      await say(step, `parked:${message.eventId}`, copy.parkedSaved);
    });
  }
  if (message.attachments.length > 0) return undefined;
  const words = parkingWordsIn(message.text);
  if (!words) return undefined;
  return claimedThen(step, () => answerWords(step, words, now));
}

async function claimedThen(step: ChannelStep, work: () => Promise<void>) {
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
      logFailure("presence words", cause);
    }
  };
}

async function answerWords(
  step: ChannelStep,
  words: ParkingWords,
  now: number
) {
  const copy = await presenceCopy();
  const userId = step.identity.userId;
  const key = `parking:${step.message.eventId}`;
  switch (words) {
    case "history_on":
      await setPresenceHistory(db, { userId, on: true, now });
      await say(step, key, copy.historyOn);
      return;
    case "history_off":
      await setPresenceHistory(db, { userId, on: false, now });
      await say(step, key, copy.historyOff);
      return;
    case "forget":
      await forgetPresence(db, userId);
      await setPresenceHistory(db, { userId, on: false, now });
      await say(step, key, copy.forgotten);
      return;
    case "parked": {
      const pin =
        (await recentPin(step.conversationId, now)) ??
        (await latestPointOf(userId, now).then((point) =>
          point && isFresh(point, now) ? point : undefined
        ));
      if (pin) {
        await saveParkedPin(db, {
          userId,
          latitude: pin.latitude,
          longitude: pin.longitude,
          at: now,
        });
        await say(step, key, copy.parkedSaved);
        return;
      }
      await awaitParkingPin(db, { userId, now });
      const capabilities = await productionComposition
        .stackFor(step.market)
        .channel.capabilities(step.message.conversation, {
          market: step.market,
          signal: AbortSignal.timeout(5000),
          correlationHash: step.subject,
        })
        .catch(() => undefined);
      const { plane } = await productionComposition.source.effective();
      const button = capabilities?.location.request === "native";
      await say(
        step,
        key,
        button ? copy.parkedAskPin : copy.parkedAskPinInWords,
        {
          options: button
            ? [
                {
                  id: "location",
                  label: plane.copy.touches.locationButton,
                  requests: "location",
                },
              ]
            : undefined,
        }
      );
      return;
    }
    default:
      await answerWhere(step, copy, key, now);
  }
}

async function answerWhere(
  step: ChannelStep,
  copy: PresenceCopy,
  key: string,
  now: number
) {
  const userId = step.identity.userId;
  const zone = zoneOf(step, now);
  const parked = await newestKept(db, { userId, kind: "parked", now });
  const fallback = parked
    ? undefined
    : await newestKept(db, { userId, kind: "move", now });
  const pin = parked ?? fallback;
  if (!pin) {
    await say(step, key, copy.parkedNone);
    return;
  }
  const time = whenText(pin.at.getTime(), now, zone);
  const here = await latestPointOf(userId, now);
  const about =
    parked && here && isFresh(here, now)
      ? fill(copy.parkedAbout, {
          distance: aboutDistance(straightLineM(here, pin)),
        })
      : "";
  const first = parked
    ? fill(copy.parkedHere, { time, about })
    : fill(copy.parkedFromHistory, { time });
  const link = await productionComposition
    .stackFor(step.market)
    .channel.placeLink?.(step.message.conversation, pin, {
      market: step.market,
      signal: AbortSignal.timeout(5000),
      correlationHash: step.subject,
    })
    .catch(() => undefined);
  const second = link
    ? fill(copy.parkedWalk, { link })
    : fill(copy.parkedPoint, { point: pointText(pin) });
  await say(step, key, `${first}\n${second}`);
}
