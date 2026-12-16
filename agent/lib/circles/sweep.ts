/**
 * What circles leave for the minute's sweep (wave 9, 9A; decisions CR5, CR9, CR10 and CR12): care
 * reminders whose time came or whose snooze ran out; asks nobody answered, closed once and said to
 * whoever asked; ETA watches looked at between moves of a share; and what has run out deleted.
 * People messaging (PX) adds its own share: request and group cards owed, requests lapsed, names
 * freed (`sweepPeople`); a person's held line checked again before it goes (`relayStillAllowed`,
 * R10); and relay rows whose line is gone (`purgeRelays`).
 */
import { db } from "@db";
import {
  etaWatchersOpen,
  expireAsks,
  purgeCircles,
} from "@db/services/circles";
import { purgeRelays } from "@db/services/relays";
import { purgeTeamInvites } from "@db/services/teams";
import { logFailure } from "../messaging/trace";
import { tellExpiredAsks } from "./approvals";
import { sweepCare } from "./care";
import { checkEtaWatches } from "./eta";
import { peopleNoticeStillOwed, sweepPeople } from "./people";
import { retryHeldLines } from "./reach";
import { relayStillAllowed } from "./relay";

export async function sweepCircles(now = Date.now()) {
  const care = await sweepCare(now).catch((cause: unknown) => {
    logFailure("sweep care", cause);
    return { due: 0, sent: 0 };
  });
  const expired = await expireAsks(db, now).catch((cause: unknown) => {
    logFailure("sweep circle asks", cause);
    return [];
  });
  await tellExpiredAsks(expired, now).catch((cause: unknown) => {
    logFailure("sweep circle asks told", cause);
  });
  const watchers = await etaWatchersOpen(db, now).catch(() => []);
  let etaFired = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A handful of live shares at a time. */
  for (const userId of watchers) {
    etaFired += await checkEtaWatches(userId, now);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const heldSent = await retryHeldLines(
    now,
    relayStillAllowed,
    peopleNoticeStillOwed
  ).catch((cause: unknown) => {
    logFailure("sweep circle lines", cause);
    return 0;
  });
  // Cards owed by requests and groups, lapsed requests told, names freed (links' share).
  await sweepPeople(now).catch((cause: unknown) => {
    logFailure("people request", cause);
  });
  await purgeRelays(db, now).catch((cause: unknown) => {
    logFailure("people relay", cause);
  });
  await purgeCircles(db, now).catch((cause: unknown) => {
    logFailure("sweep circles purge", cause);
  });
  // A team invite past its 72 hours goes, spent or not (field round 2, B9; TMK6).
  await purgeTeamInvites(db, now).catch((cause: unknown) => {
    logFailure("sweep team invites", cause);
  });
  return {
    careSent: care.sent,
    asksExpired: expired.length,
    etaFired,
    heldSent,
  };
}
