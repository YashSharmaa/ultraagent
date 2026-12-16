/**
 * `pnpm ctl vendor-items [sweep] [--json]` (round 3d, decisions DVC1 to DVC3): how many of the
 * items we made at ElevenLabs are still kept there, by kind, and how old the oldest is, from our own
 * record and nothing else; `sweep` runs the clearing job once now. Exit 1 when an item of ours that
 * the job deletes is older than the 48 hours the history attestation's check allows. Nothing here
 * lists, reads or deletes anything in the account but by an id we recorded, and nothing prints an
 * id.
 *
 * Sound effects and songs, which its API can neither list nor delete, are shown apart, to be cleared
 * by hand on its website (the sound round, SNA5); they never make it exit 1. Once someone has,
 * `pnpm ctl vendor-items cleared --kinds sound,music --before <ISO time> --reason <code>` marks
 * those made before that time cleared in our record, and sends nothing to the vendor. Its
 * `operator.vendor_items_cleared` row (who, the vendor, the kinds, the reason code and how many)
 * goes on the ledger first, and nothing is marked if it cannot (cold audit 348, decision A2E1).
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  clearingLimitsOfSettings,
  createVendorItemJobs,
  elevenlabsForgetters,
  vendorItemQueries,
} from "@compose/vendor-items";
import type { VendorItemJobs } from "@compose/vendor-items";
import { vendorItemKinds } from "@core/ports/vendor-items";
import {
  byHandKinds,
  clearWithinMs,
  overdueAfterMs,
  overdueProblem,
} from "@core/vendor-items/clearing";
import type { ByHandKind, ClearingReport } from "@core/vendor-items/clearing";
import { isAuditCode } from "@core/audit/events";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import { RefusedError, UsageError } from "./errors";
import { writeOnTheLedger } from "./ledger";
import type { LedgerContext } from "./ledger";

export interface VendorItemsContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly database?: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly readEnv: (name: string) => string | undefined;
  readonly now: () => number;
  readonly fetch?: typeof fetch;
  print(line: string): void;
  /** What `cleared` needs to put its row on the ledger; `pnpm ctl` always gives all of them. */
  readonly file?: LedgerContext<TQuery, TSchema>["file"];
  readonly registry?: LedgerContext<TQuery, TSchema>["registry"];
  readonly production?: boolean;
  readonly actor?: string;
  readonly printError?: (line: string) => void;
}

/** The context as the ledger takes it, or nothing when a caller gave too little to write a row. */
function ledgerContextOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: VendorItemsContext<TQuery, TSchema>
): LedgerContext<TQuery, TSchema> | undefined {
  const { file, registry, production, actor, printError } = context;
  if (
    file === undefined ||
    registry === undefined ||
    production === undefined ||
    actor === undefined ||
    printError === undefined
  ) {
    return undefined;
  }
  return {
    file,
    registry,
    production,
    actor,
    printError,
    database: context.database,
    readEnv: context.readEnv,
    print: (line) => {
      context.print(line);
    },
    now: context.now,
    fetch: context.fetch,
  };
}

/** The job on the context's own database and the vendor's real API. */
export function vendorItemJobsFor<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  context: Pick<
    VendorItemsContext<TQuery, TSchema>,
    "readEnv" | "now" | "fetch"
  >
): VendorItemJobs {
  return createVendorItemJobs({
    queries: vendorItemQueries(database),
    forgetters: {
      elevenlabs: elevenlabsForgetters({
        readEnv: context.readEnv,
        fetch: context.fetch ?? fetch,
        now: context.now,
      }),
    },
    limits: clearingLimitsOfSettings,
    now: context.now,
  });
}

const hourMs = 60 * 60 * 1000;

/** The report in lines, ids never among them. */
export function reportLines(
  vendor: string,
  report: ClearingReport,
  now: number
): readonly string[] {
  if (report.kept === 0) {
    return [`${vendor}: nothing of ours is kept there.`];
  }
  const kinds = vendorItemKinds
    .filter((kind) => report.byKind[kind] > 0)
    .map((kind) => `${String(report.byKind[kind])} ${kind}`)
    .join(", ");
  const age = report.oldestMadeAt === undefined ? 0 : now - report.oldestMadeAt;
  const lines = [
    `${vendor}: ${String(report.kept)} items of ours still kept (${kinds}); the oldest, a ${report.oldestKind ?? "item"}, made ${(age / hourMs).toFixed(1)} hours ago.`,
  ];
  if (report.withoutId > 0) {
    lines.push(
      `  ${String(report.withoutId)} came back with no id, so no job can delete them; only someone in the account can.`
    );
  }
  if (report.undeletable > 0) {
    lines.push(
      `  ${String(report.undeletable)} are of a kind the vendor's API cannot delete.`
    );
  }
  if (report.failing > 0) {
    lines.push(
      `  ${String(report.failing)} failed their last try and will be tried again.`
    );
  }
  const jobAge =
    report.byJob.oldestMadeAt === undefined
      ? 0
      : now - report.byJob.oldestMadeAt;
  if (jobAge > clearWithinMs) {
    lines.push(
      `  The oldest the job deletes is past the ${String(clearWithinMs / hourMs)} hours "Deleted daily" promises.`
    );
  }
  if (report.byHand.kept > 0) {
    const handAge =
      report.byHand.oldestMadeAt === undefined
        ? 0
        : now - report.byHand.oldestMadeAt;
    lines.push(
      `  By hand: ${String(report.byHand.kept)} sound effects and songs, the oldest ${(handAge / dayMs).toFixed(1)} days old. Its API cannot delete them: clear them on elevenlabs.io (Sound Effects history, and Music), then pnpm ctl vendor-items cleared --kinds sound,music --before <the time you cleared them> --reason <code>.`
    );
  }
  return lines;
}

