/**
 * `pnpm ctl waitlist notify --market <id> [--send --expect <n>]` (C3A2, the founders' answer F13,
 * ruling R3): tell everyone holding a place in a market that has opened to the
 * public, once, on the chat they held it from, and then let each row go. Nothing proves a number
 * on the list is its owner's (decision O9), so four locks stand in code, and none opens alone:
 *
 * 1. Counsel's sign-off for that market is on record and in force: the obligation
 *    `waitlist-notice/number-ownership-<market>` (`config/regimes/waitlist-notice.json`), recorded
 *    by `pnpm ctl signoff`. A market with no such obligation is refused.
 * 2. A dry run by default, which says how many would be told and sends and deletes nothing.
 *    `--send` also needs `--expect <n>`, equal to the count it would send now.
 * 3. Only a market open to the public (`waitlistAnswer` is `open`, effective status `live`).
 * 4. One way in: this module, called only by `pnpm ctl` (`tests/waitlist/notify-entry.test.ts`).
 *
 * Per row, the send goes on the record first, as every send we start does: take the row, write
 * its ledger row, send once under one key, delete the row. A rerun that finds a row taken deletes
 * it and sends nothing, so a crash after the send never sends twice, and a crash before it leaves
 * the person untold, the safe side of at most once. A row with no chat (a page join, or a chat
 * hold from before migration 0073) is counted as "no way to reach yet", and kept: nothing texts a
 * number.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { regimeTable } from "@config/regimes";
import type { AuditEventInput } from "@core/audit/events";
import { waitlistAnswer } from "@core/compliance/blocks";
import { marketStanding, signoffsInForce } from "@core/compliance/ladder";
import type { Signoff } from "@core/compliance/ladder";
import { obligationKey } from "@core/compliance/regime";
import type { ControlPlane } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";
import type { AuditDatabase } from "@db/services/audit/ledger";
import {
  claimWaitlistNotice,
  deleteClaimedWaitlistRow,
  openWaitlistAddress,
  releaseWaitlistClaim,
  waitlistForNotice,
} from "@db/services/waitlist";
import { RefusedError, UsageError } from "./errors";

/** The obligation a market's notice waits on, in our own lock's regime. */
const lockRegime = "waitlist-notice";
const obligationOf = (market: string) => `number-ownership-${market}`;

/** One chat to tell, as the channel port reaches it. */
export interface NoticeChat {
  readonly channel: "telegram" | "imessage";
  readonly conversationId: string;
  readonly deliveryHint?: string | undefined;
}

export interface WaitlistNoticeContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly database: AuditDatabase<TQuery, TSchema> | undefined;
  /** The plane and the sign-offs on record, as the running bot reads them. */
  readonly effective: () => Promise<{
    readonly plane: ControlPlane;
    readonly signoffs: readonly Signoff[];
  }>;
  /** An operator's row on the ledger, or a throw: with no row, nothing is sent. */
  readonly ledger: (event: Omit<AuditEventInput, "actor">) => Promise<void>;
  /**
   * One line to one chat, under one key: it landed or will; it was held back before anything went
   * (the market's own kill switch, or no door for the channel: C3V11); or it did not land, and may
   * have gone, so it is never tried again.
   */
  readonly tell: (
    chat: NoticeChat,
    text: string,
    key: string
  ) => Promise<"landed" | "held" | "not_landed">;
  readonly secretEncryptionKey: () => Promise<string>;
  readonly now: () => number;
  print(line: string): void;
}

export interface WaitlistNoticeOptions {
  readonly market: string | undefined;
  readonly send: boolean | undefined;
  readonly expect: string | undefined;
}

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** What a run found on a market's list, before it does anything. */
function tally(rows: Awaited<ReturnType<typeof waitlistForNotice>>) {
  const toTell = rows.filter(
    (row) => row.channel !== null && row.noticeClaimedAt === null
  );
  return {
    toTell,
    byChannel: ["telegram", "imessage"].map(
      (channel) =>
        [
          channel,
          toTell.filter((row) => row.channel === channel).length,
        ] as const
    ),
    // A run before this one took these: they go now, and nobody is sent anything again.
    taken: rows.filter((row) => row.noticeClaimedAt !== null),
    unreachable: rows.filter((row) => row.channel === null).length,
  };
}

