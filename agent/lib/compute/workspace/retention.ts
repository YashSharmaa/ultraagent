/**
 * The workspace's days, kept by the reaper's hourly pass (decision HX161, amended by finding 111):
 * a file they sent goes 7 days after it arrived, however lately it was used, as the published
 * schedule says; a made file a job used again is kept from that use.
 *
 * - **Job records** (`jobs/`) go 7 days after they last changed; a job that lost its machine is
 *   told until when it can still be picked up, on its card, once, a day before (the dated line).
 * - **Kept originals** go 7 days after they arrived (their manifest's `keptAt`): a use is
 *   recorded but never keeps one longer, and their bytes are written onto themselves (SR8) only
 *   while that day is more than a day off; **made files** kept longer because a job used them
 *   again are written onto themselves before the bucket's own rule could take them.
 * - **A project's account marks** go with the project.
 *
 * A legal hold keeps whatever it covers. It reads keys, sizes and times, and says how many.
 */
import {
  keptUntilOf,
  noticeOwed,
  resumableStage,
} from "@core/compute/workspace";
import { z } from "zod";
import { originalLimits } from "@core/media/originals";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { madeFilesToRefresh } from "@db/services/workspace";
import { logFailure } from "@agent/lib/messaging/trace";
import { jobsPrefixOf } from "../snapshot";
import { lastUsesIn } from "./places";
import { readJobRecord, writeJobRecord } from "./records";
import type { PlaceJobStep } from "./watch";

const dayMs = 86_400_000;
/** A file's bytes are refreshed once they are this old and it is still kept: before day 7. */
const refreshAfterMs = 5 * dayMs;
/** What the reaper copies through this process at once. Larger ones are the runner store's. */
const refreshMaxBytes = 64 * 1024 * 1024;
const batch = 200;

type Store = Pick<BlobPort, "list" | "get" | "put" | "delete" | "deletePrefix">;

function controlFor(market: string): Ctl {
  return { market, signal: AbortSignal.timeout(60_000) };
}

/**
 * Long jobs' records past their days, in one market's bucket, and the dated line for a job that
 * lost its machine and can still be picked up. Marks (`c-`) stay: they go with their project.
 */
export async function expireJobRecords(input: {
  readonly store: Store;
  readonly market: string;
  readonly now: number;
  /** Prefixes a legal hold keeps. */
  readonly keep: readonly string[];
  readonly place?: PlaceJobStep | undefined;
  readonly zoneOf?:
    | ((taskId: string) => Promise<string | undefined>)
    | undefined;
}) {
  const ctl = controlFor(input.market);
  const entries = (await input.store.list("jobs", ctl)).filter((entry) =>
    entry.key.slice(entry.key.lastIndexOf("/") + 1).startsWith("r-")
  );
  let expired = 0;
  let noticed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One record at a time, on one store. */
  for (const entry of entries) {
    if (input.keep.some((prefix) => entry.key.startsWith(`${prefix}/`)))
      continue;
    const keptUntil = keptUntilOf(entry.modifiedAt);
    if (keptUntil <= input.now) {
      try {
        await input.store.delete(entry.key, ctl);
        expired += 1;
      } catch (cause) {
        logFailure("workspace job record expire", cause);
      }
      continue;
    }
    if (input.place === undefined) continue;
    const record = await readJobRecord(input.store, entry.key, ctl);
    if (
      record?.state !== "lost" ||
      !noticeOwed({ keptUntil, now: input.now, noticedAt: record.noticedAt })
    ) {
      continue;
    }
    try {
      const zone = await input.zoneOf?.(record.taskId);
      await input.place(record.taskId, resumableStage(keptUntil, zone));
      // Written without moving its days: the notice is not a use.
      await writeJobRecord(
        input.store,
        entry.key,
        { ...record, noticedAt: input.now },
        ctl
      );
      noticed += 1;
    } catch (cause) {
      logFailure("workspace job notice", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { expired, noticed };
}

/** A kept original's arrival: its manifest's `keptAt`, which a use never moves (finding 111). */
export async function arrivalOf(
  store: Pick<BlobPort, "get">,
  folder: string,
  ctl: Ctl
) {
  try {
    const bytes = await store.get(`${folder}/m`, ctl);
    if (bytes === undefined) return undefined;
    const parsed = arrivalSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes))
    );
    return parsed.success ? parsed.data.keptAt : undefined;
  } catch (cause) {
    logFailure("compute reaper original arrival", cause);
    return undefined;
  }
}

