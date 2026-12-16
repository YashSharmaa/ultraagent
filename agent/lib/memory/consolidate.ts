/**
 * The nightly tidy of what is remembered. Most of it needs no model. A document with real volume
 * is read by one on the cheap route, on that person's market and spend, and only what holds up
 * goes in. It writes only if nobody has written since it read, leaves alone anyone under a legal
 * hold or being deleted, and leaves one row on the ledger with a count and no words. See
 * `core/memory/consolidate.ts`.
 *
 * What each proposed join came to is counted (`memory.merge`, MEM-MERGE-GUARD): an outcome and the
 * script it is in, as a point, except a refusal because a line was about their health, which would
 * say a health line exists and so is a day count only (decision IN12). Each document it reads is
 * counted by its size in lines (`memory.lines`, MEM-CAP): every one past 3,000 characters each
 * night, which is every one near the cap, and any other on a night it changed.
 */
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import { lineBucketOf } from "@core/memory/cap";
import {
  applyMerges,
  hasVolume,
  mergeMessages,
  tidyDocument,
} from "@core/memory/consolidate";
import type { MergeVerdict } from "@core/memory/consolidate";
import { memoryEntries } from "@core/rights/memory";
import { db } from "@db";
import { countMemoryDay } from "@db/services/eq-counts";
import {
  documentsToTidy,
  ownerOfMemory,
  writeMemoryDocument,
} from "@db/services/memory-documents";
import { legalHoldCovers } from "@db/services/retention";
import { erasureUnderway } from "@db/services/rights";
import { subjectHash } from "@agent/lib/messaging/subject";
import {
  auditLater,
  logFailure,
  traceMetric,
} from "@agent/lib/messaging/trace";

const dayMs = 24 * 60 * 60 * 1000;
/** A night and a bit, so a run that started late misses nothing the last one did not see. */
const changedWithinMs = dayMs + 2 * 60 * 60 * 1000;
const grownPastChars = 3000;
const pageSize = 200;
const replyTokens = 1200;
const modelTimeoutMs = 30_000;

async function askModel(market: string, subject: string, document: string) {
  const { text } = await productionComposition.stackFor(market).llm.complete(
    {
      route: "memory",
      messages: mergeMessages(await promptsFor({ market }), document),
      // Their own remembered lines: a group's words are never remembered (BV1, MFV3).
      inGroup: false,
      maxOutputTokens: replyTokens,
    },
    {
      market,
      signal: AbortSignal.timeout(modelTimeoutMs),
      correlationHash: subject,
    }
  );
  return text;
}

interface ConsolidationRun {
  readonly read: number;
  readonly tidied: number;
  readonly merged: number;
  readonly changedLines: number;
}

/** Each join the model proposed, counted by what became of it. A count never stops the tidy. */
async function countMerges(verdicts: readonly MergeVerdict[], market: string) {
  /* oxlint-disable eslint/no-await-in-loop -- A handful a night, one row each. */
  for (const verdict of verdicts) {
    if (verdict.result === "refused_health") {
      await countMemoryDay(db, {
        name: "memory.merge",
        code: "refused_health",
        market,
        at: Date.now(),
      }).catch((cause: unknown) => {
        logFailure("memory count", cause);
      });
    } else {
      traceMetric("memory.merge", 1, {
        result: verdict.result,
        class: verdict.class,
        market,
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

async function consolidateOne(row: {
  readonly key: string;
  readonly content: string;
  readonly version: number;
  readonly workspaceId: string;
}) {
  const owner = await ownerOfMemory(db, row.workspaceId);
  if (!owner) return undefined;
  const subject = subjectHash(owner.channel, owner.externalId);
  if (
    (await legalHoldCovers(db, subject)) ||
    (await erasureUnderway(db, owner.userId))
  ) {
    return undefined;
  }
  const tidied = tidyDocument(row.content);
  let { document } = tidied;
  let merged = 0;
  if (hasVolume(document)) {
    // What a model cannot read today it can read tomorrow, and the tidy above still stands.
    const answer = await askModel(owner.market, subject, document).catch(
      (cause: unknown) => {
        logFailure("memory merge", cause);
        return "";
      }
    );
    const result = applyMerges(document, answer);
    ({ document } = result);
    merged = result.changed;
    await countMerges(result.verdicts, owner.market);
  }
  traceMetric("memory.lines", 1, {
    class: lineBucketOf(memoryEntries(document).length),
    market: owner.market,
  });
  const changedLines = tidied.changed + merged;
  if (document === row.content || changedLines === 0) return undefined;
  const written = await writeMemoryDocument(db, {
    key: row.key,
    content: document,
    workspaceId: row.workspaceId,
    expectedVersion: row.version,
  });
  // They were talking to it. Tomorrow will do.
  if (written === undefined) return undefined;
  auditLater({
    type: "retention.purge_ran",
    actor: { kind: "system" },
    market: owner.market,
    reasonCode: "memory_consolidated",
    itemCount: changedLines,
  });
  return { merged, changedLines };
}

export async function consolidateMemories(now = Date.now()) {
  let afterKey = "";
  const totals = { read: 0, tidied: 0, merged: 0, changedLines: 0 };
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a night's run stays gentle. */
  for (;;) {
    const page = await documentsToTidy(db, {
      changedSince: new Date(now - changedWithinMs),
      largerThan: grownPastChars,
      afterKey,
      limit: pageSize,
    });
    for (const row of page) {
      totals.read += 1;
      const workspaceId = row.workspaceId;
      if (workspaceId !== null) {
        const done = await consolidateOne({ ...row, workspaceId }).catch(
          (cause: unknown) => {
            logFailure("memory consolidation", cause);
            return undefined;
          }
        );
        if (done) {
          totals.tidied += 1;
          totals.merged += done.merged;
          totals.changedLines += done.changedLines;
        }
      }
    }
    const last = page.at(-1);
    if (!last || page.length < pageSize) break;
    afterKey = last.key;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return totals satisfies ConsolidationRun;
}
