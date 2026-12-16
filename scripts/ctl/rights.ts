/**
 * `pnpm ctl rights` and `break-glass`. What these print is codes, dates and counts, with one
 * exception that says so: `break-glass read` prints a conversation, on a grant with a reason and
 * an end, and each use of it goes on the ledger under that person's own chain, where "what did
 * you do?" reads it. Nothing logs content in any sink, so this is the only way anyone reads it.
 * These are research readings for counsel, not legal advice.
 */
import { randomUUID, verify } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { createComposition } from "@compose/stack";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { Ctl } from "@core/ports/common";
import { receiptSchema, receiptSignedText } from "@core/rights/receipt";
import {
  addMonths,
  erasureFloors,
  floorsHeld,
  retentionSchedule,
} from "@core/rights/retention";
import { conversations } from "@db/schema/messaging";
import { eq } from "drizzle-orm";
import { readAuditKeyring, signReceipt } from "@db/services/audit/keys";
import type { AuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { listControlPlaneOverrides } from "@db/services/control-plane";
import type { ControlPlaneDatabase } from "@db/services/control-plane";
import {
  appendErasureEntry,
  erasureListFileText,
  erasureListStart,
  listErasuresDone,
  readErasureList,
  readErasureListFile,
  waitlistHeldFor,
} from "@db/services/erasure-list";
import { erasureListCopy } from "@config/settings";
import {
  deleteRunTrees,
  eraseSubjectRows,
  readErasureScope,
  runTreesOf,
} from "@db/services/erasure";
import {
  accountExists,
  closeBreakGlass,
  listBreakGlass,
  listCompletedErasures,
  listRightsRequests,
  openBreakGlass,
  readConversationForGrant,
  readErasureReceipt,
  readLiveBreakGlass,
  saveErasureReceipt,
} from "@db/services/rights";
import { subjectHash } from "@shared/identity/subject-hash";
import { RefusedError, refusedIfUnreachable, UsageError } from "./errors";

export interface RightsContext<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
> {
  readonly file: ControlPlane;
  /** For the store the list of deletions is kept in, outside the database. */
  readonly registry: readonly AnyAdapterDefinition[];
  readonly readEnv: (name: string) => string | undefined;
  readonly production: boolean;
  readonly actor: string;
  readonly database: ControlPlaneDatabase<TQuery, TSchema> | undefined;
  readonly print: (line: string) => void;
  readonly now: () => number;
  readonly fetch?: typeof fetch;
}

export interface RightsOptions {
  readonly json: boolean;
  readonly market?: string | undefined;
  readonly open?: boolean | undefined;
  readonly conversation?: string | undefined;
  readonly by?: string | undefined;
  readonly reason?: string | undefined;
  readonly hours?: string | undefined;
  /** A shipped copy of the list of deletions, for `replay-erasures`. */
  readonly from?: string | undefined;
  /** Where `erasure-list export` writes its copy. */
  readonly out?: string | undefined;
}

export const rightsUsage = `  rights list [--open] [--json]     Every rights request, with its clock. Exit 1 if an open one is overdue
  rights schedule --market <id> [--json]
                                    What is kept for how long there, and why
  rights receipt <id> [--json]      Check a deletion receipt's signature. Exit 1 if it fails
  rights replay-erasures [--from <file>]
                                    Delete again whoever came back with a restored backup, from the
                                    list kept outside the database (or a shipped copy of it). Exit 1
                                    if that list is missing, cut or changed
  rights erasure-list ship          Put on that list any deletion this database has that it lacks
  rights erasure-list export --out <file>
                                    A sealed copy of the list, to ship apart from the dump
  rights erasure-list verify [--from <file>]
                                    Check the list, or a copy, against itself. Exit 1 if it fails
  break-glass open --conversation <id> --by <who> --reason <code> --hours <n>
                                    Let an operator read one conversation for a time. On the ledger
  break-glass read <id>             Print that conversation, while the grant holds. On the ledger
  break-glass close <id> --by <who>
  break-glass list [--json]`;

/** The longest anyone can hold one conversation open. Research 4.5's "share with a 7-day TTL". */
const longestGrantHours = 168;

function requireDatabase<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: RightsContext<TQuery, TSchema>) {
  if (!context.database) {
    throw new RefusedError(
      "Rights requests are in the database, and no database is configured. Set DATABASE_URL."
    );
  }
  return context.database;
}

