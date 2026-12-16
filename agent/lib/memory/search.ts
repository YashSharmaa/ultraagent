/**
 * Memory search wired into memory (MS items 5 and 6; decisions WMS1 to WMS7). Three hooks:
 *
 * - After a write of a person's memory document, its vectors follow it: a wording that left takes
 *   its rows at once (the sweep needs no model), and new wordings are embedded on this machine in
 *   the background. With the supersede check on, a new line that replaces an older one is folded
 *   into it, so the document says the change with the old wording as its history.
 * - A turn asks for the lines that best answer the message, within a budget, from the moment its
 *   window closes (`beginRanking`, SP-R), and the turn's note lists their numbers. The document
 *   itself goes whole and the same from turn to turn, so the vendor's cache holds it (SPB1).
 *   Nothing is hidden; the ranking only orders attention.
 * - A forget proves itself: the forget pass sweeps the vectors of every line it took and counts
 *   what is left of them, which is zero.
 *
 * Every hook fails to today's behaviour: no model host, no market adapter, a slow search or a
 * failed write means no ranking and no new vectors, never a failed save or a lost turn. The local
 * adapters only reach a loopback or private address, so a person's facts reach no vendor.
 */
import { createHash } from "node:crypto";
import { memorySearchConfig } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import { factsOf } from "@core/memory-search/facts";
import { foldReplaced } from "@core/memory-search/fold";
import { createMemorySearch } from "@core/memory-search/search";
import { createDecideJudge } from "@core/memory-search/supersede";
import type { Ctl } from "@core/ports/common";
import type { SearchModels } from "@core/ports/memory-search";
import { isHealthLine, memoryEntries, memoryToday } from "@core/rights/memory";
import type { MemoryEntry } from "@core/rights/memory";
import { productionComposition } from "@compose/production";
import { turnPrompts } from "@agent/lib/registry/turn";
import { db } from "@db";
import {
  readMemoryDocument,
  takeInWaitingNotes,
  writeMemoryDocument,
  zoneOfWorkspace,
} from "@db/services/memory-documents";
import { dbVectorIndex, sweepMemoryVectors } from "@db/services/memory-vectors";
import {
  currentTrace,
  logFailure,
  traceMetric,
} from "@agent/lib/messaging/trace";

/** Whose memory, and where they are: enough to ask the market's gate for the local models. */
export interface SearchSubject {
  readonly market: string;
  /** Keyed, for the gate's founders-only check at `internal`; never an id in clear. */
  readonly subjectHash: string;
}

type Switch = (typeof memorySearchConfig)["enabled"];

/** A switch's value in this market: `internal` has its own (FD1), every other status is off. */
async function switchedOn(market: string, value: Switch) {
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.status === "internal"
    ? value.internal
    : value.otherwise;
}

/** Never offered to the supersede check, as the product's own rule (MX4). */
function isFixed(entry: MemoryEntry) {
  return (
    entry.kind === "rule" ||
    isHealthLine(entry) ||
    entry.until !== undefined ||
    entry.moment !== undefined
  );
}

const syncMs = 30_000;
const judgeMs = 8000;
/** A warm-up's own limit, which nothing waits for. */
const warmMs = 5000;

function ctlFor(subject: SearchSubject, ms: number): Ctl {
  return {
    market: subject.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: subject.subjectHash,
    trace: currentTrace(),
  };
}

async function todayOf(workspaceId: string | undefined) {
  const now = Date.now();
  const zone =
    workspaceId === undefined
      ? undefined
      : await zoneOfWorkspace(db, workspaceId, now).catch(() => undefined);
  return memoryToday(now, zone);
}

async function modelsFor(subject: SearchSubject, ctl: Ctl) {
  return productionComposition
    .stackFor(subject.market)
    .memorySearch.models(ctl)
    .catch((cause: unknown): SearchModels | undefined => {
      logFailure("memory search models", cause);
      return undefined;
    });
}

/**
 * Memory search's model reached again as a message comes in, beside triage, so a turn whose search
 * starts once triage has answered does not pay for a new connection after a pause (BFC4). Only where
 * that search could run: the market's switch on and a model it may use. It sends nobody's words and
 * costs nothing, the adapter sends nothing where it was used lately, and nothing waits for it.
 */
export function warmMemorySearch(subject: SearchSubject) {
  void (async () => {
    if (!(await switchedOn(subject.market, memorySearchConfig.enabled))) {
      return;
    }
    const ctl = ctlFor(subject, warmMs);
    const models = await modelsFor(subject, ctl);
    await models?.embedder.warm?.();
  })().catch((cause: unknown) => {
    logFailure("memory search warm", cause);
  });
}

