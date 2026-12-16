/**
 * The schedule in section 14, run. Everything past its time goes here, class by class and
 * market by market, and each batch leaves one row on the ledger saying what kind of thing it
 * was and how many. Nobody's words are on that row or in anything this returns.
 *
 * A session is the hard part. The framework holds a session's words for as long as it is open,
 * and compaction does not shorten that, so a conversation that never goes quiet would hold its
 * first message for ever. So a session whose first words have reached their time is retired:
 * ended where something can end it, its rows deleted, and the next message starts a new one
 * that is told the lines still kept. This is section 7's retention gap closed.
 */
import { sessionLedger } from "@config/settings";
import { purgeDay } from "@core/rights/memory";
import {
  addMonths,
  floorInForce,
  tracesKeptDays,
} from "@core/rights/retention";
import type { AuditLedger } from "./ledger";
import type { Composition } from "./stack";
import type { AuditKeyring } from "@db/services/audit/keys";
import type { RetentionQueries } from "@db/services/retention-queries";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import { errorTagOf } from "@core/telemetry/sanitize";

const dayMs = 24 * 60 * 60 * 1000;
const hourMs = 60 * 60 * 1000;
const batch = 500;
/** A finished tree can still be read for a moment by whoever was waiting on it. */
const finishedTreeQuietMs = hourMs;
/** A queued job can create the run it names, so only one this old is sure to be an orphan. */
const orphanJobMs = hourMs;
/** How long a session gets to end by itself before its rows go anyway. */
const sessionEndWaitMs = 8000;
const sessionEndPollMs = 100;
/** One open question goes unanswered for this long. See `eraseAskWindowMs`. */
const askedWindowMs = hourMs;

/** What ends a session, where something can: a server's route or schedule has one. */

/** Where a legal hold's copies live, which the bucket's lifecycle rules never expire (C3A5). */
const heldCopyPrefix = "held";

export type SessionEnder = (
  channel: string,
  conversationId: string
) => Promise<void>;

type Market = ControlPlane["markets"][string];

function marketOf(plane: ControlPlane, id: string): Market | undefined {
  return ownEntry(plane.markets, id) ?? ownEntry(plane.markets, "__default__");
}

/** What a process that only reads the file can still know: the longest anyone keeps words. */
function longestMessagesDays(plane: ControlPlane) {
  return Math.max(
    ...Object.values(plane.markets).map(
      (market) => market.retention.messagesDays
    )
  );
}

const servingStatuses: ReadonlySet<string> = new Set([
  "internal",
  "beta",
  "live",
]);

/** Every market a consent row can name, since it may have moved or closed since. */
function consentMarkets(plane: ControlPlane) {
  return Object.keys(plane.markets).filter((id) => !id.startsWith("__"));
}

/** A market keeping traces past the default, so the ledger's own purge leaves them. */
export function longerTracesOf(plane: ControlPlane, now: number) {
  return Object.entries(plane.markets).flatMap(([market, config]) => {
    const days = tracesKeptDays(config.retention, now);
    return days > config.retention.tracesDays ||
      floorInForce(config.retention, "traces", now)
      ? [{ market, before: new Date(now - days * dayMs) }]
      : [];
  });
}

