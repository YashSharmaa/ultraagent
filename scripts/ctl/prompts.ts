/**
 * `pnpm ctl prompt` (design 6, step 1; the registry design's D1): the prompt registry's commands.
 * `list`, `show` and `diff` read; `propose`, `approve`, `activate`, `rollback` and `kill` each write
 * one change, its `prompt_audit` row and its `registry.*` ledger row in one transaction, after the
 * pure rules (`core/control-plane/registry/rules.ts`) pass. The changes themselves are
 * `db/services/registry-change.ts`'s, the same functions the operator console's founder forms call
 * on `/ops/prompts/<id>` (D1, step 2; decision PRG118); this file reads the command's words and
 * names its actor, as every `ctl` command names it, which may not be a founder's console name
 * (PRG119). The console offers no kill: that stays here.
 */
import { readFileSync } from "node:fs";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { diffText, lineDiff } from "@core/control-plane/registry/diff";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import {
  heldTextsOf,
  lockedSentencesOf,
} from "@core/control-plane/registry/sentences";
import { buildSnapshot } from "@core/control-plane/registry/snapshot";
import type { RegistrySnapshot } from "@core/control-plane/registry/snapshot";
import { activeScopePattern } from "@core/control-plane/registry/types";
import type { ArtifactWords, Seed } from "@core/control-plane/registry/types";
import { readAuditKeyring } from "@db/services/audit/keys";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import type { RegistryActor } from "@db/services/registry";
import {
  activatePromptChange,
  approvePromptChange,
  killPromptChange,
  PromptChangeRefused,
  proposePromptChange,
  rollBackPromptChange,
  seedOf as changeSeedOf,
} from "@db/services/registry-change";
import { listPromptAudit, readRegistryRows } from "@db/services/registry-read";
import { promptSeeds } from "@config/prompts/seeds";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

export const promptUsage = `  prompt list [--json]              Every artifact: kind, class, seed, what serves where
  prompt show <id>                  One artifact's versions, approvals, audit and the next commands
  prompt diff <id> [a] [b]          Two wordings, a and b each seed, active or a version (seed, newest)
  prompt propose <id> --file <md> --reason "..."
                                    A new version, written as a seed file is. Held to its class,
                                    its slots, its promise lines and the turn's room
  prompt approve <id>@<v> --reason "..." [--solo]
                                    Tunable: any founder. Behaviour: the other founder, or --solo
  prompt activate <id>@<v> [--market <id> | --population <p>] --reason "..."
  prompt rollback <id> [--to <v>] [--market <id> | --population <p>] --reason "..."
                                    Back to the seed, or to an earlier version that may serve
  prompt kill <id> --reason "..."   The seed everywhere, held over every scope`;

export interface PromptContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly actor: string;
  readonly production: boolean;
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly readEnv: (name: string) => string | undefined;
  readonly print: (line: string) => void;
  readonly now: () => number;
}

export interface PromptOptions {
  readonly file?: string | undefined;
  readonly reason?: string | undefined;
  readonly solo?: boolean | undefined;
  readonly to?: string | undefined;
  readonly market?: string | undefined;
  readonly population?: string | undefined;
  readonly json?: boolean | undefined;
}

/** The shared change's refusal as the command's: a wrong command exits 2, a refused change 1. */
function asCommand(cause: unknown): never {
  if (cause instanceof PromptChangeRefused) {
    throw cause.usage
      ? new UsageError(cause.message)
      : new RefusedError(cause.message);
  }
  throw cause;
}

/** A change through the shared rules: refused as the command's, a database failure as before. */
async function changed<T>(work: Promise<T>) {
  return refusedIfUnreachable(work.catch(asCommand));
}

async function snapshotOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: PromptContext<TQuery, TSchema>) {
  const rows = context.database
    ? await refusedIfUnreachable(readRegistryRows(context.database))
    : { versions: [], approvals: [], active: [] };
  return buildSnapshot({
    seeds: promptSeeds,
    rows,
    kills: registryKillsOf(context.readEnv("CONTROL_PLANE_OVERRIDES")),
  });
}

