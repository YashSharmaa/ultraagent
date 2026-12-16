/**
 * `pnpm ctl vault reseal`: the second half of rotating the vault's key. Set the new key as
 * SECRET_ENCRYPTION_KEY and the old one as SECRET_ENCRYPTION_KEY_PREVIOUS, run this, then destroy
 * the old key once nothing it names as not covered still needs it. It seals vault items, pay
 * details, connections, code projects' keys and the fields kept sealed at rest again, and prints
 * counts and never a value.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { isAuditCode } from "@core/audit/events";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import { fieldKeysOf } from "@db/sealing/cipher";
import { secretEncryptionKeySchema } from "@shared/environment/secret-key";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";
import { writeOnTheLedger } from "./ledger";
import type { LedgerContext } from "./ledger";

export async function runVaultReseal<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: {
  readonly readEnv: (name: string) => string | undefined;
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly print: (line: string) => void;
}) {
  if (!context.database) {
    throw new RefusedError(
      "The vault is in the database, and no database is configured. Set DATABASE_URL."
    );
  }
  const current = secretEncryptionKeySchema.safeParse(
    context.readEnv("SECRET_ENCRYPTION_KEY")
  );
  const previousRaw = context.readEnv("SECRET_ENCRYPTION_KEY_PREVIOUS");
  const previous = previousRaw
    ? secretEncryptionKeySchema.safeParse(previousRaw)
    : undefined;
  if (!current.success || (previous && !previous.success)) {
    throw new RefusedError(
      "SECRET_ENCRYPTION_KEY, and SECRET_ENCRYPTION_KEY_PREVIOUS when set, must each be a base64 32-byte key."
    );
  }
  // Loaded here, so the rest of `ctl`, which other code imports, does not load the vault.
  const { resealVaultSecrets } = await import("@db/services/vault");
  const counts = await refusedIfUnreachable(
    resealVaultSecrets(context.database, {
      current: current.data,
      previous: previous?.success ? previous.data : undefined,
    })
  );
  context.print(
    `vault: ${String(counts.resealed)} sealed again under the current key, ${String(counts.current)} already under it, ${String(counts.unreadable)} under neither key.`
  );
  // The pay details owners gave for group splits are sealed under the same key (GR11).
  const { resealPayDetails } = await import("@db/services/groups");
  const payDetails = await refusedIfUnreachable(
    resealPayDetails(context.database, {
      current: current.data,
      previous: previous?.success ? previous.data : undefined,
    })
  );
  context.print(
    `pay details for splits: ${String(payDetails)} sealed again under the current key.`
  );
  // Each connection's own key is sealed under the same key, so a rotation that left them would
  // break every connection, and a later disconnect would have no token to revoke (cold audit 152).
  const { resealConnectorKeys } = await import("@db/services/connectors");
  const connections = await refusedIfUnreachable(
    resealConnectorKeys(context.database, {
      current: current.data,
      previous: previous?.success ? previous.data : undefined,
    })
  );
  context.print(
    `connections: ${String(connections.resealed)} sealed again under the current key, ${String(connections.current)} already under it, ${String(connections.unreadable)} under neither key.`
  );
  // A code project's own key is sealed under the same key, and without it no copy of the project
  // can be put back (A2V13).
  const { resealProjectKeys } = await import("@db/services/compute-projects");
  const projects = await refusedIfUnreachable(
    resealProjectKeys(context.database, {
      current: current.data,
      previous: previous?.success ? previous.data : undefined,
    })
  );
  context.print(
    `code projects: ${String(projects.resealed)} sealed again under the current key, ${String(projects.current)} already under it, ${String(projects.unreadable)} under neither key.`
  );
  // The transcript and what was kept from mail, sealed at rest under the same key (DAR7): the
  // scheduler's own pass, run to the end here, so nothing waits for its next run.
  const { sealFieldsAtRest } = await import("@db/services/fields-at-rest");
  const passes = await refusedIfUnreachable(
    sealFieldsAtRest(context.database, {
      keys: fieldKeysOf(
        current.data,
        previous?.success ? previous.data : undefined
      ),
    })
  );
  const fields = passes.reduce(
    (sum, pass) => ({
      sealed: sum.sealed + pass.sealed,
      resealed: sum.resealed + pass.resealed,
      unreadable: sum.unreadable + pass.unreadable,
      raced: sum.raced + pass.raced,
    }),
    { sealed: 0, resealed: 0, unreadable: 0, raced: 0 }
  );
  context.print(
    `fields kept at rest: ${String(fields.resealed)} sealed again under the current key, ${String(fields.sealed)} sealed that were kept in the clear, ${String(fields.unreadable)} under neither key, ${String(fields.raced)} changed while this ran (the scheduler's next pass takes those).`
  );
  context.print(
    "not covered: code jobs' handles, which open with the previous key while it is set and lapse within the job's own time, so keep SECRET_ENCRYPTION_KEY_PREVIOUS until those have lapsed; and travel offers, booking handles, status subscribers' sealed addresses, the waitlist's sealed numbers and the website waitlist's sealed names and emails, which are sealed under the current key alone and no longer open after a rotation (waitlist matching uses SUBJECT_HASH_KEY and still works; a status mail's leave link still works while the previous key is set)."
  );
  if (
    counts.unreadable > 0 ||
    connections.unreadable > 0 ||
    projects.unreadable > 0 ||
    fields.unreadable > 0
  ) {
    throw new RefusedError(
      "Some vault values, connections, code projects or fields kept at rest open under neither key. Keep the previous key until they are accounted for; fields kept at rest that no key can ever open again go with `pnpm ctl vault drop-unopened --reason <code>`."
    );
  }
}

export const vaultUsage = `  vault reseal                      After a key rotation: seal the vault, connections, code projects' keys and the fields kept at rest again under SECRET_ENCRYPTION_KEY
  vault fields                      Where each field sealed at rest stands, by its stored form: counts only. Exit 1 while any is not all under the current key
  vault unseal --for-rollback       Only to roll back past the release that sealed them, with its servers stopped: every sealed field written back in the clear
  vault drop-unopened --reason <code>
                                    Once no key can open them: every value sealed at rest that neither key opens is deleted, its row or the value alone,
                                    after its row on the ledger. Counts only`;

/**
 * `pnpm ctl vault drop-unopened --reason <code>` (DAR14): every value sealed at rest that neither
 * SECRET_ENCRYPTION_KEY nor SECRET_ENCRYPTION_KEY_PREVIOUS opens (a key mislaid for good, a backup
 * from before a rotation whose key is gone, a value changed since it was sealed) is deleted as its
 * field says: the row where the value is what the row is for, or the value alone. Such a value
 * fails closed wherever its column reads it, so a person's own chat that reads it fails until it
 * goes. Its `operator.fields_dropped` row (who, the reason code and how many) goes on the ledger
 * first, and nothing is deleted if it cannot. A key put back would open them again, so this is for
 * when none can be. Counts, never a value.
 */
