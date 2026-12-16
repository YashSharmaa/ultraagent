/**
 * The prompt registry's changes, as both of its doors make them: `pnpm ctl prompt` and the founder
 * forms on the operator console's `/ops/prompts/<id>` (the registry design's D1, step 2; decision
 * PRG118). Each change is held to the pure rules (`core/control-plane/registry/rules.ts`) over the
 * snapshot its caller read, then written by `./registry` with its `prompt_audit` row and its
 * `registry.*` ledger row in one transaction, naming its actor. `app` may not import `scripts`
 * (PRG95), so what `scripts/ctl/prompts.ts` checked before it wrote lives here, word for word, and
 * the two callers differ only in how they read their input and whom they name. The console imports
 * propose, approve, activate and roll back, and nothing else that writes (`tests/ops/read-only.test.ts`);
 * a kill stays the command's.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import {
  approvalIssues,
  proposalIssues,
  servingIssues,
} from "@core/control-plane/registry/rules";
import { parseSeedFile } from "@core/control-plane/registry/seed";
import type { RegistrySnapshot } from "@core/control-plane/registry/snapshot";
import { activeScopePattern } from "@core/control-plane/registry/types";
import type { Seed, VersionRow } from "@core/control-plane/registry/types";
import type { ControlPlaneDatabase } from "./control-plane";
import {
  approvePromptVersion,
  PromptServingMoved,
  proposePromptVersion,
  setPromptActive,
} from "./registry";
import type { RegistryActor } from "./registry";

/** The most a reason may say: a sentence or two on the record, never a document. */
const longestReason = 1000;

/**
 * A change the rules refuse, or a request that names nothing it could change: nothing is written.
 * `usage` is a request that was wrong in itself (no artifact named, a scope that is not one), as
 * against a change the rules refuse.
 */
export class PromptChangeRefused extends Error {
  readonly usage: boolean;

  constructor(message: string, usage = false) {
    super(message);
    this.name = "PromptChangeRefused";
    this.usage = usage;
  }
}

/** The artifact a change names: one with a seed, since an id with none does not exist. */
export function seedOf(
  snapshot: RegistrySnapshot,
  id: string | undefined
): Seed {
  if (!id) {
    throw new PromptChangeRefused(
      "Name an artifact, such as question/signs-as-them.",
      true
    );
  }
  const seed = snapshot.seed(id);
  if (!seed) {
    throw new PromptChangeRefused(
      `${id} has no seed, so it does not exist. pnpm ctl prompt list names every one.`
    );
  }
  return seed;
}

/** One version on record of an artifact. */
function versionOf(
  snapshot: RegistrySnapshot,
  id: string | undefined,
  version: number
) {
  const seed = seedOf(snapshot, id);
  const row = snapshot
    .versionsOf(seed.id)
    .find((candidate) => candidate.version === version);
  if (!row) {
    throw new PromptChangeRefused(
      `${seed.id} has no version ${String(version)} on record.`
    );
  }
  return { seed, row };
}

/** Who makes a change says why, in a few words, and is named. */
function heldToTheRecord(who: RegistryActor) {
  if (who.actor.trim() === "") {
    throw new PromptChangeRefused("A change names who made it.", true);
  }
  if (who.reason.trim() === "") {
    throw new PromptChangeRefused(
      "A change needs a reason, kept on the record with it.",
      true
    );
  }
  if (who.reason.length > longestReason) {
    throw new PromptChangeRefused(
      `A reason is at most ${String(longestReason)} characters.`,
      true
    );
  }
}

/** Everywhere, one population, or one market (the registry design's D5). */
function scopeHeld(scope: string) {
  if (!activeScopePattern.test(scope)) {
    throw new PromptChangeRefused(
      `"${scope}" is not a scope: a market's id, or a population of founder, tester, public or synthetic.`,
      true
    );
  }
  return scope;
}

/** A change waits on a database, which a command run with none does not have. */
function databaseOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema> | undefined) {
  if (!database) {
    throw new PromptChangeRefused(
      'No database is configured. Set DATABASE_URL, or use CONTROL_PLANE_OVERRIDES for an emergency kill: "registry.<id>": "seed".'
    );
  }
  return database;
}

/** Why a version may not serve now, as the snapshot it was read with says. */
function refusedToServe(
  snapshot: RegistrySnapshot,
  seed: Seed,
  row: VersionRow
) {
  const issues = [
    ...servingIssues({
      seed,
      version: { ...row, id: row.artifactId },
      approvals: snapshot.rows.approvals,
      evalPasses: [],
    }),
  ];
  if (snapshot.killedByEnv(seed.id)) {
    issues.push(
      "CONTROL_PLANE_OVERRIDES kills it, so the seed serves whatever is set here."
    );
  }
  return issues;
}

/** A form drawn before what serves moved is refused as any other change the rules refuse. */
async function unlessMoved(work: Promise<void>) {
  try {
    await work;
  } catch (cause) {
    if (cause instanceof PromptServingMoved) {
      throw new PromptChangeRefused(cause.message);
    }
    throw cause;
  }
}

/**
 * A new version, from words written as a seed file is: held to its class, its slots, its promise
 * lines and the turn's room. Returns its number.
 */