function searchWith(
  models: SearchModels,
  today: string,
  judge: Parameters<typeof createMemorySearch>[0]["judge"]
) {
  return createMemorySearch({
    embedder: models.embedder,
    reranker: models.reranker,
    index: dbVectorIndex(db),
    judge,
    isFixed,
    today: () => today,
    tuning: memorySearchConfig.tuning,
  });
}

/**
 * The fold of each pair the supersede check ended, written back only where the document is still
 * the version read, so a save that came in between wins and the fold waits for the next write.
 */
async function foldEnded(
  key: string,
  workspaceId: string | undefined,
  ended: readonly { readonly key: string; readonly by: string }[],
  today: string
) {
  const read = await readMemoryDocument(db, key);
  if (!read) return 0;
  const facts = factsOf(memoryEntries(read.content), isFixed);
  const entryOf = (wording: string) =>
    facts.find((fact) => fact.key === wording && fact.current)?.entryIndex;
  let document = read.content;
  let folded = 0;
  for (const pair of ended) {
    const older = entryOf(pair.key);
    const newer = entryOf(pair.by);
    if (older === undefined || newer === undefined) continue;
    const next = foldReplaced(document, { older, newer, today });
    if (next.folded) {
      document = next.document;
      folded += 1;
    }
  }
  if (folded === 0) return 0;
  const written = await writeMemoryDocument(db, {
    key,
    content: document,
    workspaceId,
    expectedVersion: read.version,
  });
  if (written === undefined) return 0;
  await sweepMemoryVectors(db, { key, content: document });
  return folded;
}

/**
 * After a write of their memory document (MS item 5). The sweep is awaited, because a wording that
 * left must not keep a vector a moment longer than its words; the embedding, the supersede check
 * and the fold run after, and their failure is a log line, never a failed save.
 */
export async function afterMemoryWrite(input: {
  readonly key: string;
  readonly content: string;
  readonly workspaceId: string | undefined;
  readonly subject: SearchSubject | undefined;
}) {
  await sweepMemoryVectors(db, {
    key: input.key,
    content: input.content,
  }).catch((cause: unknown) => {
    logFailure("memory vectors sweep", cause);
  });
  const { subject } = input;
  if (!subject) return;
  void indexInBackground({ ...input, subject }).catch((cause: unknown) => {
    logFailure("memory vectors sync", cause);
  });
}

async function indexInBackground(input: {
  readonly key: string;
  readonly content: string;
  readonly workspaceId: string | undefined;
  readonly subject: SearchSubject;
}) {
  if (!(await switchedOn(input.subject.market, memorySearchConfig.enabled))) {
    return;
  }
  const ctl = ctlFor(input.subject, syncMs);
  const models = await modelsFor(input.subject, ctl);
  if (!models) return;
  const supersede = await switchedOn(
    input.subject.market,
    memorySearchConfig.supersede
  );
  const judge = supersede
    ? createDecideJudge({
        llm: productionComposition.stackFor(input.subject.market).llm,
        route: "triage",
        family: "message",
        ctl: () => ctlFor(input.subject, judgeMs),
        prompts: () => turnPrompts({ market: input.subject.market }),
      })
    : undefined;
  const today = await todayOf(input.workspaceId);
  const result = await searchWith(models, today, judge).sync(
    input.key,
    memoryEntries(input.content)
  );
  const folded =
    result.ended.length > 0
      ? await foldEnded(input.key, input.workspaceId, result.ended, today)
      : 0;
  traceMetric("memory.vectors", result.embedded, {
    market: input.subject.market,
    outcome:
      folded > 0 ? "folded" : result.ended.length > 0 ? "ended" : "synced",
  });
}

/**
 * The lines that best answer this message, best first, or undefined, which is today's recall
 * (MS item 5, WMS7). Within `recallBudgetMs`: a cold model or a slow host costs the turn that
 * much at most. A turn's vectors are brought up to date first, with no supersede check (that waits
 * for the write), so a line the nightly tidy or a waiting note added is findable at once.
 */
