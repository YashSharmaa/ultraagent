/**
 * The ledger's own jobs, the same whoever runs them: a schedule under `eve start`, a host's
 * own scheduler through `POST /internal/ledger/:job`, or an operator through `pnpm ctl`. Each
 * says what it did on the ledger itself and in the metrics, so a job that stopped running
 * shows up as an alert and not as a silence.
 */
import { createHash } from "node:crypto";
import { costs } from "@config/costs";
import {
  deploymentEvents,
  deploymentFactKey,
  deploymentFactTypes,
} from "@core/audit/deployment";
import { verifyErrorCodes, verifyErrorsRule } from "@core/audit/chain";
import { priceReviewDaysLeft } from "@core/control-plane/costs";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { chainCandidates } from "@core/control-plane/decide";
import { llmRouteSchema } from "@core/control-plane/types";
import type { DataHandling, PortId } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type { TelemetryFields } from "@core/ports/telemetry";
import { errorTagOf, modelCode } from "@core/telemetry/sanitize";
import type { AuditKeyring } from "@db/services/audit/keys";
import type { LedgerQueries } from "@db/services/audit/jobs";
import { priceBooks } from "./prices";
import { longerTracesOf, runRetentionSchedule } from "./retention-schedule";
import type { SessionEnder } from "./retention-schedule";
import type { Composition } from "./stack";

/** A nightly run reads this many of the newest checkpoints' copies. `pnpm ctl` reads them all. */
const nightlyCheckpointReads = 1000;
const deploymentCtlMs = 120_000;
const msPerDay = 24 * 60 * 60 * 1000;

function jobCtl(): Ctl {
  return {
    market: "deployment",
    signal: AbortSignal.timeout(deploymentCtlMs),
  };
}

const servingStatuses: ReadonlySet<string> = new Set([
  "internal",
  "beta",
  "live",
]);