function dayOf(at: Date | null) {
  return at ? at.toISOString().slice(0, 16).replace("T", " ") : "-";
}

export async function runRightsList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: RightsContext<TQuery, TSchema>, options: RightsOptions) {
  const database = requireDatabase(context);
  const rows = await refusedIfUnreachable(
    listRightsRequests(database, {
      openOnly: options.open === true,
      limit: 500,
    })
  );
  const now = context.now();
  const overdue = rows.filter(
    (row) =>
      row.closedAt === null && row.dueAt !== null && row.dueAt.getTime() < now
  );
  if (options.json) {
    context.print(JSON.stringify({ requests: rows, overdue: overdue.length }));
  } else {
    if (rows.length === 0) context.print("No rights requests.");
    for (const row of rows) {
      const clock =
        row.closedAt !== null
          ? `closed ${dayOf(row.closedAt)} (${row.outcome ?? "-"})`
          : row.dueAt === null
            ? `due: no number, ${row.dueWords} Our own target ${dayOf(row.targetAt)}`
            : `due ${dayOf(row.dueAt)}, ${row.dueSource ?? "-"}, ${row.dueWords}`;
      context.print(
        `${row.id} ${row.kind} ${row.status} ${row.market} ${row.channel} opened ${dayOf(row.openedAt)} ${clock}`
      );
    }
  }
  if (overdue.length > 0) {
    throw new RefusedError(
      `${String(overdue.length)} open rights requests are past their deadline.`
    );
  }
}

export function runRightsSchedule<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(context: RightsContext<TQuery, TSchema>, options: RightsOptions) {
  if (!options.market) throw new UsageError("rights schedule needs --market.");
  const market = ownEntry(context.file.markets, options.market);
  if (!market) throw new UsageError(`No market "${options.market}".`);
  const rows = retentionSchedule(market);
  if (options.json) {
    context.print(JSON.stringify(rows));
    return;
  }
  for (const row of rows) {
    context.print(
      `${row.class}: ${row.kept}. On a deletion: ${row.onErasure}. Enforced by: ${row.enforcedBy}.`
    );
    context.print(`  because: ${row.basis}`);
    for (const floor of row.floors) {
      context.print(
        `  floor: ${String(floor.days)} days${floor.from ? ` from ${floor.from}` : ""}, ${floor.obligation}: ${floor.basis}`
      );
    }
  }
}

export async function runRightsReceipt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: RightsContext<TQuery, TSchema>,
  id: string | undefined,
  options: RightsOptions
) {
  if (!id) throw new UsageError("rights receipt needs an id.");
  const database = requireDatabase(context);
  const saved = await refusedIfUnreachable(readErasureReceipt(database, id));
  if (!saved) throw new RefusedError(`No receipt ${id}.`);
  const { keyring } = readAuditKeyring(context.readEnv, context.production);
  const key = keyring?.verifyKey;
  const valid =
    key !== undefined &&
    verify(
      null,
      Buffer.from(receiptSignedText(saved.body)),
      key,
      Buffer.from(saved.signature, "base64")
    );
  if (options.json) {
    context.print(JSON.stringify({ receipt: saved.body, valid }));
  } else {
    context.print(`signature: ${valid ? "good" : "BAD"}, key ${saved.keyId}`);
    context.print(JSON.stringify(saved.body, null, 2));
  }
  if (!valid) throw new RefusedError("This receipt's signature does not hold.");
}

/** How long one read or write of the store outside gets. */
const storeCallMs = 20_000;
/** A replay's receipt stays as long as a deletion's own (`receiptKeptMonths` in the erasure path). */
const replayReceiptMonths = 24;

function storeCtl(): Ctl {
  return { market: "deployment", signal: AbortSignal.timeout(storeCallMs) };
}

/** The deployment's write-once store, where the list of deletions is kept, if one serves here. */
async function listStore<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: RightsContext<TQuery, TSchema>,
  database: ControlPlaneDatabase<TQuery, TSchema>
) {
  const composition = createComposition({
    file: context.file,
    registry: context.registry,
    readEnv: context.readEnv,
    production: context.production,
    now: context.now,
    fetch: context.fetch,
    whenUnreadable: "show-what-is-readable",
    readDbOverrides: () => listControlPlaneOverrides(database),
  });
  return composition.anchor();
}