export async function runRetentionSchedule(input: {
  readonly plane: ControlPlane;
  readonly policyVersion?: string | undefined;
  readonly queries: RetentionQueries;
  readonly composition: Pick<Composition, "stackFor" | "telemetry">;
  readonly ledger: AuditLedger;
  readonly keyring: AuditKeyring | undefined;
  readonly now: () => number;
  readonly endSession?: SessionEnder | undefined;
  /** Bytes a browser worker left with a vendor. With none, they wait for a run that has this. */
  readonly deleteBrowserImages?:
    | ((paths: readonly string[]) => Promise<void>)
    | undefined;
  /** Files a legal hold keeps, by the names they are stored under. */
  readonly heldAttachmentPrefixes?:
    | (() => Promise<readonly string[]>)
    | undefined;
  readonly sleep?: (ms: number) => Promise<void>;
}) {
  const { plane, queries, composition, ledger, keyring, now, endSession } =
    input;
  const at = now();
  const nowDate = new Date(at);
  const purged = new Map<string, number>();
  const pause =
    input.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  /** One batch of one class, on the ledger by what it was and how many. */
  const note = async (
    retentionClass: string,
    count: number,
    market?: string
  ) => {
    if (count === 0) return;
    purged.set(retentionClass, (purged.get(retentionClass) ?? 0) + count);
    await ledger.record({
      type: "retention.purge_ran",
      actor: { kind: "system" },
      market,
      reasonCode: retentionClass,
      itemCount: count,
      policyVersion: input.policyVersion,
    });
  };

  const heldUsers = await queries.heldAccounts();
  const markets = await queries.marketsWithConversations();

  // Sessions first, so what they hold goes before the lines that say they held it.
  const open = await queries.listOpenSessions();
  /* oxlint-disable eslint/no-await-in-loop -- Each is one person's session, or one short batch. */
  for (const session of open) {
    const config = marketOf(plane, session.market);
    const days = config?.retention.messagesDays;
    if (
      days !== undefined &&
      session.firstAt.getTime() < at - days * dayMs &&
      !heldUsers.includes(session.userId)
    ) {
      await queries.markSessionRetired(session.conversationId);
      if (endSession) {
        await endSession(session.channel, session.conversationId).catch(
          (cause: unknown) => {
            // Nothing there to end, or it could not be reached. The rows go either way.
            console.error(`[retention] session end: ${errorTagOf(cause)}`);
          }
        );
        const deadline = now() + sessionEndWaitMs;
        while (
          now() < deadline &&
          (await queries.runTreesStillOpen([session.root])) > 0
        ) {
          await pause(sessionEndPollMs);
        }
      }
      const { runs } = await queries.deleteRunTrees([session.root]);
      await note("session_runs", runs, session.market);
    }
  }

  for (const market of markets) {
    const config = marketOf(plane, market);
    if (config) {
      const { retention } = config;
      const before = new Date(at - retention.messagesDays * dayMs);
      for (;;) {
        const { taken, sealed } = await queries.purgeMessagesBatch({
          market,
          before,
          floor: floorInForce(retention, "messages", at),
          keyring,
          heldUsers,
          now: nowDate,
          limit: batch,
        });
        await note("messages", taken, market);
        await note("statutory_hold_sealed", sealed, market);
        if (taken < batch) break;
      }
      for (;;) {
        const taken = await queries.purgeTurnsBatch({
          market,
          before,
          heldUsers,
          limit: batch,
        });
        await note("turns", taken, market);
        if (taken < batch) break;
      }
      await note(
        "work",
        await queries.purgeWorkBatch({ market, before, heldUsers }),
        market
      );
      if (input.deleteBrowserImages) {
        const images = await queries.listOldBrowserImages({
          market,
          before: new Date(at - retention.screenshotDays * dayMs),
          heldUsers,
          limit: batch,
        });
        try {
          await input.deleteBrowserImages(images.map(({ path }) => path));
          await note(
            "screenshots",
            await queries.deleteBrowserImageRows(images.map(({ id }) => id)),
            market
          );
        } catch (cause) {
          // Their rows stay, so the next run still knows where they are.
          console.error(`[retention] screenshots: ${errorTagOf(cause)}`);
        }
      }
      await note(
        "memory",
        await queries.purgeIdleMemory({
          market,
          idleSince: new Date(addMonths(at, -retention.memoryIdleMonths)),
          heldUsers,
          limit: batch,
        }),
        market
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */

  // What no market's conversation can vouch for goes by the deployment's own default.
  const fallback = ownEntry(plane.markets, "__default__");
  if (fallback) {
    await note(
      "work",
      await queries.purgeWorkBatch({
        market: undefined,
        before: new Date(at - fallback.retention.messagesDays * dayMs),
        heldUsers,
      })
    );
    await note(
      "memory",
      await queries.purgeUnownedMemory(
        new Date(addMonths(at, -fallback.retention.memoryIdleMonths))
      )
    );
  }
  // A dated line goes only once its last day has ended anywhere on Earth (MEM-LOCAL-DAY).
  const ended = await queries.purgeEndedMemory({
    today: purgeDay(at),
    heldUsers,
  });
  await note("memory_ended", ended.removed);
  // A moment that ran out with no line and no turn of theirs: a point with its market alone
  // (`eq.moment` / `expired`, EQ62, decision EQ70).
  for (const [market, count] of ended.momentsExpired) {
    composition.telemetry.metric("eq.moment", count, {
      market,
      outcome: "expired",
    });
  }

  const finished = await queries.listFinishedRunTrees({
    quietSince: new Date(at - finishedTreeQuietMs),
    limit: batch,
  });
  const ancient = await queries.listRunTreesOlderThan({
    before: new Date(at - (longestMessagesDays(plane) + 1) * dayMs),
    limit: batch,
  });
  const trees = await queries.deleteRunTrees([
    ...new Set([...finished, ...ancient]),
  ]);
  await note("session_runs", trees.runs);
  await note("queued_jobs", trees.jobs);
  await note(
    "queued_jobs",
    await queries.deleteOrphanJobs(new Date(at - orphanJobMs))
  );

  // Anything a process died before clearing. What has ended holds none of their words from then.
  await note("reminder_words", await queries.clearWordsOfEndedJobs());
  // What a forget an older image ran here left in the fields kept by their pieces, the first night
  // after a deploy or a rollback (the convergence cold check on registry 7b, item 4).
  await note(
    "old_forget_words",
    await queries.clearKeptWordsTheirTextLeft(nowDate, heldUsers)
  );
  await note("statutory_hold", await queries.purgeEndedHolds(nowDate));
  /* oxlint-disable eslint/no-await-in-loop -- Short statements, one market after another. */
  for (const market of new Set([...markets, ...consentMarkets(plane)])) {
    const months = marketOf(plane, market)?.retention.consentKeptMonths;
    if (months !== undefined) {
      await queries.settleConsentEnds({ market, keptMonths: months });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // Consent given before any market was known runs on the deployment's own default.
  if (fallback) {
    await queries.settleConsentEnds({
      market: null,
      keptMonths: fallback.retention.consentKeptMonths,
    });
  }
  await note("consent", await queries.purgeEndedConsent(nowDate));
  await queries.closeUnusedExports(nowDate);
  await note("export_links", await queries.purgeEndedExportLinks(nowDate));
  await note("web_grants", await queries.purgeEndedWebGrants(nowDate));
  // Files made for someone go with their row, and their bytes with them, wherever they were kept.
  // A person a legal hold covers keeps theirs, row and bytes (finding 87).
  const madeFiles = await queries.purgeExpiredMadeFiles(nowDate, heldUsers);
  /* oxlint-disable eslint/no-await-in-loop -- One store at a time, and they are few. */
  for (const file of madeFiles) {
    const ctl: Ctl = {
      market: file.market,
      signal: AbortSignal.timeout(30_000),
    };
    await composition
      .stackFor(file.market, { asDeployment: true })
      .blob.delete(file.blobKey, ctl)
      .catch((cause: unknown) => {
        // The bucket's own lifecycle rule takes what is left within days.
        console.error(`[retention] made file: ${errorTagOf(cause)}`);
      });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await note("made_files", madeFiles.length);
  await note(
    "connector_attempts",
    await queries.purgeEndedConnectAttempts(nowDate)
  );
  await note("usage_days", await queries.purgeUsageDays(nowDate));
  await note("code_recipes", await queries.purgeRecipes(nowDate, heldUsers));
  // The ledger at the model's door: digests of what the door handed a worker, never words, kept
  // longer than any job lives so a long one's first message is still known (PRG246).
  await note(
    "session_words",
    await queries.purgeSessionWords(
      new Date(at - sessionLedger.keptDays * dayMs)
    )
  );
  await note("receipts", await queries.purgeEndedReceipts(nowDate));
  await note("rights_requests", await queries.purgeEndedRequests(nowDate));
  await queries.expireAskedErasures(new Date(at - askedWindowMs));
  await queries.forgetErasedSubjects(nowDate);
  const lapsed = await queries.closeLapsedBreakGlass(nowDate);
  /* oxlint-disable eslint/no-await-in-loop -- One system chain, in order. */
  for (const grant of lapsed) {
    await ledger.record({
      type: "operator.break_glass_closed",
      actor: { kind: "system" },
      subject: grant.subjectHash,
      target: { kind: "break_glass", id: grant.id },
      reasonCode: "expired",
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */

  // Bytes are in whichever store each serving market uses, under names that say nobody's name.
  const attachments = Object.entries(plane.markets).filter(([, config]) =>
    servingStatuses.has(config.status)
  );
  const keptPrefixes = (await input.heldAttachmentPrefixes?.()) ?? [];
  // With a hold standing and no way to know the names its files are under, none goes: the files
  // of a person on hold must not go with everyone else's (finding 88).
  const blind =
    input.heldAttachmentPrefixes === undefined && heldUsers.length > 0;
  if (blind) console.error("[retention] attachments skipped: no hold list");
  /* oxlint-disable eslint/no-await-in-loop -- One store at a time, and they are few. */
  for (const [market, config] of blind ? [] : attachments) {
    const before = at - config.retention.attachmentHours * hourMs;
    const ctl: Ctl = { market, signal: AbortSignal.timeout(120_000) };
    try {
      const store = composition.stackFor(market, { asDeployment: true }).blob;
      let count = 0;
      for (const prefix of ["uploads", "attachments"]) {
        const entries = await store.list(prefix, ctl);
        for (const entry of entries) {
          if (
            entry.modifiedAt < before &&
            !keptPrefixes.some((kept) => entry.key.startsWith(kept))
          ) {
            await store.delete(entry.key, ctl);
            count += 1;
          }
        }
      }
      await note("attachments", count, market);
    } catch (cause) {
      // A market with no store has nothing there. One that is down gets its turn tomorrow.
      console.error(`[retention] attachments: ${errorTagOf(cause)}`);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */

  // A hold's `held/` copies (C3A5) go once no hold still standing covers what they copy, and the
  // files' own life applies again. Only `held/` keys, never an original. With no way to know what
  // a standing hold keeps, or a list that names nothing while a hold stands, none goes: an empty
  // list read as "no holds" would take every copy a hold keeps. The holds are read from the holds
  // themselves (C3V8), so a hold on everything, which names no account, keeps every copy.
  const standing = await queries.standingHolds();
  const releaseBlind =
    input.heldAttachmentPrefixes === undefined ||
    standing.onEverything ||
    (standing.count > 0 && keptPrefixes.length === 0);
  if (releaseBlind) console.error("[retention] held copies kept: no hold list");
  /* oxlint-disable eslint/no-await-in-loop -- One store at a time, and they are few. */
  for (const [market] of releaseBlind ? [] : attachments) {
    const ctl: Ctl = { market, signal: AbortSignal.timeout(120_000) };
    try {
      const store = composition.stackFor(market, { asDeployment: true }).blob;
      let count = 0;
      for (const entry of await store.list(heldCopyPrefix, ctl)) {
        const original = entry.key.slice(heldCopyPrefix.length + 1);
        if (
          !keptPrefixes.some(
            (kept) => original.startsWith(`${kept}/`) || original === kept
          )
        ) {
          await store.delete(entry.key, ctl);
          count += 1;
        }
      }
      // Counted with the files they copied: the class list is closed, and they are those files.
      await note("attachments", count, market);
    } catch (cause) {
      console.error(`[retention] held copies: ${errorTagOf(cause)}`);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */

  return { purged: Object.fromEntries(purged) };
}
