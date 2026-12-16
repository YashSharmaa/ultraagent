/**
 * Each account's vendor quota, shared by every process of the deployment (decisions GQS1 to GQS8),
 * kept in `request_windows`, the table that already counts windows for every replica, so no
 * migration is needed. Two doors per account, each named by a digest of the account's key and
 * never the key itself (a caller with no account ref keys by its token):
 *
 * - `quota:<name>:<digest>`: what was spent, one row a second of the store's clock per class
 *   (`source` `p` for a person's own, `b` for background), `used` its units;
 * - `quota-line:<name>:<digest>`: who waits, one row per waiting request, `source`
 *   `<rank>.<asked at>.<process>.<seq>`, `window_start` when its place lapses, `used` its units.
 *
 * A look takes the account's advisory lock, reads the store's clock once, drops what has aged out
 * and this process's own places, reads what is left, decides (`decideQuotaLook`, the same rules as
 * the window of one process) and writes the take or the places, in one transaction.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, gte, like, lt, lte, or, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  decideQuotaLook,
  quotaBucketMs,
  quotaHoldMs,
} from "@core/ports/quota-shared";
import type {
  QuotaHeld,
  QuotaLedger,
  QuotaLookAnswer,
  QuotaLookAsk,
} from "@core/ports/quota-shared";
import type { QuotaLimits, QuotaSpend } from "@core/ports/pacing";
import { requestWindows } from "../schema/request-windows";
import type { AuditDatabase } from "./audit/ledger";

/** One look in this many also clears rows of accounts nobody has asked for since (GQS7). */
const sweepEvery = 200;

const clockRows = z.object({
  rows: z.array(z.looseObject({ now: z.coerce.number() })).min(1),
});

const placeOf = z
  .string()
  .regex(/^[01]\.\d{1,16}\.[0-9a-f]{32}\.\d{1,15}$/u)
  .transform((source) => {
    const [rank = "1", askedAt = "0", process = "", seq = "0"] =
      source.split(".");
    return {
      turn: rank === "0" ? ("person" as const) : ("background" as const),
      askedAt: Number(askedAt),
      process,
      seq: Number(seq),
    };
  });

/** The doors of one account's quota, by a digest of its key. */
function doorsOf(name: string, key: string) {
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return {
    spent: `quota:${name}:${digest}`,
    line: `quota-line:${name}:${digest}`,
  };
}

const bucketOf = (at: number) =>
  new Date(Math.floor(at / quotaBucketMs) * quotaBucketMs);

/**
 * The quota ledger of one process. Each call to this makes a process of its own in the store's
 * line, so a server makes one, and a test of several processes one each. `clock`, for a test on a
 * clock it moves, stands in for the store's own; a server leaves it out and reads the database's.
 */
