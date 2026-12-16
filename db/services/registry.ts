/**
 * The prompt registry's writes (design 4, batch 0): the five changes (propose, approve, activate,
 * roll back and kill) and the record of a version set. Its reads are `./registry-read`'s (PRG13).
 * Each change runs in one transaction with its `prompt_audit` row and its row on the hash-chained
 * ledger (`registry.*`), so a change is never on record without its audit, nor the reverse. The
 * rules a change must pass are pure (`core/control-plane/registry/rules.ts`); `./registry-change`
 * asks them first, for `pnpm ctl prompt` and the operator console's founder forms alike (PRG118),
 * and the snapshot asks them again of every row it reads. No console file imports this module.
 */
import { desc, eq, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { AuditEventType } from "@core/audit/events";
import { servingStateOf } from "@core/control-plane/registry/digest";
import type {
  ArtifactWords,
  VersionRow,
} from "@core/control-plane/registry/types";
import {
  promptActive,
  promptApprovals,
  promptAudit,
  promptSets,
  promptVersions,
} from "../schema/registry";
import { appendAuditEvent } from "./audit/ledger";
import type { AuditDatabase } from "./audit/ledger";
import type { AuditKeyring } from "./audit/keys";
import type { ControlPlaneDatabase } from "./control-plane";
import { servingChangesOf } from "./registry-read";
import type { servingActions } from "./registry-read";

/** One writer at a time, so two founders cannot race a version number or an activation. */
const registryLockKey = 7_201_115;

/**
 * What serves for an artifact moved after the form that asked for a change was drawn (decision
 * PRG120): the change is refused under the writers' lock, and nothing is written.
 */
export class PromptServingMoved extends Error {
  constructor() {
    super(
      "What serves for it changed after this page was drawn, so nothing was changed. Look at it again, then choose."
    );
    this.name = "PromptServingMoved";
  }
}

/** Who made a change, and how the ledger is keyed. */
export interface RegistryActor {
  readonly actor: string;
  readonly reason: string;
  readonly keyring: AuditKeyring | undefined;
  readonly now: () => number;
}

type Action = (typeof promptAudit.action.enumValues)[number];

const ledgerTypeOf: Readonly<Record<Action, AuditEventType>> = {
  proposed: "registry.proposed",
  approved: "registry.approved",
  activated: "registry.activated",
  rolled_back: "registry.rolled_back",
  killed: "registry.killed",
};

/** The id as a ledger code: the ledger's codes have no slash. */
function ledgerCodeOfArtifact(id: string) {
  return id.replace("/", ":");
}

/** The change's audit row and its ledger row, inside the change's own transaction. */
async function audited<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  transaction: ControlPlaneDatabase<TQuery, TSchema> &
    AuditDatabase<TQuery, TSchema>,
  who: RegistryActor,
  change: {
    readonly action: Action;
    readonly artifactId: string;
    readonly version?: number | undefined;
    readonly scope?: string | undefined;
  }
) {
  await transaction.insert(promptAudit).values({
    actor: who.actor,
    action: change.action,
    artifactId: change.artifactId,
    version: change.version ?? null,
    scope: change.scope ?? null,
    reason: who.reason,
  });
  await appendAuditEvent(
    transaction,
    {
      type: ledgerTypeOf[change.action],
      actor: {
        kind: "operator",
        id: who.keyring ? who.actor : undefined,
      },
      rule: ledgerCodeOfArtifact(change.artifactId),
      decision: change.scope,
      itemCount: change.version,
    },
    { keyring: who.keyring, now: who.now }
  );
}

/**
 * A new version, numbered after the seed and every version before it. Returns its number. It keeps
 * the deployed seed's number and digest it was written against, so a deploy retires it whatever
 * its number.
 */