const arrivalSchema = z.looseObject({ keptAt: z.number().int().nonnegative() });

/**
 * Kept originals used again within their days whose bytes are old enough for the bucket's own rule
 * to take them first: each is written onto itself (SR8). The manifest is left alone, so a refresh
 * never reads as a use. Large parts wait for the runner's store, as a project's large copy does.
 * Never one whose arrival is a day or less from its last day, which the reaper takes 7 days after
 * it arrived whatever its use (finding 111): written again, it would outlive that promise.
 */
export async function refreshUsedOriginals(input: {
  readonly store: Store;
  readonly market: string;
  readonly now: number;
}) {
  const ctl = controlFor(input.market);
  const entries = await input.store.list("originals", ctl);
  const uses = lastUsesIn(entries);
  const arrivals = new Map<string, number | undefined>();
  let refreshed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One object at a time, in memory once. */
  for (const entry of entries) {
    if (refreshed >= batch) break;
    const slash = entry.key.lastIndexOf("/");
    const folder = entry.key.slice(0, slash);
    if (entry.key.slice(slash + 1) === "m") continue;
    const used = uses.get(folder) ?? 0;
    if (
      keptUntilOf(used) <= input.now ||
      input.now - entry.modifiedAt < refreshAfterMs ||
      entry.bytes > refreshMaxBytes
    ) {
      continue;
    }
    if (!arrivals.has(folder)) {
      arrivals.set(folder, await arrivalOf(input.store, folder, ctl));
    }
    const arrived = arrivals.get(folder);
    if (
      arrived === undefined ||
      input.now - arrived >= (originalLimits.keepDays - 1) * dayMs
    ) {
      continue;
    }
    try {
      const bytes = await input.store.get(entry.key, ctl);
      if (bytes === undefined) continue;
      await input.store.put(
        entry.key,
        bytes,
        { mediaType: "application/octet-stream" },
        ctl
      );
      refreshed += 1;
    } catch (cause) {
      logFailure("workspace original refresh", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return refreshed;
}

/**
 * Made files kept past their first days because a job used them again (HX161), whose bytes are
 * old enough for the bucket's own rule: each is written onto itself, once it is due.
 */
export async function refreshUsedMadeFiles(input: {
  readonly storeFor: (market: string) => Store;
  readonly now: number;
}) {
  const rows = await madeFilesToRefresh(db, {
    writtenBefore: new Date(input.now - refreshAfterMs),
    keptPast: new Date(input.now + dayMs),
    limit: batch,
  });
  let refreshed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time, in memory once. */
  for (const row of rows) {
    if (row.bytes > refreshMaxBytes) continue;
    const store = input.storeFor(row.market);
    const ctl = controlFor(row.market);
    try {
      const folder = row.blobKey.slice(0, row.blobKey.lastIndexOf("/"));
      const written = (await store.list(folder, ctl)).find(
        (entry) => entry.key === row.blobKey
      );
      if (!written || input.now - written.modifiedAt < refreshAfterMs) continue;
      const bytes = await store.get(row.blobKey, ctl);
      if (bytes === undefined) continue;
      await store.put(row.blobKey, bytes, { mediaType: row.mediaType }, ctl);
      refreshed += 1;
    } catch (cause) {
      logFailure("workspace made file refresh", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return refreshed;
}

/** A project's account marks, gone with it (HX167). */
export async function forgetAccountMarks(input: {
  readonly store: Pick<BlobPort, "list" | "delete">;
  readonly conversationId: string;
  readonly ctl: Ctl;
}) {
  const marks = (
    await input.store.list(jobsPrefixOf(input.conversationId), input.ctl)
  ).filter((entry) =>
    entry.key.slice(entry.key.lastIndexOf("/") + 1).startsWith("c-")
  );
  await Promise.all(
    marks.map((mark) => input.store.delete(mark.key, input.ctl))
  );
  return marks.length;
}