export async function runWaitlistNotify<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: WaitlistNoticeContext<TQuery, TSchema>,
  options: WaitlistNoticeOptions
) {
  const market = options.market?.trim();
  if (!market) throw new UsageError("waitlist notify needs --market <id>.");
  const { database } = context;
  if (!database) {
    throw new RefusedError(
      "The waitlist is in the database, and no database is configured. Set DATABASE_URL."
    );
  }
  const expected =
    options.expect === undefined ? undefined : Number(options.expect);
  if (
    options.send === true &&
    (expected === undefined || !Number.isSafeInteger(expected) || expected < 0)
  ) {
    throw new UsageError(
      "--send also needs --expect <n>, the number a dry run says it would tell."
    );
  }

  // Lock 1: counsel, for this market. A market with no obligation to sign is closed.
  const lock = regimeTable
    .find((regime) => regime.id === lockRegime)
    ?.obligations.find((obligation) => obligation.id === obligationOf(market));
  if (!lock) {
    throw new RefusedError(
      `No counsel sign-off can be recorded for ${market}'s waitlist notice (O9), so nothing was sent.`
    );
  }
  const now = context.now();
  const { plane, signoffs } = await context.effective();
  const cleared = signoffsInForce(signoffs, dayOf(now)).has(
    obligationKey(lockRegime, lock.id)
  );

  const rows = await waitlistForNotice(database, market);
  const found = tally(rows);
  context.print(
    `${market}: ${String(found.toTell.length)} to tell (${found.byChannel
      .map(([channel, count]) => `${channel} ${String(count)}`)
      .join(
        ", "
      )}), ${String(found.unreachable)} with no way to reach yet, ${String(found.taken.length)} taken by an earlier run.`
  );
  if (!cleared) {
    throw new RefusedError(
      `Counsel has not cleared the waitlist notice for ${market} (O9), so nothing was sent.`
    );
  }
  // Lock 3: only a market open to everyone, where "it is open where you are now" is true.
  const world = { plane, signoffs, now };
  if (waitlistAnswer(world, market) !== "open") {
    throw new RefusedError(
      `${market} is not open to the public (it stands at ${marketStanding(world, market).status}), so nothing was sent.`
    );
  }
  // Lock 2: a dry run unless asked, and then only for the count it was shown.
  if (options.send !== true) {
    context.print("A dry run: nothing was sent and nothing was deleted.");
    return;
  }
  if (expected !== found.toTell.length) {
    throw new RefusedError(
      `--expect ${String(expected)} is not the ${String(found.toTell.length)} it would tell now, so nothing was sent.`
    );
  }

  // What an earlier run took goes first, and is never sent to again.
  for (const row of found.taken) {
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One row at a time, in order. */
    await deleteClaimedWaitlistRow(database, row.numberHash);
  }
  const text = fillName(plane, plane.copy.onboarding.opened);
  const secret = await context.secretEncryptionKey();
  let told = 0;
  let notLanded = 0;
  let heldBack = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One person at a time: each is taken, recorded and told in order. */
  for (const row of found.toTell) {
    if (row.channel === null || row.sealedAddress === null) continue;
    const channel = row.channel === "imessage" ? "imessage" : "telegram";
    // Taken first, so a second run, or this one after a crash, never sends it again.
    const taken = await claimWaitlistNotice(database, {
      numberHash: row.numberHash,
      market,
      now: context.now(),
    });
    if (!taken) continue;
    // On the record before it goes; with no row it does not go. Nothing went, so the place is
    // kept for a later run (C3V11).
    await context
      .ledger({
        type: "send.proactive",
        subject: row.numberHash,
        market,
        channel,
        effectClass: "irreversible",
        reasonCode: "waitlist_notified",
        dedupeKey: `waitlist.notified:${row.numberHash}:${market}`,
      })
      .catch(async (cause: unknown) => {
        await releaseWaitlistClaim(database, row.numberHash);
        throw cause;
      });
    const address = openWaitlistAddress(
      { numberHash: row.numberHash, sealedAddress: row.sealedAddress },
      secret
    );
    const outcome = await context
      .tell({ channel, ...address }, text, `waitlist:opened:${row.numberHash}`)
      .catch(() => "not_landed" as const);
    if (outcome === "held") {
      // Held back before anything went: kept, and told by a run once the switch is off.
      await releaseWaitlistClaim(database, row.numberHash);
      heldBack += 1;
      continue;
    }
    if (outcome === "landed") told += 1;
    else notLanded += 1;
    await deleteClaimedWaitlistRow(database, row.numberHash);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  context.print(
    `Told ${String(told)} on ${market}'s list${notLanded > 0 ? `, and ${String(notLanded)} did not land, which is not tried again` : ""}. Each told row is gone.${heldBack > 0 ? ` ${String(heldBack)} held back by ${market}'s own switches, kept for a later run.` : ""}`
  );
}