const dayMs = 24 * hourMs;

/** `--kinds sound,music`: only kinds no job can delete may be cleared by hand. */
function kindsToClear(value: string | undefined): readonly ByHandKind[] {
  const asked = (value ?? "")
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "");
  if (asked.length === 0) {
    throw new UsageError(
      `vendor-items cleared needs --kinds, of ${byHandKinds.join(", ")}.`
    );
  }
  return asked.map((one) => {
    const kind = byHandKinds.find((each) => each === one);
    if (kind === undefined) {
      throw new UsageError(
        `"${one}" is not cleared by hand: only ${byHandKinds.join(", ")} are. The job deletes the rest by their ids.`
      );
    }
    return kind;
  });
}

/** `--before <ISO time>`: when they were cleared, and never later than now. */
function clearedBefore(value: string | undefined, now: number) {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  if (!Number.isFinite(at)) {
    throw new UsageError(
      "vendor-items cleared needs --before, the ISO time you cleared them on the website."
    );
  }
  if (at > now) {
    throw new UsageError("--before cannot be later than now.");
  }
  return at;
}

export async function runVendorItems<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: VendorItemsContext<TQuery, TSchema>,
  sub: string | undefined,
  options: {
    readonly json: boolean;
    readonly kinds?: string | undefined;
    readonly before?: string | undefined;
    readonly reason?: string | undefined;
  }
) {
  if (sub !== undefined && sub !== "sweep" && sub !== "cleared") {
    throw new UsageError(`Unknown vendor-items command "${sub}".`);
  }
  // Checked before the record is opened, so a usage error is said wherever it is run.
  const clearing =
    sub === "cleared"
      ? {
          kinds: kindsToClear(options.kinds),
          before: clearedBefore(options.before, context.now()),
          reason: options.reason?.trim() ?? "",
        }
      : undefined;
  if (clearing !== undefined && !isAuditCode(clearing.reason)) {
    throw new UsageError(
      "vendor-items cleared needs --reason, and --reason takes a code, such as founder_cleared_on_website, with no spaces: the ledger keeps who ran it, and --before when they were cleared."
    );
  }
  if (!context.database) {
    throw new RefusedError(
      "pnpm ctl vendor-items reads the deployment's own record. Set DATABASE_URL."
    );
  }
  const jobs = vendorItemJobsFor(context.database, context);
  if (clearing !== undefined) {
    const vendor = "elevenlabs";
    const ledger = ledgerContextOf(context);
    // How many it marks, counted from the record before the row goes on the ledger.
    const toMark = (
      await vendorItemQueries(context.database).kept(vendor)
    ).filter(
      (item) =>
        clearing.kinds.some((kind) => kind === item.kind) &&
        item.madeAt < clearing.before
    ).length;
    try {
      if (ledger === undefined) throw new Error("No ledger context.");
      await writeOnTheLedger(ledger, {
        type: "operator.vendor_items_cleared",
        adapter: vendor,
        decision: `by_hand:${clearing.kinds.join(".")}`,
        reasonCode: clearing.reason,
        itemCount: toMark,
        target: {
          kind: "vendor_items_before",
          id: new Date(clearing.before).toISOString(),
        },
      });
    } catch {
      throw new RefusedError(
        "This clearing could not be put on the ledger first, so nothing was marked."
      );
    }
    const marked = await jobs.clearedByHand({
      vendor,
      kinds: clearing.kinds,
      before: clearing.before,
    });
    context.print(
      `cleared by hand: ${String(marked)} ${clearing.kinds.join(" and ")} item(s) made before ${new Date(clearing.before).toISOString()} are marked cleared in our record (${clearing.reason}). Nothing was sent to the vendor.`
    );
  }
  const swept = sub === "sweep" ? await jobs.sweep() : undefined;
  const vendor = "elevenlabs";
  const report = await jobs.report(vendor);
  const now = context.now();
  const problem = overdueProblem(vendor, report, now);
  if (options.json) {
    context.print(
      JSON.stringify(
        {
          vendor,
          ...report,
          oldestAgeMs:
            report.oldestMadeAt === undefined
              ? undefined
              : now - report.oldestMadeAt,
          overdueAfterMs,
          swept,
          ok: problem === undefined,
        },
        null,
        2
      )
    );
  } else {
    if (swept !== undefined) {
      context.print(
        swept.ran
          ? `sweep: ${String(swept.tried)} tried, ${String(swept.deleted)} deleted, ${String(swept.absent)} already gone, ${String(swept.failed)} failed, ${String(swept.unsupported)} cannot be deleted by the API`
          : "sweep: did not run, since config/settings.ts has no vendorItems entry to pace it by"
      );
    }
    for (const line of reportLines(vendor, report, now)) context.print(line);
    if (problem !== undefined) context.print(problem);
  }
  if (problem !== undefined) throw new RefusedError("");
}