export function createLedgerJobs(input: {
  readonly queries: LedgerQueries;
  readonly composition: Composition;
  readonly keyring: AuditKeyring | undefined;
  readonly production: boolean;
  readonly now: () => number;
  readonly declarations: readonly {
    readonly handling: DataHandling;
    readonly port: PortId;
  }[];
}) {
  const { queries, composition, keyring, now, production } = input;
  const { ledger, telemetry } = composition;

  const job = async <T>(
    name: "audit.checkpoint" | "retention.purge",
    work: () => Promise<T>,
    attributes: (result: T) => TelemetryFields
  ) => {
    const traceId = telemetry.newTraceId();
    const startedAt = now();
    try {
      const result = await work();
      telemetry.span({
        traceId,
        name,
        startedAt,
        durationMs: now() - startedAt,
        outcome: "ok",
        attributes: attributes(result),
      });
      return result;
    } catch (cause) {
      telemetry.span({
        traceId,
        name,
        startedAt,
        durationMs: now() - startedAt,
        outcome: "failed",
        errorTag: errorTagOf(cause),
      });
      throw cause;
    }
  };

  /**
   * Somebody has to pick this up, so it goes where open incidents are read. One that is still
   * open says it already, and a failure to open one must not hide what verify found.
   */
  const openVerifyIncident = async (codes: readonly string[]) => {
    try {
      // Every error it found, never the first alone (decision OPH3): on the founders' cell the
      // first, `checkpoint_broken_link`, hid `anchor_unavailable` behind it for a week.
      const incident = await queries.openIncidentOnce({
        summary: `Audit ledger verify failed: ${codes.join(", ")}. See pnpm ctl audit verify.`,
        noticedAt: new Date(now()),
        names: codes,
      });
      if (!incident) return;
      await ledger.record({
        type: "incident.opened",
        actor: { kind: "system" },
        reasonCode: codes[0],
        target: { kind: "incident", id: incident.id },
      });
    } catch (cause) {
      console.error(`[audit] could not open an incident: ${errorTagOf(cause)}`);
    }
  };

  /**
   * How long the checkpoints have gone without a copy outside: the age of the oldest one after the
   * last one sent, never 0 (decision OPH4). A 0 read as a checkpoint signed this minute, so the
   * founders' cell looked fresh for a week while nothing outside held any of it. Nothing is written
   * if that cannot be read, which says less than a number that is wrong.
   */
  const unanchoredAge = async () => {
    try {
      const { unsent } = await queries.anchorStanding();
      if (unsent) {
        telemetry.metric(
          "audit.checkpoint_age_seconds",
          Math.max(1, (now() - unsent.since.getTime()) / 1000),
          { outcome: "unanchored" }
        );
      } else {
        // Another process sent it in the meantime.
        telemetry.metric("audit.checkpoint_age_seconds", 0, {
          outcome: "anchored",
        });
      }
    } catch (cause) {
      console.error(
        `[audit] could not read which checkpoints have no copy outside: ${errorTagOf(cause)}`
      );
    }
  };

  return {
    /** Signs the chain heads that moved, and sends a copy somewhere nobody here can rewrite. */
    async checkpoint() {
      if (!keyring) throw new Error("The ledger's keys are not available.");
      const { plane } = await composition.source.effective();
      const anchor = await composition.anchor();
      const written = await job(
        "audit.checkpoint",
        () =>
          queries.writeCheckpoint({
            keyring,
            anchor,
            cell: plane.cell.id,
            now,
            ctl: jobCtl(),
          }),
        (result) => ({
          row_count: result.chainsChanged,
          adapter: anchor?.adapter,
        })
      );
      // Copies of earlier checkpoints that went with this run (decision OPH30): each one's row says
      // when it went, and this says, once, that they went late.
      if (written.sentLate) {
        const { fromSeq, toSeq, count } = written.sentLate;
        console.error(
          `[audit] sent ${String(count)} copies late, for checkpoints ${String(fromSeq)} to ${String(toSeq)}, to ${anchor?.adapter ?? "-"}`
        );
      }
      if (written.anchored) {
        telemetry.metric("audit.checkpoint_age_seconds", 0, {
          outcome: "anchored",
        });
      } else {
        await unanchoredAge();
        // Someone has to know: a checkpoint nobody outside holds proves very little.
        console.error(
          `[audit] checkpoint ${String(written.seq)} has no copy outside: ${written.anchorFailure ?? "no anchor can serve this deployment"}`
        );
      }
      return written;
    },

    /** Everything, against the copies outside. A failure opens one incident, and is loud. */
    async verify(options: { readonly lastCheckpoints?: number } = {}) {
      const { plane } = await composition.source.effective();
      const anchor = await composition.anchor();
      const result = await queries.verifyLedger({
        keyring,
        anchor: anchor?.port,
        cell: plane.cell.id,
        now: now(),
        ctl: jobCtl(),
        lastCheckpoints: options.lastCheckpoints ?? nightlyCheckpointReads,
        production,
      });
      // What failed it, never a warning listed ahead of it (DOP1): on a development cell the
      // first finding is often `anchor_unavailable` or `writer_owns_table`, which fail nothing,
      // and a summary keyed on whichever came first opened a second incident for one cause. The
      // row names every error in its rule (OPH3), for the console to say.
      const errors = verifyErrorCodes(result.findings);
      const failedOn = errors[0] ?? result.findings[0]?.code;
      await ledger.record({
        type: result.ok ? "audit.verify_ran" : "audit.verify_failed",
        actor: { kind: "system" },
        itemCount: result.rows,
        reasonCode: failedOn,
        rule: result.ok ? undefined : verifyErrorsRule(errors),
      });
      if (!result.ok) {
        telemetry.metric("audit.verify_failures", 1);
        for (const finding of result.findings) {
          if (finding.severity === "error") {
            console.error(
              `[audit] verify failed: ${finding.code} chain=${finding.chainId ?? "-"} seq=${String(finding.seq ?? "-")} checkpoint=${String(finding.checkpoint ?? "-")}`
            );
          }
        }
        await openVerifyIncident(errors.length > 0 ? errors : ["unknown"]);
      }
      const age = await queries.newestCheckpointAgeSeconds(now());
      if (age !== undefined) {
        telemetry.metric("audit.checkpoint_age_seconds", age);
      }
      return result;
    },

    /**
     * Everything past its time, in one place, and whatever a hold says stays. A hold on
     * everything stops all of it. A server's own run can end a session as it goes, and an
     * operator's has no session to reach, so it deletes the rows.
     */
    async retention(
      options: {
        readonly endSession?: SessionEnder | undefined;
        readonly deleteBrowserImages?:
          | ((paths: readonly string[]) => Promise<void>)
          | undefined;
        readonly heldAttachmentPrefixes?:
          | (() => Promise<readonly string[]>)
          | undefined;
      } = {}
    ) {
      const { plane, policyVersion } = await composition.world();
      const report = await job(
        "retention.purge",
        async () => {
          const ledgerSide = await queries.purgeExpiredRecords(
            now(),
            longerTracesOf(plane, now())
          );
          if (ledgerSide.stopped) return ledgerSide;
          const { purged } = await runRetentionSchedule({
            plane,
            policyVersion,
            queries: queries.retention,
            composition,
            ledger,
            keyring,
            now,
            endSession: options.endSession,
            deleteBrowserImages: options.deleteBrowserImages,
            heldAttachmentPrefixes: options.heldAttachmentPrefixes,
          });
          return { ...ledgerSide, purged: { ...ledgerSide.purged, ...purged } };
        },
        (result) => ({
          row_count: Object.values(result.purged).reduce(
            (sum, count) => sum + count,
            0
          ),
        })
      );
      for (const [name, count] of Object.entries(report.purged)) {
        telemetry.metric("retention.purged_rows", count, { class: name });
      }
      for (const [name, count] of Object.entries(report.overdue)) {
        telemetry.metric("retention.overdue_rows", count, { class: name });
      }
      await ledger.record({
        type: "retention.purge_ran",
        actor: { kind: "system" },
        itemCount: Object.values(report.purged).reduce(
          (sum, count) => sum + count,
          0
        ),
      });
      for (const row of await queries.retention.countOpenRightsRequests()) {
        const labels = { kind: row.kind, market: row.market };
        telemetry.metric("rights.open", Number(row.open), labels);
        telemetry.metric(
          "rights.age_days",
          Math.floor((now() - Date.parse(row.oldest)) / msPerDay),
          labels
        );
      }
      return report;
    },

    /** Once per process as it starts. Each fact goes in once, however many restarts. */
    async recordDeploymentFacts(promptVersion: string | undefined) {
      try {
        const world = await composition.world();
        const { plane, policyVersion } = world;
        const routes = Object.entries(plane.markets).flatMap(
          ([market, config]) =>
            // Most markets serve nobody and run no model, and a row each would be thousands.
            !servingStatuses.has(config.status) ||
            (config.devOnly && production)
              ? []
              : chainCandidates(plane, market, "llm").flatMap(({ adapter }) =>
                  llmRouteSchema.options.map((route) => ({
                    market,
                    adapter,
                    route,
                    model: modelCode(
                      effectiveLlmRoute(plane, market, adapter, route).model
                    ),
                  }))
                )
        );
        // What is already recorded, so a change back to an earlier value is a row (cold audit 93).
        // A read that fails keys each fact by its value alone, as before, and says so.
        const previous = await queries
          .newestSystemFacts(deploymentFactTypes)
          .then(
            (rows) => new Map(rows.map((row) => [deploymentFactKey(row), row])),
            (cause: unknown) => {
              console.error(
                `[audit] could not read what is recorded already: ${errorTagOf(cause)}`
              );
              return undefined;
            }
          );
        const events = deploymentEvents({
          plane,
          policyVersion,
          promptVersion,
          previous,
          declarations: input.declarations.map(({ handling }) => ({
            handling,
            digest: createHash("sha256")
              .update(JSON.stringify(handling))
              .digest("hex")
              .slice(0, 16),
          })),
          routes,
          now: now(),
        });
        /* oxlint-disable eslint/no-await-in-loop -- One system chain, in order. */
        for (const event of events) await ledger.record(event);
        /* oxlint-enable eslint/no-await-in-loop */
        const dayMs = 24 * 60 * 60 * 1000;
        for (const { handling } of input.declarations) {
          telemetry.metric(
            "declaration.review_days_left",
            Math.floor(
              (Date.parse(`${handling.reviewBy}T23:59:59Z`) - now()) / dayMs
            ),
            { adapter: handling.adapterId }
          );
        }
        // Each price table's own date beside it (OV7): AL15 and the doctor read this one series.
        for (const [adapter, book] of Object.entries(priceBooks)) {
          telemetry.metric(
            "price.review_days_left",
            priceReviewDaysLeft(book, costs.priceReviewDays, now()),
            { adapter }
          );
        }
        for (const [id, attestation] of Object.entries(plane.attestations)) {
          telemetry.metric(
            "attestation.days_left",
            90 -
              Math.floor(
                (now() - Date.parse(`${attestation.at}T00:00:00Z`)) / dayMs
              ),
            { id }
          );
        }
      } catch (cause) {
        console.error(
          `[audit] could not record what is running: ${errorTagOf(cause)}`
        );
      }
    },
  };
}