export async function relevantLines(input: {
  readonly key: string;
  readonly entries: readonly MemoryEntry[];
  readonly message: string;
  readonly workspaceId: string | undefined;
  readonly subject: SearchSubject;
}): Promise<readonly number[] | undefined> {
  const started = performance.now();
  const outcome = (name: "ranked" | "none" | "fallback" | "off") => {
    traceMetric("memory.recall_ms", performance.now() - started, {
      market: input.subject.market,
      outcome: name,
    });
  };
  const message = input.message.trim();
  if (message === "" || input.entries.length === 0) return undefined;
  if (!(await switchedOn(input.subject.market, memorySearchConfig.enabled))) {
    return undefined;
  }
  const ctl = ctlFor(input.subject, memorySearchConfig.recallBudgetMs);
  try {
    const models = await modelsFor(input.subject, ctl);
    if (!models) {
      outcome("off");
      return undefined;
    }
    // A failed embed means the host is down: then this turn reads as today, with no keyword list
    // standing in for a ranking nobody measured (WMS5).
    const host = { failed: false };
    const watchedFailure = (cause: unknown): never => {
      host.failed = true;
      throw cause;
    };
    // The message's own vector needs nothing the sync writes, so it is asked for now, beside the
    // sync and any lines it embeds, and the search takes it when it asks for that same text: a
    // turn whose document gained lines waits for the longer call, not for both in turn (BFC3). Its
    // failure counts only where the search reads it, as when the search itself asked.
    const asked = models.embedder.embed([message], "query");
    // A sync that fails first, or a search with no fact to rank, leaves it unread, never unhandled.
    void asked.catch(() => undefined);
    const watched: SearchModels = {
      embedder: {
        model: models.embedder.model,
        embed: (texts, role, call) =>
          (role === "query" && texts.length === 1 && texts[0] === message
            ? asked
            : models.embedder.embed(texts, role, call)
          ).catch(watchedFailure),
      },
      reranker: models.reranker,
    };
    const search = searchWith(
      watched,
      await todayOf(input.workspaceId),
      undefined
    );
    await search.sync(input.key, input.entries);
    const hits = await search.search(input.key, message, input.entries, {
      limit: memorySearchConfig.limit,
    });
    if (host.failed || ctl.signal.aborted) {
      outcome("fallback");
      return undefined;
    }
    const lines = [...new Set(hits.map((hit) => hit.entryIndex))];
    outcome(lines.length > 0 ? "ranked" : "none");
    return lines.length > 0 ? lines : undefined;
  } catch (cause) {
    logFailure("memory recall search", cause);
    outcome("fallback");
    return undefined;
  }
}

/**
 * The namespace `agent/memory/profile.ts` names, which the framework's key for a person's memory is
 * a digest of (`db/migrations/0032_stable_stored_keys.sql` moved every document to it).
 */
const profileNamespace = "profile-memory-v1";

function lengthPrefixed(bytes: Buffer) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.byteLength);
  return Buffer.concat([size, bytes]);
}

function scalar(kind: string, value: string) {
  return Buffer.concat([
    Buffer.from(`${kind}-v1\0`),
    lengthPrefixed(Buffer.from(value, "utf8")),
  ]);
}

function digest(prefix: string, bytes: Buffer) {
  return `${prefix}${createHash("sha256").update(bytes).digest("base64url")}`;
}

/**
 * Where the framework files this workspace's memory document: its own scope key, worked out the
 * way it does, since it exports no function for it. `tests/speed/recall-early.test.ts` holds this
 * equal to the framework's own, so a ranking started before a turn reads the document the turn's
 * recall will.
 */
export function profileMemoryKey(workspaceId: string) {
  const namespace = digest("memns1_", scalar("namespace", profileNamespace));
  const scope = digest("memscope1_", scalar("scope-scalar", workspaceId));
  return digest(
    "memscope1_",
    Buffer.concat([
      Buffer.from("eve-memory-composite-v1\0"),
      lengthPrefixed(Buffer.from(namespace)),
      lengthPrefixed(Buffer.from(scope)),
    ])
  );
}

/**
 * Workspaces with a forget under way in this process. No ranking starts beside one: a ranking
 * brings vectors up to date, and one written after the forget's sweep would outlive the line. It
 * stays in this process, so a forget on another replica is not seen, which is a stated limit; the
 * forget's own sweep and count are what prove it, as before.
 */
const forgetting = new Map<string, number>();

/**
 * Rankings still out, by workspace. A turn stops waiting for one at `recallBudgetMs`, but its
 * sync can still be writing vectors, so a forget waits for these before it runs (decision G7V6):
 * else a vector for a line it took could be written after its sweep. Each is bounded by the
 * same budget, since its host calls carry it.
 */
const rankingsOut = new Map<string, Set<Promise<unknown>>>();

function noteRanking(workspaceId: string, ranking: Promise<unknown>) {
  const out = rankingsOut.get(workspaceId) ?? new Set<Promise<unknown>>();
  rankingsOut.set(workspaceId, out);
  out.add(ranking);
  void ranking.finally(() => {
    out.delete(ranking);
    if (out.size === 0 && rankingsOut.get(workspaceId) === out) {
      rankingsOut.delete(workspaceId);
    }
  });
}