function seedOf(snapshot: RegistrySnapshot, id: string | undefined): Seed {
  try {
    return changeSeedOf(snapshot, id);
  } catch (cause) {
    return asCommand(cause);
  }
}

/** `<id>@<version>`, as `approve` and `activate` take it. */
function versionRef(ref: string | undefined) {
  const match = /^(.+)@(\d+)$/u.exec(ref ?? "");
  if (!match?.[1] || !match[2]) {
    throw new UsageError(
      "Name a version as <id>@<version>, such as question/signs-as-them@2."
    );
  }
  return { id: match[1], version: Number(match[2]) };
}

function requireReason(reason: string | undefined) {
  if (!reason?.trim()) throw new UsageError("--reason is required.");
  return reason.trim();
}

function scopeOf(options: PromptOptions) {
  if (options.market && options.population) {
    throw new UsageError("One scope at a time: --market or --population.");
  }
  const scope = options.market
    ? `market:${options.market.trim()}`
    : options.population
      ? `population:${options.population.trim()}`
      : "all";
  if (!activeScopePattern.test(scope)) {
    throw new UsageError(
      `"${scope}" is not a scope: a market's id, or a population of founder, tester, public or synthetic.`
    );
  }
  return scope;
}

function actorOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: PromptContext<TQuery, TSchema>, reason: string): RegistryActor {
  // A founder's console name is the console's own, so the two-person rule can tell the two kinds
  // apart (decision PRG119): a command names its operator some other way.
  if (context.actor.startsWith("founder:")) {
    throw new RefusedError(
      "CTL_ACTOR may not be a founder's console name (founder:...): the two-person rule tells a command's name from the console's by it. Name yourself another way."
    );
  }
  return {
    actor: context.actor,
    reason,
    keyring: readAuditKeyring(context.readEnv, context.production).keyring,
    now: context.now,
  };
}

/** Where each scope stands for one artifact, as one line. */
function servingLine(snapshot: RegistrySnapshot, seed: Seed) {
  if (snapshot.killedByEnv(seed.id))
    return "killed by CONTROL_PLANE_OVERRIDES: the seed everywhere";
  const rows = snapshot.rows.active.filter((row) => row.artifactId === seed.id);
  if (rows.length === 0) return "the seed everywhere";
  return rows
    .toSorted((left, right) => left.scope.localeCompare(right.scope))
    .map((row) => {
      if (row.killed) return `${row.scope}: killed, the seed`;
      if (row.version === undefined) return `${row.scope}: the seed`;
      const serves = snapshot.servable(seed.id, row.version);
      return `${row.scope}: v${String(row.version)}${serves ? "" : " (refused, the seed serves)"}`;
    })
    .join("; ");
}

function runList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  json: boolean
) {
  const lines = snapshot.seeds.map((seed) => ({
    id: seed.id,
    kind: seed.kind,
    class: seed.class,
    seed: seed.version,
    digest: seed.digest,
    versions: snapshot.versionsOf(seed.id).length,
    serving: servingLine(snapshot, seed),
  }));
  if (json) {
    context.print(JSON.stringify(lines, null, 2));
    return;
  }
  for (const line of lines) {
    context.print(
      `${line.id}  ${line.kind}, ${line.class}, seed v${String(line.seed)} ${line.digest}, ${String(line.versions)} on record: ${line.serving}`
    );
  }
  for (const issue of snapshot.issues) context.print(`warning: ${issue}`);
}