export async function runFieldsDrop<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: LedgerContext<TQuery, TSchema>,
  options: { readonly reason: string }
) {
  const reason = options.reason.trim();
  if (!isAuditCode(reason)) {
    throw new UsageError(
      "vault drop-unopened needs --reason, and --reason takes a code, such as key_lost_for_good, with no spaces: the ledger keeps who ran it. Nothing was read or deleted."
    );
  }
  if (!context.database) {
    throw new RefusedError(
      "The fields are in the database, and no database is configured. Set DATABASE_URL."
    );
  }
  const current = secretEncryptionKeySchema.safeParse(
    context.readEnv("SECRET_ENCRYPTION_KEY")
  );
  const previousRaw = context.readEnv("SECRET_ENCRYPTION_KEY_PREVIOUS");
  const previous = previousRaw
    ? secretEncryptionKeySchema.safeParse(previousRaw)
    : undefined;
  if (!current.success || (previous && !previous.success)) {
    throw new RefusedError(
      "SECRET_ENCRYPTION_KEY, and SECRET_ENCRYPTION_KEY_PREVIOUS when set, must each be a base64 32-byte key."
    );
  }
  const keys = fieldKeysOf(
    current.data,
    previous?.success ? previous.data : undefined
  );
  const { dropUnopenedFields } = await import("@db/services/fields-at-rest");
  // How many, counted before the row goes on the ledger.
  const counted = await refusedIfUnreachable(
    dropUnopenedFields(context.database, { keys, drop: false })
  );
  const toDrop = counted.reduce((sum, field) => sum + field.dropped, 0);
  if (toDrop === 0) {
    context.print(
      "fields kept at rest: every sealed value opens under a key given. Nothing was deleted."
    );
    return;
  }
  try {
    await writeOnTheLedger(context, {
      type: "operator.fields_dropped",
      reasonCode: reason,
      itemCount: toDrop,
    });
  } catch {
    throw new RefusedError(
      "This could not be put on the ledger first, so nothing was deleted."
    );
  }
  const dropped = await refusedIfUnreachable(
    dropUnopenedFields(context.database, { keys, drop: true })
  );
  for (const field of dropped) {
    if (field.dropped + field.raced === 0) continue;
    context.print(
      `${field.field}: ${String(field.dropped)} that no key opens deleted, ${String(field.raced)} changed while this ran and left as they are.`
    );
  }
  const raced = dropped.reduce((sum, field) => sum + field.raced, 0);
  if (raced > 0) {
    throw new RefusedError(
      `${String(raced)} values changed while this ran: run it again to look at them as they are now.`
    );
  }
}