type ListReading = Awaited<ReturnType<typeof readErasureList>>;

/** The list, from a shipped copy or the store, and where it came from. Never from the database. */
async function readTheList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: RightsContext<TQuery, TSchema>,
  database: ControlPlaneDatabase<TQuery, TSchema>,
  keyring: AuditKeyring | undefined,
  from: string | undefined
): Promise<
  | { readonly source: string; readonly reading: ListReading }
  | { readonly source: string; readonly missing: string }
> {
  const cell = context.file.cell.id;
  const now = context.now();
  if (from !== undefined) {
    let text: string;
    try {
      text = await readFile(from, "utf8");
    } catch {
      return { source: "a shipped copy", missing: "there is no file there" };
    }
    const reading = readErasureListFile({ text, keyring, cell, now });
    return {
      source: "a shipped copy",
      reading: { ...reading, texts: [] },
    };
  }
  const store = await listStore(context, database);
  if (!store) {
    return {
      source: "the store outside",
      missing:
        "no write-once store serves this deployment, so the list cannot be read. Give it one, or pass --from a shipped copy",
    };
  }
  try {
    const reading = await readErasureList({
      anchor: store.port,
      keyring,
      cell,
      now,
      ctl: storeCtl(),
    });
    return { source: `the store outside (${store.adapter})`, reading };
  } catch (cause) {
    return {
      source: `the store outside (${store.adapter})`,
      missing: `the store could not be read: ${cause instanceof Error ? cause.name : "unknown"}`,
    };
  }
}

interface ReplayTarget {
  readonly requestId: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly market: string;
  readonly channel: string;
  readonly subjectHashes: readonly string[];
  readonly at: string | undefined;
}

/** A receipt for one person deleted again, signed like any other, and checked the same way. */
async function replayReceipt<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: ControlPlaneDatabase<TQuery, TSchema>,
  keyring: AuditKeyring,
  input: {
    readonly target: ReplayTarget;
    readonly counts: Awaited<ReturnType<typeof eraseSubjectRows>>;
    readonly runs: number;
    readonly now: number;
    /** What the market's floors kept, as the live erasure's receipt says it (cold audit 151). */
    readonly held: ReturnType<typeof floorsHeld>;
  }
) {
  const { target, counts, now } = input;
  if (!keyring.keyId || !keyring.signingKey) return undefined;
  const body = receiptSchema.parse({
    version: 1,
    id: randomUUID(),
    // What they asked for is the deletion the list records; this is it, done again.
    requestedAt: target.at ?? new Date(now).toISOString(),
    completedAt: new Date(now).toISOString(),
    market: target.market,
    deleted: [
      { class: "messages", count: counts.messages },
      { class: "memory", count: counts.memory },
      { class: "profile", count: counts.profile },
      { class: "work", count: counts.work },
      { class: "sessions", count: input.runs },
      { class: "vault", count: counts.vault },
      { class: "traces", count: counts.traces },
      { class: "spend", count: counts.spend },
      { class: "usage", count: counts.usage },
      { class: "account", count: counts.account },
    ],
    held: input.held,
    outside: [],
    channel: target.channel,
    incomplete: [],
    elsewhere: [],
  });
  await saveErasureReceipt(database, {
    id: body.id,
    body,
    keyId: keyring.keyId,
    signature: signReceipt(keyring, receiptSignedText(body)),
    keepUntil: new Date(addMonths(now, replayReceiptMonths)),
  });
  return body.id;
}

/**
 * After a restore, everyone deleted since that backup is back, and the restored database cannot
 * say who: its own list stops where the backup did. So the list is read from outside it (the
 * write-once store, or `--from` a shipped copy) and checked before anyone is touched; a list
 * that fails its checks is not acted on, since whoever changed it could name anyone. What the
 * database itself still knows is deleted again too. Each person deleted again gets a signed
 * receipt, and a second run finds nobody. It runs with no market's stack, so a restored bucket
 * is for the host's own restore to answer for. It never reports success over a list that is
 * missing, cut, changed, or short of a deletion the database knows of.
 */
