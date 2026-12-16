/**
 * What one person across channels and the presence store leave for the sweep each minute (8F;
 * decisions ID2, ID5, ID7 and LOC1 to LOC5): urgent messages whose ten minutes are up climb or
 * settle, pairings and wrong-code counts past their time go, accounts a link emptied go once
 * nothing runs in them, and every point whose share ended and every pin past its day goes.
 */
import { db } from "@db";
import {
  deleteFoldedAccount,
  foldedAccountsDue,
  purgeSettledClimbs,
  purgeSettledPairings,
} from "@db/services/channel-links";
import { purgePresence } from "@db/services/presence";
import { climbDue } from "./ladder";
import { logFailure } from "./trace";

export async function sweepChannels(now: number) {
  const climbed = await climbDue(now).catch((cause: unknown) => {
    logFailure("sweep climbs", cause);
    return 0;
  });
  const purged = await Promise.all([
    purgeSettledPairings(db, now),
    purgeSettledClimbs(db, now),
    purgePresence(db, now),
  ]).then(
    () => true,
    (cause: unknown) => {
      logFailure("sweep channels", cause);
      return false;
    }
  );
  const folded = await foldedAccountsDue(db, now).catch((cause: unknown) => {
    logFailure("sweep folded", cause);
    return [];
  });
  let accountsFolded = 0;
  /* oxlint-disable eslint/no-await-in-loop -- Each its own transaction, a few a minute at most. */
  for (const row of folded) {
    if (row.userId === null) continue;
    try {
      await deleteFoldedAccount(db, {
        pairingId: row.pairingId,
        userId: row.userId,
      });
      accountsFolded += 1;
    } catch (cause) {
      logFailure("sweep folded", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { climbed, purged, accountsFolded };
}