async function runShow<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  id: string | undefined
) {
  const seed = seedOf(snapshot, id);
  context.print(
    `${seed.id}: ${seed.kind}, class ${seed.class}, owner ${seed.owner.person} (${seed.owner.code})`
  );
  context.print(
    `seed v${String(seed.version)} ${seed.digest}${seed.measured ? `, measured by ${seed.measured.eval}` : ""}`
  );
  context.print(`serving: ${servingLine(snapshot, seed)}`);
  for (const line of seed.promise) context.print(`promise: ${line}`);
  const locked = lockedSentencesOf(seed);
  if (locked.length > 0) {
    context.print(
      `locked: ${String(locked.length)} sentences, every one the seed does not mark tunable (PRG53); a row may change none of them`
    );
  }
  for (const version of snapshot.versionsOf(seed.id)) {
    const approvals = snapshot.rows.approvals.filter(
      (approval) =>
        approval.artifactId === seed.id && approval.version === version.version
    );
    context.print(
      `v${String(version.version)} ${version.digest} by ${version.proposedBy}, against seed v${String(version.seedVersion)} ${version.seedDigest}: ${version.reason}. Approved by ${
        approvals
          .map(
            (approval) =>
              `${approval.approvedBy}${approval.solo ? " (solo)" : ""}`
          )
          .join(", ") || "nobody"
      }. ${snapshot.servable(seed.id, version.version) ? "May serve." : "May not serve yet."}`
    );
  }
  if (context.database) {
    const audit = await refusedIfUnreachable(
      listPromptAudit(context.database, seed.id)
    );
    for (const row of audit.slice(0, 20)) {
      context.print(
        `${row.createdAt.toISOString()} ${row.actor} ${row.action}${row.version === null ? "" : ` v${String(row.version)}`}${row.scope === null ? "" : ` at ${row.scope}`}: ${row.reason}`
      );
    }
  }
  context.print(
    `next: pnpm ctl prompt propose ${seed.id} --file <md> --reason "..."`
  );
}

function wordsAt(
  snapshot: RegistrySnapshot,
  seed: Seed,
  which: string | undefined,
  fallback: "seed" | "newest"
): ArtifactWords {
  const chosen = which ?? fallback;
  if (chosen === "seed") return seed;
  if (chosen === "active") return snapshot.view().artifact(seed.id).words;
  const versions = snapshot.versionsOf(seed.id);
  if (chosen === "newest") return versions.at(-1) ?? seed;
  const number = Number(chosen.replace(/^v/u, ""));
  const row = versions.find((version) => version.version === number);
  if (!row)
    throw new RefusedError(`${seed.id} has no version ${chosen} on record.`);
  return row;
}

/** Every text of an artifact, one block, so a diff shows a question's yes and no lines too. */
function textOf(words: ArtifactWords) {
  const { question } = words;
  const lines = [words.body];
  if (question?.kind === "predicate") {
    if (question.whenTrue) lines.push(`when true: ${question.whenTrue}`);
    if (question.whenFalse) lines.push(`when false: ${question.whenFalse}`);
  } else if (question?.kind === "choice") {
    for (const option of question.options)
      lines.push(`${option.value}: ${option.description ?? ""}`);
  } else if (question?.kind === "score") {
    for (const level of question.levels) lines.push(`level: ${level}`);
  }
  return lines.join("\n");
}

function runDiff<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  id: string | undefined,
  a: string | undefined,
  b: string | undefined
) {
  const seed = seedOf(snapshot, id);
  const before = wordsAt(snapshot, seed, a, "seed");
  const after = wordsAt(snapshot, seed, b, "newest");
  context.print(
    diffText(lineDiff(textOf(before), textOf(after), heldTextsOf(seed)))
  );
}

async function runPropose<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  id: string | undefined,
  options: PromptOptions
) {
  const reason = requireReason(options.reason);
  const seed = seedOf(snapshot, id);
  if (!options.file)
    throw new UsageError(
      "propose needs --file <md>, written as a seed file is."
    );
  let text: string;
  try {
    text = readFileSync(options.file, "utf8");
  } catch {
    throw new RefusedError(`Could not read ${options.file}.`);
  }
  const proposed = await changed(
    proposePromptChange(context.database, actorOf(context, reason), {
      snapshot,
      id: seed.id,
      text,
    })
  );
  context.print(
    `${proposed.id}@${String(proposed.version)} proposed (${proposed.digest}), class ${proposed.class}.`
  );
  context.print(
    `next: pnpm ctl prompt approve ${proposed.id}@${String(proposed.version)} --reason "..."`
  );
}

