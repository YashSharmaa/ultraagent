/**
 * "About" lines to family (wave 9, 9A, from 8E; bet E1, decision CR9). From the newest point of the
 * person's own live share in 8F's presence store, never a trail: how far they are from a place of
 * theirs in a straight line, and about how long that is, said as "about" because no routing vendor
 * exists. A line goes only where they let that person have them (`eta`), now when they ask, or once
 * when they come within the minutes they named. The point itself never leaves: only the line.
 */
import { aboutDistance, isFresh } from "@core/presence/latest";
import {
  etaLimits,
  etaOf,
  etaWatchFires,
  minutesSaid,
} from "@core/circles/eta";
import type { EtaMode } from "@core/circles/eta";
import { circleLimits } from "@core/circles/model";
import type { CareLanguage } from "@core/circles/copy";
import { db } from "@db";
import { automationsOfConversation } from "@db/services/automations";
import {
  createEtaWatch,
  fireEtaWatch,
  linkById,
  liveScope,
  openEtaWatchesOf,
} from "@db/services/circles";
import type { EtaWatchRow } from "@db/services/circles";
import { listMonitors } from "@db/services/monitors";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { latestPointOf } from "../presence/live";
import { auditLater, logFailure } from "../messaging/trace";
import type { CirclePerson } from "./scopes";
import { circleWords, inTheirLanguage, languageOf, reachMember } from "./reach";

export interface EtaPlace {
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
}

/** A place of theirs by its name, as their place reminders and automations already hold it. */
export async function placeNamed(input: {
  readonly userId: string;
  readonly conversationId: string;
  readonly name: string;
}): Promise<EtaPlace | undefined> {
  const wanted = input.name.trim().toLowerCase();
  const [watches, automations] = await Promise.all([
    listMonitors(db, accessScopeForUser(`better-auth:${input.userId}`)).catch(
      () => []
    ),
    automationsOfConversation(db, {
      conversationId: input.conversationId,
    }).catch(() => []),
  ]);
  for (const watch of watches) {
    if (
      watch.target.kind === "place" &&
      watch.target.place.name.toLowerCase() === wanted
    ) {
      return watch.target.place;
    }
  }
  for (const automation of automations) {
    const spec = automation.spec;
    if (
      spec.kind === "standing" &&
      spec.trigger.kind === "place" &&
      spec.trigger.place.name.toLowerCase() === wanted
    ) {
      return spec.trigger.place;
    }
  }
  return undefined;
}

/** "4.2 km", "350 m": the straight line without its "about", which the line says once. */
function distanceShown(metres: number) {
  return aboutDistance(metres).replace(/^about /u, "");
}

/** The line the other person reads, in their language. */
async function etaLineFor(input: {
  readonly viewerUserId: string;
  /** What the viewer calls the person moving. */
  readonly subject: string;
  readonly place: string;
  readonly reading: ReturnType<typeof etaOf>;
}) {
  const { copy, fill } = await circleWords();
  const language: CareLanguage = await languageOf(input.viewerUserId);
  const read = inTheirLanguage(copy, language);
  return input.reading.arrived
    ? fill(read.etaArrived, { subject: input.subject, place: input.place })
    : fill(read.etaLine, {
        subject: input.subject,
        place: input.place,
        minutes: minutesSaid(input.reading.minutes, language),
        distance: distanceShown(input.reading.metres),
      });
}

export type EtaOutcome =
  | {
      readonly sent: true;
      readonly minutes: string;
      readonly arrived: boolean;
      readonly held: boolean;
    }
  | { readonly sent: false; readonly reason: "not_shared" | "no_share" };

/** An "about" line to someone in their circle, now, from where their live share says they are. */
export async function sendEtaNow(input: {
  readonly userId: string;
  readonly person: CirclePerson;
  readonly place: EtaPlace;
  readonly mode: EtaMode;
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}): Promise<EtaOutcome> {
  const { userId, person, now } = input;
  if (
    !(await liveScope(db, {
      scope: "eta",
      subjectUserId: userId,
      viewerUserId: person.otherUserId,
    }))
  ) {
    return { sent: false, reason: "not_shared" };
  }
  const point = await latestPointOf(userId, now);
  if (!point || !isFresh(point, now))
    return { sent: false, reason: "no_share" };
  const reading = etaOf(point, input.place, input.mode);
  const text = await etaLineFor({
    viewerUserId: person.otherUserId,
    subject: person.calledBy,
    place: input.place.name,
    reading,
  });
  const reached = await reachMember({
    userId: person.otherUserId,
    key: `circle-eta:${person.link.id}:${String(Math.floor(now / 60_000))}`,
    text,
    about: userId,
    urgent: true,
    now,
  });
  auditLater({
    type: "circle.line_sent",
    actor: { kind: "user" },
    subject: input.subjectHash,
    market: input.market,
    target: { kind: "circle_link", id: person.link.id },
    reasonCode: "eta",
  });
  return {
    sent: true,
    minutes: minutesSaid(reading.minutes, "en"),
    arrived: reading.arrived,
    held: reached !== "sent",
  };
}