export async function proposePromptVersion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> &
    AuditDatabase<TQuery, TSchema>,
  who: RegistryActor,
  proposal: ArtifactWords &
    Pick<VersionRow, "class" | "digest" | "seedVersion" | "seedDigest"> & {
      readonly artifactId: string;
    }
) {
  return database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${registryLockKey})`
    );
    const [latest] = await transaction
      .select({ version: promptVersions.version })
      .from(promptVersions)
      .where(eq(promptVersions.artifactId, proposal.artifactId))
      .orderBy(desc(promptVersions.version))
      .limit(1);
    const version = Math.max(latest?.version ?? 0, proposal.seedVersion) + 1;
    await transaction.insert(promptVersions).values({
      artifactId: proposal.artifactId,
      version,
      body: proposal.body,
      slots: proposal.slots,
      question: proposal.question ?? null,
      tool: proposal.tool ?? null,
      promise: proposal.promise,
      class: proposal.class,
      digest: proposal.digest,
      seedVersion: proposal.seedVersion,
      seedDigest: proposal.seedDigest,
      proposedBy: who.actor,
      reason: who.reason,
    });
    await audited(transaction, who, {
      action: "proposed",
      artifactId: proposal.artifactId,
      version,
    });
    return version;
  });
}

export async function approvePromptVersion<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> &
    AuditDatabase<TQuery, TSchema>,
  who: RegistryActor,
  approval: {
    readonly artifactId: string;
    readonly version: number;
    readonly solo: boolean;
  }
) {
  await database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${registryLockKey})`
    );
    await transaction
      .insert(promptApprovals)
      .values({
        artifactId: approval.artifactId,
        version: approval.version,
        approvedBy: who.actor,
        solo: approval.solo,
        reason: who.reason,
      })
      .onConflictDoUpdate({
        target: [
          promptApprovals.artifactId,
          promptApprovals.version,
          promptApprovals.approvedBy,
        ],
        set: {
          solo: approval.solo,
          reason: who.reason,
          at: new Date(who.now()),
        },
      });
    await audited(transaction, who, {
      action: "approved",
      artifactId: approval.artifactId,
      version: approval.version,
    });
  });
}

/**
 * What serves in one scope from now: a version, or the seed. A kill is the seed at `all`, held over
 * every narrower scope; activating at `all` again lifts it. With `expected`, the label of what
 * served, and of how many changes to it were on record, when the asking form was drawn
 * (`servingStateOf`), the change is made only if that is still so, both read under the lock
 * (decisions PRG120 and PRG127). Every change here writes its audit row under that lock, so the
 * count read there is exact, and any change since the form was drawn moves it.
 */
export async function setPromptActive<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> &
    AuditDatabase<TQuery, TSchema>,
  who: RegistryActor,
  change: {
    readonly action: (typeof servingActions)[number];
    readonly artifactId: string;
    readonly scope: string;
    readonly version: number | undefined;
    readonly expected?: string | undefined;
  }
) {
  await database.transaction(async (transaction) => {
    await transaction.execute(
      sql`SELECT pg_advisory_xact_lock(${registryLockKey})`
    );
    if (change.expected !== undefined) {
      const serving = await transaction
        .select({
          artifactId: promptActive.artifactId,
          scope: promptActive.scope,
          mode: promptActive.mode,
          version: promptActive.version,
          killed: promptActive.killed,
        })
        .from(promptActive)
        .where(eq(promptActive.artifactId, change.artifactId));
      const changes = await servingChangesOf(transaction, change.artifactId);
      const now = servingStateOf(serving, change.artifactId, changes);
      if (now !== change.expected) throw new PromptServingMoved();
    }
    const values = {
      mode:
        change.version === undefined ? ("seed" as const) : ("version" as const),
      version: change.version ?? null,
      killed: change.action === "killed",
      updatedBy: who.actor,
      reason: who.reason,
      updatedAt: new Date(who.now()),
    };
    await transaction
      .insert(promptActive)
      .values({ artifactId: change.artifactId, scope: change.scope, ...values })
      .onConflictDoUpdate({
        target: [promptActive.artifactId, promptActive.scope],
        set: values,
      });
    await audited(transaction, who, {
      action: change.action,
      artifactId: change.artifactId,
      scope: change.scope,
      version: change.version,
    });
  });
}

/** Once per set: what a version set code stands for. A set already on record is left as it is. */
export async function recordPromptSet<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  set: string,
  members: readonly string[]
) {
  await database
    .insert(promptSets)
    .values({ set, members: [...members] })
    .onConflictDoNothing();
}