export async function proposePromptChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> | undefined,
  who: RegistryActor,
  input: {
    readonly snapshot: RegistrySnapshot;
    readonly id: string | undefined;
    readonly text: string;
  }
) {
  heldToTheRecord(who);
  const seed = seedOf(input.snapshot, input.id);
  const parsed = parseSeedFile(input.text, "candidate");
  if (!parsed.ok) {
    throw new PromptChangeRefused(`Rejected:\n  ${parsed.issues.join("\n  ")}`);
  }
  const candidate = parsed.seed;
  if (candidate.id !== seed.id) {
    throw new PromptChangeRefused(
      `The file is for ${candidate.id}, not ${seed.id}.`
    );
  }
  const issues = proposalIssues({ seed, candidate });
  if (issues.length > 0) {
    throw new PromptChangeRefused(`Rejected:\n  ${issues.join("\n  ")}`);
  }
  const version = await proposePromptVersion(databaseOf(database), who, {
    artifactId: seed.id,
    class: candidate.class,
    body: candidate.body,
    slots: candidate.slots,
    question: candidate.question,
    tool: candidate.tool,
    promise: candidate.promise,
    digest: candidate.digest,
    seedVersion: seed.version,
    seedDigest: seed.digest,
  });
  return {
    id: seed.id,
    version,
    digest: candidate.digest,
    class: candidate.class,
  };
}

/**
 * One founder's approval of one version (the registry design's D3). Approving alone is the
 * proposer's own, with a reason on the record; anyone else's approval is the other founder's.
 */
export async function approvePromptChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> | undefined,
  who: RegistryActor,
  input: {
    readonly snapshot: RegistrySnapshot;
    readonly id: string | undefined;
    readonly version: number;
    readonly solo: boolean;
  }
) {
  heldToTheRecord(who);
  const { seed, row } = versionOf(input.snapshot, input.id, input.version);
  if (input.solo && row.proposedBy !== who.actor) {
    throw new PromptChangeRefused(
      "Rejected: approving alone (--solo) is for the founder who proposed it. Anyone else's approval is the other founder's, with no --solo."
    );
  }
  const mine = {
    artifactId: seed.id,
    version: row.version,
    approvedBy: who.actor,
    solo: input.solo,
    reason: who.reason,
    at: who.now(),
  };
  const issues = approvalIssues({
    artifactClass: row.class,
    proposedBy: row.proposedBy,
    approvals: [mine],
  });
  if (issues.length > 0) {
    throw new PromptChangeRefused(`Rejected: ${issues.join(" ")}`);
  }
  if (seed.measured) {
    throw new PromptChangeRefused(
      `Rejected: ${seed.id} is measured by the ${seed.measured.eval} eval, and no pass is recorded for ${row.digest}. Batch 0 records no registry eval passes yet.`
    );
  }
  await approvePromptVersion(databaseOf(database), who, {
    artifactId: seed.id,
    version: row.version,
    solo: input.solo,
  });
  return { id: seed.id, version: row.version };
}

/**
 * A version serving in one scope from now, if it may serve. `seen` is the label of what served, and
 * of how many changes to it were on record, when the asking form was drawn (`servingStateOf`);
 * given, the change is made only if that is still so (decisions PRG120 and PRG127).
 */
export async function activatePromptChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> | undefined,
  who: RegistryActor,
  input: {
    readonly snapshot: RegistrySnapshot;
    readonly id: string | undefined;
    readonly version: number;
    readonly scope: string;
    readonly seen?: string | undefined;
  }
) {
  heldToTheRecord(who);
  const scope = scopeHeld(input.scope);
  const { seed, row } = versionOf(input.snapshot, input.id, input.version);
  const issues = refusedToServe(input.snapshot, seed, row);
  if (issues.length > 0) {
    throw new PromptChangeRefused(`Rejected:\n  ${issues.join("\n  ")}`);
  }
  await unlessMoved(
    setPromptActive(databaseOf(database), who, {
      action: "activated",
      artifactId: seed.id,
      scope,
      version: row.version,
      expected: input.seen,
    })
  );
  return { id: seed.id, version: row.version, scope };
}

/**
 * Back to the seed in one scope, or to an earlier version that may serve. A safety-class artifact
 * goes back to its seed only. `seen` as for an activation (decision PRG120).
 */
export async function rollBackPromptChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> | undefined,
  who: RegistryActor,
  input: {
    readonly snapshot: RegistrySnapshot;
    readonly id: string | undefined;
    readonly to: number | undefined;
    readonly scope: string;
    readonly seen?: string | undefined;
  }
) {
  heldToTheRecord(who);
  const scope = scopeHeld(input.scope);
  const seed = seedOf(input.snapshot, input.id);
  let version: number | undefined;
  if (input.to !== undefined) {
    if (seed.class === "safety") {
      throw new PromptChangeRefused(
        `${seed.id} is in the safety class: it rolls back to its seed only.`
      );
    }
    const { row } = versionOf(input.snapshot, seed.id, input.to);
    const current = input.snapshot.rows.active.find(
      (active) => active.artifactId === seed.id && active.scope === scope
    );
    if (current?.version !== undefined && row.version >= current.version) {
      throw new PromptChangeRefused(
        `A roll back goes to an earlier version than v${String(current.version)}.`
      );
    }
    const issues = refusedToServe(input.snapshot, seed, row);
    if (issues.length > 0) {
      throw new PromptChangeRefused(`Rejected:\n  ${issues.join("\n  ")}`);
    }
    ({ version } = row);
  }
  await unlessMoved(
    setPromptActive(databaseOf(database), who, {
      action: "rolled_back",
      artifactId: seed.id,
      scope,
      version,
      expected: input.seen,
    })
  );
  return { id: seed.id, version, scope };
}

/** The seed everywhere, held over every scope until a founder activates at `all` again. */
export async function killPromptChange<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema> | undefined,
  who: RegistryActor,
  input: {
    readonly snapshot: RegistrySnapshot;
    readonly id: string | undefined;
  }
) {
  heldToTheRecord(who);
  const seed = seedOf(input.snapshot, input.id);
  await setPromptActive(databaseOf(database), who, {
    action: "killed",
    artifactId: seed.id,
    scope: "all",
    version: undefined,
  });
  return { id: seed.id };
}
