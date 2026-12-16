/**
 * `pnpm ctl age`, for what only a person can decide. `reverse` takes back a wrong "under age" on
 * someone's record, where their market does not take their word for it, or they have already
 * corrected it once. It clears the status, so they are asked afresh. `erase` is an operator
 * deciding that someone's data goes, which is the only way that happens without them asking:
 * a sentence alone never deletes anyone. Both are on the ledger with a reason. What they read is a
 * channel and an id, typed by the operator from whatever brought this to them, such as the case
 * `pnpm ctl cases` lists. Research readings for counsel, not legal advice.
 */
import controlPlane from "@config/control-plane";
import { regimeTable } from "@config/regimes";
import { ownEntry } from "@core/control-plane/decide";
import { rightsTimer } from "@core/rights/timer";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { reverseMinorStatus } from "@db/services/age";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import { pausedSchedulesOf } from "@db/services/proactive";
import { openOperatorErasure } from "@db/services/rights";
import { writeMetricPoints } from "@db/services/telemetry";
import { subjectHash } from "@shared/identity/subject-hash";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

export const ageUsage = `  age reverse --channel <id> --id <their id> --reason "..."
                                    Take back a wrong "under age". Says what stays paused
  age erase --channel <id> --id <their id> --reason "..."
                                    Decide that someone's data goes. The next sweep deletes it`;

export async function runAge<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: {
    readonly database?: ControlPlaneDatabase<TQuery, TSchema> | undefined;
    readonly actor: string;
    readonly now: () => number;
    readonly readEnv: (name: string) => string | undefined;
    readonly production: boolean;
    print(line: string): void;
  },
  action: string | undefined,
  options: {
    readonly channel: string | undefined;
    readonly id: string | undefined;
    readonly reason: string | undefined;
  }
) {
  if (action !== "reverse" && action !== "erase") {
    throw new UsageError("age takes `reverse` or `erase`.");
  }
  const { channel, id } = options;
  const reason = options.reason?.trim();
  if (!channel || !id) {
    throw new UsageError(`age ${action} needs --channel and --id.`);
  }
  if (!reason) {
    throw new UsageError(`age ${action} needs --reason, in your own words.`);
  }
  const { database } = context;
  if (!database) {
    throw new RefusedError(
      "No database is configured, so nothing can be changed. Set DATABASE_URL."
    );
  }
  const subject = subjectHash(channel, id);
  const at = context.now();
  if (action === "erase") {
    const opened = await refusedIfUnreachable(
      openOperatorErasure(database, {
        channel,
        externalId: id,
        subjectHash: subject,
        openedAt: new Date(at),
        timerFor: (market) =>
          rightsTimer({
            regimes: regimeTable,
            marketRegimes:
              ownEntry(controlPlane.markets, market)?.regimes ?? [],
            openedAt: at,
          }),
      })
    );
    if (!opened) {
      throw new RefusedError("Nobody with that channel and id is on record.");
    }
    const { keyring } = readAuditKeyring(context.readEnv, context.production);
    await refusedIfUnreachable(
      appendAuditEvent(
        database,
        {
          type: "rights.request_opened",
          actor: { kind: "operator", id: keyring ? context.actor : undefined },
          subject: keyring ? subject : undefined,
          channel,
          reasonCode: "erase",
          decision: "operator",
          target: { kind: "rights_request", id: opened },
          dedupeKey: `rights:${opened}:opened`,
        },
        { keyring, now: context.now }
      )
    );
    context.print(
      `${channel}: deletion ${opened} is on the record and the next sweep runs it. A legal hold still outranks it.`
    );
    return;
  }
  const userId = await refusedIfUnreachable(
    reverseMinorStatus(database, { channel, externalId: id })
  );
  if (!userId) {
    throw new RefusedError(
      "Nobody with that channel and id is on record as under age."
    );
  }
  const paused = await refusedIfUnreachable(
    pausedSchedulesOf(database, [userId])
  );
  const { keyring } = readAuditKeyring(context.readEnv, context.production);
  await refusedIfUnreachable(
    appendAuditEvent(
      database,
      {
        type: "age.status_set",
        actor: { kind: "operator", id: keyring ? context.actor : undefined },
        subject: keyring ? subject : undefined,
        channel,
        decision: "reversed",
        reasonCode: "operator",
      },
      { keyring, now: context.now }
    )
  );
  await writeMetricPoints(database, [
    { name: "age.reversed", value: 1, labels: {}, at },
  ]).catch(() => undefined);
  context.print(
    `${channel}: no longer under age on the record, and they will be asked afresh. ${String(paused.length)} schedule(s) stay paused, because they may have paused them themselves: "resume reminders" brings them back.`
  );
}