export function createQuotaLedger<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  options: {
    readonly clock?: (() => number) | undefined;
    readonly onOutage?: QuotaLedger["onOutage"];
  } = {}
): QuotaLedger {
  const process = randomUUID().replaceAll("-", "");
  const mine = `%.${process}.%`;
  let looks = 0;

  /** Takes the account's lock, with limits on how long it waits, and reads the store's clock. */
  async function lockedNow(
    transaction: AuditDatabase<TQuery, TSchema>,
    door: string
  ) {
    const read = clockRows.parse(
      await transaction.execute(
        sql`SELECT set_config('lock_timeout', '2000', true) AS lock_limit,
                   set_config('statement_timeout', '2000', true) AS statement_limit,
                   pg_advisory_xact_lock(hashtextextended(${door}, 0)) AS locked,
                   (extract(epoch from clock_timestamp()) * 1000)::float8 AS now`
      )
    );
    const fromStore = Math.floor(read.rows[0]?.now ?? 0);
    return options.clock === undefined ? fromStore : options.clock();
  }

  /** Clears rows of every account that nobody has looked at for two windows. */
  async function sweep(now: number, windowMs: number) {
    await database
      .delete(requestWindows)
      .where(
        and(
          or(
            like(requestWindows.door, "quota:%"),
            like(requestWindows.door, "quota-line:%")
          ),
          lt(requestWindows.windowStart, new Date(now - 2 * windowMs))
        )
      );
  }

  async function look(ask: QuotaLookAsk): Promise<QuotaLookAnswer> {
    const doors = doorsOf(ask.name, ask.key);
    const answer = await database.transaction(async (transaction) => {
      const now = await lockedNow(transaction, doors.line);
      const cutoff = bucketOf(now - ask.limits.windowMs);
      // What has aged out, places that lapsed, and every place of this process's, which the
      // line it hands now replaces.
      await transaction
        .delete(requestWindows)
        .where(
          or(
            and(
              eq(requestWindows.door, doors.spent),
              lt(requestWindows.windowStart, cutoff)
            ),
            and(
              eq(requestWindows.door, doors.line),
              or(
                lte(requestWindows.windowStart, new Date(now)),
                like(requestWindows.source, mine)
              )
            )
          )
        );
      const rows = await transaction
        .select({
          door: requestWindows.door,
          source: requestWindows.source,
          windowStart: requestWindows.windowStart,
          used: requestWindows.used,
        })
        .from(requestWindows)
        .where(
          or(
            and(
              eq(requestWindows.door, doors.spent),
              gte(requestWindows.windowStart, cutoff)
            ),
            and(
              eq(requestWindows.door, doors.line),
              gt(requestWindows.windowStart, new Date(now))
            )
          )
        );
      const spends: QuotaSpend[] = [];
      const others: QuotaHeld[] = [];
      for (const row of rows) {
        if (row.door === doors.spent) {
          spends.push({
            at: row.windowStart.getTime() + quotaBucketMs,
            units: row.used,
            person: row.source === "p",
          });
          continue;
        }
        const place = placeOf.safeParse(row.source);
        // A place this code did not write holds nothing.
        if (place.success) others.push({ ...place.data, units: row.used });
      }
      spends.sort((a, b) => a.at - b.at);
      const decided = decideQuotaLook({ now, spends, others }, ask, process);
      if (decided.outcome === "taken") {
        const head = ask.line[0];
        const units = new Map<string, number>();
        const add = (source: string, amount: number) => {
          if (amount > 0) units.set(source, (units.get(source) ?? 0) + amount);
        };
        add(head?.turn === "person" ? "p" : "b", head?.units ?? 0);
        add("p", ask.carried);
        if (units.size > 0) {
          await transaction
            .insert(requestWindows)
            .values(
              [...units].map(([source, used]) => ({
                door: doors.spent,
                source,
                windowStart: bucketOf(now),
                used,
              }))
            )
            .onConflictDoUpdate({
              target: [
                requestWindows.door,
                requestWindows.source,
                requestWindows.windowStart,
              ],
              set: { used: sql`${requestWindows.used} + excluded.used` },
            });
          spends.push(
            ...[...units].map(([source, used]) => ({
              at: bucketOf(now).getTime() + quotaBucketMs,
              units: used,
              person: source === "p",
            }))
          );
        }
      }
      // Every request of this process's still waiting keeps its place: all of them on a wait,
      // all behind the head when it took or was refused.
      const waiting = ask.line
        .map((request, index) => ({
          request,
          askedAt: decided.askedAt[index] ?? now,
        }))
        .slice(decided.outcome === "wait" ? 0 : 1);
      if (waiting.length > 0) {
        await transaction.insert(requestWindows).values(
          waiting.map(({ request, askedAt }) => ({
            door: doors.line,
            source: `${request.turn === "person" ? "0" : "1"}.${String(
              Math.max(0, Math.floor(askedAt))
            )}.${process}.${String(request.seq)}`,
            windowStart: new Date(now + quotaHoldMs),
            used: Math.max(0, Math.floor(request.units)),
          }))
        );
      }
      return {
        outcome: decided.outcome,
        now,
        waitMs: decided.waitMs,
        spends,
        others,
        askedAt: decided.askedAt,
        process,
      };
    });
    looks += 1;
    if (looks % sweepEvery === 0) {
      sweep(answer.now, ask.limits.windowMs).catch(() => {
        // A sweep that failed is tried again 200 looks on; each account's own look clears its rows.
      });
    }
    return answer;
  }

  return {
    look,
    async leave(name, key) {
      await database
        .delete(requestWindows)
        .where(
          and(
            eq(requestWindows.door, doorsOf(name, key).line),
            like(requestWindows.source, mine)
          )
        );
    },
    async refuse(name, key, inMs, limits: QuotaLimits) {
      const doors = doorsOf(name, key);
      await database.transaction(async (transaction) => {
        const now = await lockedNow(transaction, doors.line);
        // A whole window's units at the bucket that stops counting when the vendor's interval
        // turns, so nothing of the account goes before then in any process.
        await transaction
          .insert(requestWindows)
          .values({
            door: doors.spent,
            source: "b",
            windowStart: bucketOf(now + inMs - limits.windowMs),
            used: limits.units,
          })
          .onConflictDoUpdate({
            target: [
              requestWindows.door,
              requestWindows.source,
              requestWindows.windowStart,
            ],
            set: { used: sql`${requestWindows.used} + excluded.used` },
          });
      });
    },
    onOutage: options.onOutage,
  };
}