/**
 * Runs a forget, marked as under way for its workspace until it settles, however it settles. No
 * ranking starts once it is marked, and any still out is waited for first.
 */
export async function whileForgetting<T>(
  workspaceId: string | undefined,
  run: () => Promise<T>
) {
  if (workspaceId === undefined || workspaceId === "") return run();
  forgetting.set(workspaceId, (forgetting.get(workspaceId) ?? 0) + 1);
  try {
    const out = rankingsOut.get(workspaceId);
    if (out) await Promise.allSettled(out);
    return await run();
  } finally {
    const left = (forgetting.get(workspaceId) ?? 1) - 1;
    if (left > 0) forgetting.set(workspaceId, left);
    else forgetting.delete(workspaceId);
  }
}

/** A ranking already under way, and how to wait for it within what is left of its budget. */
export interface EarlyRanking {
  /** The lines, best first, or undefined: never ranked, failed, or past `recallBudgetMs`. */
  readonly settled: () => Promise<readonly number[] | undefined>;
}

const noRanking: EarlyRanking = {
  settled: () => Promise.resolve(undefined),
};

/**
 * Memory search's ranking for this turn's own words, started when its window closes rather than
 * at the turn's start, so it runs beside the waits for triage (SP-R). It takes in what was waiting
 * for their document and reads it by the framework's own key, ranks over the lines a model reads
 * as kept (moments go in sections of their own and are never ranked), and never throws. Whoever
 * calls it has already ruled out a group, a market without personal memory and incognito; a forget
 * under way here rules it out too. Waiting for it never takes longer than `recallBudgetMs` from its
 * start, and past that the turn goes on with no ranking, which is today's fallback (WMS5).
 */
export function beginRanking(input: {
  readonly workspaceId: string;
  readonly subject: SearchSubject;
  /** How to read their own words this turn, once they are known. */
  readonly message: () => Promise<string>;
}): EarlyRanking {
  const { workspaceId } = input;
  if (workspaceId === "" || forgetting.has(workspaceId)) return noRanking;
  const startedAt = performance.now();
  const lines = (async () => {
    const message = await input.message();
    if (message.trim() === "") return undefined;
    const key = profileMemoryKey(workspaceId);
    await takeInWaitingNotes(db, { workspaceId, key });
    const read = await readMemoryDocument(db, key);
    if (!read || forgetting.has(workspaceId)) return undefined;
    const entries = memoryEntries(read.content);
    const ranked = await relevantLines({
      key,
      entries,
      message,
      workspaceId,
      subject: input.subject,
    });
    const kept = new Set(
      entries
        .filter((entry) => entry.moment === undefined)
        .map(({ index }) => index)
    );
    const named = (ranked ?? []).filter((at) => kept.has(at));
    return named.length > 0 ? named : undefined;
  })().catch((cause: unknown) => {
    logFailure("memory early ranking", cause);
    return undefined;
  });
  noteRanking(workspaceId, lines);
  return {
    settled: () => {
      // A ranking already in still counts when the budget has just run out: a timer of 0 fires
      // after the settled promise's own turn.
      const left = Math.max(
        0,
        memorySearchConfig.recallBudgetMs - (performance.now() - startedAt)
      );
      const late = Promise.withResolvers<undefined>();
      const timer = setTimeout(() => {
        late.resolve(undefined);
      }, left);
      return Promise.race([lines, late.promise]).finally(() => {
        clearTimeout(timer);
      });
    },
  };
}

/** The wordings a document has vectors for now, read before a forget so it can count what went. */
export async function vectorKeysOf(key: string) {
  return dbVectorIndex(db)
    .keys(key)
    .catch((cause: unknown) => {
      logFailure("memory vectors read", cause);
      return undefined;
    });
}

/**
 * A forget's own proof for vectors (MS item 6): every row of a wording the document no longer
 * holds goes now, and what is left of those wordings is counted. `removed` counts from `before`, so
 * the rows the document's own write already swept are counted too. Undefined where the sweep could
 * not run, which the receipt then cannot claim.
 */
export async function forgetVectors(
  key: string,
  document: string | null,
  before: readonly string[] | undefined
) {
  try {
    const swept = await sweepMemoryVectors(db, { key, content: document });
    if (!before) return swept;
    const after = new Set(await dbVectorIndex(db).keys(key));
    return {
      removed: before.filter((wording) => !after.has(wording)).length,
      left: swept.left,
    };
  } catch (cause) {
    logFailure("forget memory vectors", cause);
    return undefined;
  }
}