async function runApprove<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  ref: string | undefined,
  options: PromptOptions
) {
  const reason = requireReason(options.reason);
  const { id, version } = versionRef(ref);
  const solo = options.solo === true;
  const approved = await changed(
    approvePromptChange(context.database, actorOf(context, reason), {
      snapshot,
      id,
      version,
      solo,
    })
  );
  context.print(
    `${approved.id}@${String(approved.version)} approved by ${context.actor}${solo ? ", alone, on the record" : ""}.`
  );
  context.print(
    `next: pnpm ctl prompt activate ${approved.id}@${String(approved.version)} [--population founder] --reason "..."`
  );
}

async function runActivate<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  ref: string | undefined,
  options: PromptOptions
) {
  const reason = requireReason(options.reason);
  const scope = scopeOf(options);
  const { id, version } = versionRef(ref);
  const activated = await changed(
    activatePromptChange(context.database, actorOf(context, reason), {
      snapshot,
      id,
      version,
      scope,
    })
  );
  context.print(
    `${activated.id}@${String(activated.version)} serves at ${scope} within 5 seconds.`
  );
  context.print(
    `back: pnpm ctl prompt rollback ${activated.id}${scope === "all" ? "" : ` --${scope.replace(":", " ")}`} --reason "..."`
  );
}

async function runRollback<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  id: string | undefined,
  options: PromptOptions
) {
  const reason = requireReason(options.reason);
  const scope = scopeOf(options);
  const seed = seedOf(snapshot, id);
  const to =
    options.to === undefined || options.to === "seed"
      ? undefined
      : versionRef(`${seed.id}@${options.to.replace(/^v/u, "")}`).version;
  const back = await changed(
    rollBackPromptChange(context.database, actorOf(context, reason), {
      snapshot,
      id: seed.id,
      to,
      scope,
    })
  );
  context.print(
    `${back.id} serves ${back.version === undefined ? "its seed" : `v${String(back.version)}`} at ${scope} within 5 seconds.`
  );
}

async function runKill<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  snapshot: RegistrySnapshot,
  id: string | undefined,
  options: PromptOptions
) {
  const reason = requireReason(options.reason);
  const seed = seedOf(snapshot, id);
  const killed = await changed(
    killPromptChange(context.database, actorOf(context, reason), {
      snapshot,
      id: seed.id,
    })
  );
  context.print(
    `${killed.id} is killed: its seed serves everywhere within 5 seconds, until a founder activates at all again.`
  );
}

export async function runPrompt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: PromptContext<TQuery, TSchema>,
  sub: string | undefined,
  args: {
    readonly first?: string | undefined;
    readonly second?: string | undefined;
    readonly third?: string | undefined;
  },
  options: PromptOptions
) {
  const snapshot = await snapshotOf(context);
  switch (sub) {
    case "list":
    case undefined:
      runList(context, snapshot, options.json === true);
      return;
    case "show":
      await runShow(context, snapshot, args.first);
      return;
    case "diff":
      runDiff(context, snapshot, args.first, args.second, args.third);
      return;
    case "propose":
      await runPropose(context, snapshot, args.first, options);
      return;
    case "approve":
      await runApprove(context, snapshot, args.first, options);
      return;
    case "activate":
      await runActivate(context, snapshot, args.first, options);
      return;
    case "rollback":
      await runRollback(context, snapshot, args.first, options);
      return;
    case "kill":
      await runKill(context, snapshot, args.first, options);
      return;
    default:
      throw new UsageError(`Unknown prompt command "${sub}".`);
  }
}