/**
 * "Tell Mum when I'm 10 minutes away": a watch on their live share that says its line once, the
 * first time they are about that close. It ends with the share, and within a few hours anyway.
 */
export async function watchEta(input: {
  readonly userId: string;
  readonly person: CirclePerson;
  readonly place: EtaPlace;
  readonly withinMinutes: number;
  readonly mode: EtaMode;
  readonly now: number;
}): Promise<
  | {
      readonly set: true;
      readonly firedAlready: boolean;
      readonly sharing: boolean;
    }
  | { readonly set: false; readonly reason: "not_shared" }
> {
  const { userId, person, now } = input;
  if (
    !(await liveScope(db, {
      scope: "eta",
      subjectUserId: userId,
      viewerUserId: person.otherUserId,
    }))
  ) {
    return { set: false, reason: "not_shared" };
  }
  const point = await latestPointOf(userId, now);
  const expiresAt = Math.min(
    now + circleLimits.etaWatchMs,
    point === undefined ? Number.MAX_SAFE_INTEGER : point.until
  );
  await createEtaWatch(db, {
    userId,
    viewerUserId: person.otherUserId,
    linkId: person.link.id,
    placeName: input.place.name,
    latitude: input.place.latitude,
    longitude: input.place.longitude,
    withinMinutes: Math.min(
      Math.max(input.withinMinutes, etaLimits.shortestMinutes),
      etaLimits.longestMinutes
    ),
    mode: input.mode,
    expiresAt: new Date(expiresAt),
    now,
  });
  const fired = await checkEtaWatches(userId, now);
  return { set: true, firedAlready: fired > 0, sharing: point !== undefined };
}

async function fire(
  watch: EtaWatchRow,
  reading: ReturnType<typeof etaOf>,
  now: number
) {
  if (!(await fireEtaWatch(db, watch.id, now))) return false;
  if (
    !(await liveScope(db, {
      scope: "eta",
      subjectUserId: watch.userId,
      viewerUserId: watch.viewerUserId,
    }))
  ) {
    return false;
  }
  const link = await linkById(db, watch.linkId);
  if (!link) return false;
  const viewerIsA = link.aUserId === watch.viewerUserId;
  const subject = viewerIsA ? link.aCallsB : link.bCallsA;
  const viewer = viewerIsA ? link.bCallsA : link.aCallsB;
  const text = await etaLineFor({
    viewerUserId: watch.viewerUserId,
    subject,
    place: watch.placeName,
    reading,
  });
  await reachMember({
    userId: watch.viewerUserId,
    key: `circle-eta-watch:${watch.id}`,
    text,
    about: watch.userId,
    urgent: true,
    now,
  });
  const { copy, fill } = await circleWords();
  await reachMember({
    userId: watch.userId,
    key: `circle-eta-fired:${watch.id}`,
    urgent: true,
    text: fill(copy.etaWatchFired, {
      other: viewer,
      minutes: minutesSaid(reading.minutes, "en"),
      place: watch.placeName,
    }),
    now,
  });
  auditLater({
    type: "circle.line_sent",
    actor: { kind: "system" },
    target: { kind: "circle_link", id: watch.linkId },
    reasonCode: "eta_watch",
  });
  return true;
}

/**
 * Their open ETA watches against the newest point of their share, on each move of it and from the
 * sweep. A watch says its line once. Never throws: a move is never worth a failed turn.
 */
export async function checkEtaWatches(userId: string, now = Date.now()) {
  try {
    const watches = await openEtaWatchesOf(db, userId, now);
    if (watches.length === 0) return 0;
    const point = await latestPointOf(userId, now);
    if (!point) return 0;
    const fresh = isFresh(point, now);
    let fired = 0;
    for (const watch of watches) {
      const reading = etaOf(point, watch, watch.mode);
      if (
        etaWatchFires({
          reading,
          withinMinutes: watch.withinMinutes,
          fresh,
          firedAt: watch.firedAt?.getTime(),
        })
      ) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One or two watches at most.
        if (await fire(watch, reading, now)) fired += 1;
      }
    }
    return fired;
  } catch (cause) {
    logFailure("eta watch", cause);
    return 0;
  }
}