export async function runRightsReplay<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: RightsContext<TQuery, TSchema>,
  options: RightsOptions = { json: false }
) {
  const database = requireDatabase(context);
  const { keyring } = readAuditKeyring(context.readEnv, context.production);
  const now = context.now();
  const failures: string[] = [];
  const list = await readTheList(context, database, keyring, options.from);
  const listed =
    "reading" in list && list.reading.problems.length === 0
      ? list.reading.entries
      : [];
  if ("missing" in list) {
    failures.push(`The list of deletions is missing: ${list.missing}.`);
  } else if (list.reading.problems.length > 0) {
    failures.push(
      `The list of deletions fails its own checks, so nobody on it was touched: ${list.reading.problems.slice(0, 3).join("; ")}.`
    );
  } else if (list.reading.sealedAt !== undefined) {
    // Genuine, so whoever it names goes again; but it ends at its seal, and an older night's copy
    // (the one beside the dump above all) knows nobody deleted since (decision RBV1).
    const hours = Math.floor(
      (now - Date.parse(list.reading.sealedAt)) / 3_600_000
    );
    if (hours >= erasureListCopy.freshForHours) {
      failures.push(
        `This copy was sealed at ${list.reading.sealedAt}, ${String(hours)} hours ago, so anyone deleted after that is not on it and this replay cannot say everyone is gone. Replay again from the store, or from the newest night's copy.`
      );
    }
  }
  context.print(
    "missing" in list
      ? `list: ${list.source}, missing`
      : `list: ${list.source}, ${String(list.reading.entries.length)} entries, ${list.reading.problems.length === 0 ? "checks hold" : "checks FAIL"}`
  );

  const done = await refusedIfUnreachable(
    listErasuresDone(database, { since: erasureListStart(now) })
  );
  if ("reading" in list && list.reading.problems.length === 0) {
    const onList = new Set(listed.map((entry) => entry.requestId));
    const lacking = done.filter((row) => !onList.has(row.requestId));
    if (lacking.length > 0) {
      failures.push(
        `The list lacks ${String(lacking.length)} deletions this database knows of, so it was cut or never shipped. Run \`rights erasure-list ship\` on the live database.`
      );
    }
  }
  const own = await refusedIfUnreachable(listCompletedErasures(database));

  const targets = new Map<string, ReplayTarget>();
  for (const entry of listed) {
    targets.set(entry.userId, {
      requestId: entry.requestId,
      userId: entry.userId,
      workspaceId: entry.workspaceId,
      market: entry.market,
      channel: entry.channel,
      subjectHashes: entry.subjectHashes,
      at: entry.at,
    });
  }
  for (const row of done) {
    if (targets.has(row.userId)) continue;
    targets.set(row.userId, {
      requestId: row.requestId,
      userId: row.userId,
      workspaceId: row.workspaceId,
      market: row.market,
      channel: row.channel,
      subjectHashes: row.subjectHashes,
      at: new Date(row.at).toISOString(),
    });
  }
  // What the database still knows from before the list was kept: a closed deletion's ids.
  for (const row of own) {
    if (!row.userId || !row.workspaceId || targets.has(row.userId)) continue;
    targets.set(row.userId, {
      requestId: row.id,
      userId: row.userId,
      workspaceId: row.workspaceId,
      market: row.market,
      channel: "unknown",
      subjectHashes: row.subjectHash ? [row.subjectHash] : [],
      at: undefined,
    });
  }

  let again = 0;
  const receipts: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One person at a time, each in their own transaction. */
  for (const target of targets.values()) {
    // No account in the copy can still mean a number on the waitlist, left before the backup by
    // someone who started chatting after it (decision RBV2): it is taken by its keyed hash.
    if (
      !(await accountExists(database, target.userId)) &&
      !(await waitlistHeldFor(database, target.subjectHashes))
    ) {
      continue;
    }
    const scope = await readErasureScope(database, { userId: target.userId });
    const roots = await runTreesOf(database, {
      workspaceId: target.workspaceId,
      conversations: scope.conversations,
    });
    const runs = await deleteRunTrees(database, roots);
    // The market's floors, as the live erasure reads them: a replay keeps what it kept, sealed
    // under the same ledger key (cold audit 151).
    const floors = erasureFloors(
      ownEntry(context.file.markets, target.market)?.retention,
      now
    );
    const counts = await eraseSubjectRows(database, {
      userId: target.userId,
      workspaceId: target.workspaceId,
      subjectHashes: [
        ...new Set([
          ...target.subjectHashes,
          ...scope.identities.map((identity) =>
            subjectHash(identity.channel, identity.externalId)
          ),
          // A number they left on the waitlist page, as the deletion itself takes it.
          ...scope.identities.flatMap((identity) =>
            identity.phone ? [subjectHash("waitlist", identity.phone)] : []
          ),
        ]),
      ],
      market: target.market,
      now: new Date(now),
      ...floors,
      keyring,
    });
    again += 1;
    const receipt = keyring
      ? await replayReceipt(database, keyring, {
          target,
          counts,
          runs: runs.runs,
          now,
          held: floorsHeld({
            ...floors,
            sealedUntil: counts.sealedUntil,
            at: now,
          }),
        })
      : undefined;
    if (receipt) {
      receipts.push(receipt);
      await appendAuditEvent(
        database,
        {
          type: "erasure.completed",
          actor: { kind: "operator", id: context.actor },
          target: { kind: "rights_request", id: target.requestId },
          reasonCode: "restore_replay",
        },
        { keyring, now: context.now }
      );
    } else {
      failures.push(
        "No signing key is available, so a replay could not be given its receipt."
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  context.print(
    `${String(targets.size)} deletions on the list, ${String(again)} came back and were deleted again.`
  );
  for (const id of receipts) context.print(`receipt ${id}`);
  if (failures.length > 0) {
    throw new RefusedError([...new Set(failures)].join(" "));
  }
}

/**
 * `rights erasure-list ship | export | verify`. Ship puts on the list what the deletion's own
 * write did not get there (the store was down, or the deletion came before the list did); export
 * writes the sealed copy that travels apart from the dump; verify reads either and checks it.
 */
export async function runErasureList<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: RightsContext<TQuery, TSchema>,
  action: string | undefined,
  options: RightsOptions
) {
  const database = requireDatabase(context);
  const { keyring } = readAuditKeyring(context.readEnv, context.production);
  const cell = context.file.cell.id;
  const now = context.now();
  switch (action) {
    case "verify": {
      const list = await readTheList(context, database, keyring, options.from);
      if ("missing" in list) {
        throw new RefusedError(
          `The list of deletions is missing: ${list.missing}.`
        );
      }
      context.print(
        `list: ${list.source}, ${String(list.reading.entries.length)} entries`
      );
      for (const problem of list.reading.problems)
        context.print(`  ${problem}`);
      if (list.reading.problems.length > 0) {
        throw new RefusedError("The list of deletions fails its own checks.");
      }
      context.print("checks hold");
      return;
    }
    case "ship":
    case "export": {
      if (!keyring?.signingKey) {
        throw new RefusedError("No signing key is available here.");
      }
      if (action === "export" && !options.out) {
        throw new UsageError("rights erasure-list export needs --out <file>.");
      }
      const store = await listStore(context, database);
      if (!store) {
        throw new RefusedError(
          "No write-once store serves this deployment, so there is no list to add to or copy."
        );
      }
      const read = () =>
        readErasureList({
          anchor: store.port,
          keyring,
          cell,
          now,
          ctl: storeCtl(),
        });
      if (action === "ship") {
        const done = await refusedIfUnreachable(
          listErasuresDone(database, { since: erasureListStart(now) })
        );
        let written = 0;
        /* oxlint-disable eslint/no-await-in-loop -- One number at a time, in the order they went. */
        for (const listed of done.toSorted((a, b) => a.at - b.at)) {
          const outcome = await appendErasureEntry({
            anchor: store.port,
            keyring,
            cell,
            listed,
            now,
            ctl: storeCtl(),
          });
          if (outcome === "written") written += 1;
        }
        /* oxlint-enable eslint/no-await-in-loop */
        context.print(
          `${String(done.length)} deletions in this database's window, ${String(written)} added to the list.`
        );
        return;
      }
      const reading = await read();
      if (reading.problems.length > 0) {
        throw new RefusedError(
          `The list fails its own checks, so no copy is made: ${reading.problems[0] ?? ""}.`
        );
      }
      await writeFile(
        options.out ?? "",
        erasureListFileText({ reading, keyring, cell, now }),
        { flag: "wx", mode: 0o600 }
      );
      context.print(`${String(reading.entries.length)} entries, sealed`);
      return;
    }
    default:
      throw new UsageError("rights erasure-list takes ship, export or verify.");
  }
}

/** Whoever this conversation belongs to, as the ledger knows them. */
async function subjectOfConversation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: ControlPlaneDatabase<TQuery, TSchema>, conversationId: string) {
  const [thread] = await database
    .select({
      channel: conversations.channel,
      providerConversationId: conversations.providerConversationId,
      userId: conversations.userId,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!thread) return undefined;
  const scope = await readErasureScope(database, { userId: thread.userId });
  const identity = scope.identities.find(
    ({ channel }) => channel === thread.channel
  );
  return identity
    ? subjectHash(identity.channel, identity.externalId)
    : undefined;
}

export async function runBreakGlass<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  context: RightsContext<TQuery, TSchema>,
  action: string | undefined,
  id: string | undefined,
  options: RightsOptions
) {
  const database = requireDatabase(context);
  const { keyring } = readAuditKeyring(context.readEnv, context.production);
  const write = (event: Parameters<typeof appendAuditEvent>[1]) =>
    appendAuditEvent(database, event, { keyring, now: context.now });
  switch (action) {
    case "open": {
      const conversationId = options.conversation;
      const hours = Number(options.hours);
      if (!conversationId || !options.by || !options.reason) {
        throw new UsageError(
          "break-glass open needs --conversation, --by, --reason and --hours."
        );
      }
      if (!Number.isFinite(hours) || hours <= 0 || hours > longestGrantHours) {
        throw new UsageError(
          `--hours has to be between 0 and ${String(longestGrantHours)}.`
        );
      }
      const subject = await refusedIfUnreachable(
        subjectOfConversation(database, conversationId)
      );
      if (!subject) throw new RefusedError("No such conversation.");
      const expiresAt = new Date(context.now() + hours * 60 * 60 * 1000);
      const grant = await refusedIfUnreachable(
        openBreakGlass(database, {
          conversationId,
          subjectHash: subject,
          openedBy: options.by,
          reasonCode: options.reason,
          expiresAt,
        })
      );
      await write({
        type: "operator.break_glass_opened",
        actor: { kind: "operator", id: options.by },
        subject,
        target: { kind: "break_glass", id: grant },
        reasonCode: options.reason,
      });
      context.print(`grant ${grant}, until ${expiresAt.toISOString()}`);
      return;
    }
    case "read": {
      if (!id) throw new UsageError("break-glass read needs a grant id.");
      const grant = await refusedIfUnreachable(
        readLiveBreakGlass(database, id, new Date(context.now()))
      );
      if (!grant) {
        throw new RefusedError("That grant is closed, past its time, or none.");
      }
      await write({
        type: "operator.audit_read",
        actor: { kind: "operator", id: context.actor },
        subject: grant.subjectHash,
        target: { kind: "break_glass", id },
        reasonCode: "break_glass_read",
      });
      const lines = await readConversationForGrant(
        database,
        grant.conversationId
      );
      for (const line of lines) {
        context.print(`${dayOf(line.at)} ${line.direction}: ${line.body}`);
      }
      return;
    }
    case "close": {
      if (!id) throw new UsageError("break-glass close needs a grant id.");
      const closed = await refusedIfUnreachable(
        closeBreakGlass(database, {
          id,
          closedBy: options.by ?? context.actor,
          at: new Date(context.now()),
        })
      );
      if (!closed) throw new RefusedError("No open grant by that id.");
      await write({
        type: "operator.break_glass_closed",
        actor: { kind: "operator", id: options.by ?? context.actor },
        subject: closed.subjectHash,
        target: { kind: "break_glass", id },
      });
      context.print("closed");
      return;
    }
    case "list": {
      const rows = await refusedIfUnreachable(listBreakGlass(database));
      if (options.json) {
        context.print(JSON.stringify(rows));
        return;
      }
      for (const row of rows) {
        context.print(
          `${row.id} ${row.reasonCode} by ${row.openedBy} until ${dayOf(row.expiresAt)}${row.closedAt ? ` closed ${dayOf(row.closedAt)}` : " open"}`
        );
      }
      return;
    }
    default:
      throw new UsageError("break-glass takes open, read, close or list.");
  }
}