/**
 * `pnpm ctl vault unseal --for-rollback`: every field sealed at rest written back in the clear, as
 * the release before kept it, so a roll-back past the release that sealed them reads words and not
 * ciphertext (DAR12). Run with that release's servers stopped, since its scheduler would seal them
 * all again within ten minutes; refused without the flag. Counts, never a value; exit 1 while any
 * value opens under neither key, which then stays sealed.
 */
export async function runFieldsUnseal<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: {
    readonly readEnv: (name: string) => string | undefined;
    readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
    readonly print: (line: string) => void;
  },
  options: { readonly forRollback: boolean }
) {
  if (!options.forRollback) {
    throw new RefusedError(
      "This writes every sealed field back in the clear, for a roll-back past the release that sealed them. Stop that release's servers first, then run it again with --for-rollback."
    );
  }
  if (!context.database) {
    throw new RefusedError(
      "The fields are in the database, and no database is configured. Set DATABASE_URL."
    );
  }
  const current = secretEncryptionKeySchema.safeParse(
    context.readEnv("SECRET_ENCRYPTION_KEY")
  );
  const previousRaw = context.readEnv("SECRET_ENCRYPTION_KEY_PREVIOUS");
  const previous = previousRaw
    ? secretEncryptionKeySchema.safeParse(previousRaw)
    : undefined;
  if (!current.success || (previous && !previous.success)) {
    throw new RefusedError(
      "SECRET_ENCRYPTION_KEY, and SECRET_ENCRYPTION_KEY_PREVIOUS when set, must each be a base64 32-byte key."
    );
  }
  const { openFieldsAtRest } = await import("@db/services/fields-at-rest");
  const passes = await refusedIfUnreachable(
    openFieldsAtRest(context.database, {
      keys: fieldKeysOf(
        current.data,
        previous?.success ? previous.data : undefined
      ),
    })
  );
  const opened = passes.reduce((sum, pass) => sum + pass.opened, 0);
  const unreadable = passes.reduce((sum, pass) => sum + pass.unreadable, 0);
  const raced = passes.reduce((sum, pass) => sum + pass.raced, 0);
  context.print(
    `fields kept at rest: ${String(opened)} written back in the clear, ${String(unreadable)} under neither key, ${String(raced)} changed while this ran (a server still running wrote them: stop it and run this again).`
  );
  if (unreadable > 0 || raced > 0) {
    throw new RefusedError(
      "Some fields are still sealed. The release before cannot read those: keep this release, or account for them first (one no key can ever open again goes with `pnpm ctl vault drop-unopened --reason <code>`)."
    );
  }
}

/**
 * `pnpm ctl vault fields`: where each field kept sealed at rest stands (DAR8), by its stored form
 * alone, opening nothing: how many rows hold it, how many are all under the current key, and how
 * many still hold anything in the clear. Counts, never a value. Exit 1 while any is in the clear
 * or under another key.
 */
export async function runFieldsStanding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: {
  readonly readEnv: (name: string) => string | undefined;
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly print: (line: string) => void;
}) {
  if (!context.database) {
    throw new RefusedError(
      "The fields are in the database, and no database is configured. Set DATABASE_URL."
    );
  }
  const current = secretEncryptionKeySchema.safeParse(
    context.readEnv("SECRET_ENCRYPTION_KEY")
  );
  if (!current.success) {
    throw new RefusedError(
      "SECRET_ENCRYPTION_KEY must be a base64 32-byte key, to tell which values are under it."
    );
  }
  const { fieldsStanding } = await import("@db/services/fields-at-rest");
  const standing = await refusedIfUnreachable(
    fieldsStanding(context.database, fieldKeysOf(current.data, undefined))
  );
  for (const field of standing) {
    context.print(
      `${field.field}: ${String(field.rows)} rows, ${String(field.current)} under the current key, ${String(field.clear)} with anything in the clear.`
    );
  }
  const behind = standing.filter((field) => field.current < field.rows);
  if (behind.length > 0) {
    throw new RefusedError(
      `${String(behind.length)} fields are not yet all under the current key. The scheduler's pass seals them within minutes; \`pnpm ctl vault reseal\` runs it to the end, and says how many no key opens (those go with \`pnpm ctl vault drop-unopened --reason <code>\` once no key can).`
    );
  }
}
