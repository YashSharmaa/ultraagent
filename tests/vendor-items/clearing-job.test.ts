/**
 * The clearing job end to end (DVC1 to DVC3), on real SQL (PGlite) and the real ElevenLabs voice
 * and sound adapters against a made-up account that already holds items of its owner's:
 *
 * (a) only what the product recorded is ever deleted: the owner's planted item is left alone and
 *     never listed or read, and no call lists anything;
 * (b) a fresh item passes the doctor's check and a 49-hour-old one fails it, by the attestation's
 *     name, as `pnpm ctl doctor` reads it;
 * and what cannot be deleted (a sound effect with no id, a song with no delete) stays kept and
 * counted, a failed delete is tried again on a doubling wait, and an item the vendor has not
 * written yet is not taken as gone.
 *
 * The sound round (SNA5): an isolation is recorded by its `audio-isolation-id` and deleted, read
 * back by a second delete's 404; sound effects and songs are counted apart, never fail the history
 * attestation, are named in the digest past `vendorItems.byHand`, and are marked cleared by hand
 * with `pnpm ctl vendor-items cleared`.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { elevenlabsSoundDefinition } from "@adapters/sound/elevenlabs/definition";
import { vendorItems as vendorItemSettings } from "@config/settings";
import { elevenlabsVoiceDefinition } from "@adapters/voice/elevenlabs/definition";
import {
  createVendorItemJobs,
  elevenlabsForgetters,
  vendorItemQueries,
  vendorItemSink,
} from "@compose/vendor-items";
import type { SoundPort } from "@core/ports/sound";
import {
  byHandNote,
  clearingReport,
  overdueProblem,
} from "@core/vendor-items/clearing";
import type { ClearingLimits, RecordedItem } from "@core/vendor-items/clearing";
import { vendorItems } from "@db/schema/vendor-items";
import { markClearedByHand } from "@db/services/vendor-items";
import { RefusedError, UsageError } from "../../scripts/ctl/errors";
import { runVendorItems } from "../../scripts/ctl/vendor-items";
import { fakeElevenlabsAccount } from "./fake-account";
import { applyVendorItemsTable } from "./table";

const client = new PGlite();
const database = drizzle(client);
const hourMs = 60 * 60 * 1000;

/** The test's own pacing, so a run needs no waiting. */
const limits: ClearingLimits = {
  settleMs: 60_000,
  absentAfterMs: 30 * 60_000,
  batch: 50,
  retryBaseMs: 10 * 60_000,
  retryMostMs: 4 * hourMs,
  keepClearedMs: 7 * 24 * hourMs,
};

/** The default voice is on its own stock list, so this holds before and after SNC's rule. */
const env = {
  ELEVENLABS_API_KEY: "test-key-name-only",
  ELEVENLABS_VOICE_ID: "OwnVoice0001",
  ELEVENLABS_STOCK_VOICES: "OwnVoice0001,StockVoice0001,StockVoice0002",
};

/**
 * A description as the port takes it, typed from the port, so it compiles before and after the
 * port's prompt becomes a checked description ([Review R2]). Only tests stand a text in for a
 * checked one; in production only `core/media/made-sound.ts` makes one.
 */
type Described = Parameters<SoundPort["soundEffect"]>[0]["prompt"];

/** Every description in this file is made up and names no one, so each stands in for a checked one. */
function madeUpHere(_text: string): _text is Described {
  return true;
}

function described(text: string): Described {
  if (!madeUpHere(text)) throw new Error("Not a description of this file's.");
  return text;
}

function readEnv(name: string) {
  return Object.entries(env).find(([key]) => key === name)?.[1];
}

/** The owner's own items, made in the account by hand: never ours. */
const ownersItem = "OwnersOwnItem000001";

let clock = Date.parse("2026-11-17T09:00:00Z");
const now = () => clock;

function world(
  options: { readonly failDeletes?: () => number | undefined } = {}
) {
  const account = fakeElevenlabsAccount({
    owners: [ownersItem],
    failDeletes: options.failDeletes,
  });
  const queries = vendorItemQueries(database);
  const failures: string[] = [];
  const sink = vendorItemSink({
    record: queries.record,
    onError: ({ kind }) => failures.push(kind),
  });
  const deps = {
    env,
    fetch: account.fetch,
    now,
    vendorItems: sink,
    routeFor: () => ({ model: "unused" }),
  };
  const voice = elevenlabsVoiceDefinition.create(deps);
  const sound = elevenlabsSoundDefinition.create(deps);
  const jobs = createVendorItemJobs({
    queries,
    forgetters: {
      elevenlabs: elevenlabsForgetters({
        readEnv,
        fetch: account.fetch,
        now,
      }),
    },
    limits: () => limits,
    now,
  });
  return { account, sink, voice, sound, jobs, failures };
}

const ctl = () => ({ market: "au", signal: AbortSignal.timeout(10_000) });

beforeAll(async () => {
  await applyVendorItemsTable(client);
});

beforeEach(async () => {
  await database.delete(vendorItems);
  clock = Date.parse("2026-11-17T09:00:00Z");
});

afterAll(async () => {
  await client.close();
});

describe("the clearing job deletes what we made and nothing else (a)", () => {
  it("deletes our speech and transcripts by their ids, leaves the owner's item, and lists nothing", async () => {
    const { account, sink, voice, jobs, failures } = world();
    await voice.speak({ text: "A made-up line.", format: "mp3" }, ctl());
    await voice.speak(
      { text: "Another one.", format: "mp3", stockVoice: 1 },
      ctl()
    );
    await voice.transcribe(
      {
        audio: {
          bytes: new Uint8Array([1, 2, 3]),
          mediaType: "audio/mpeg",
          durationMs: 1000,
        },
        timed: true,
      },
      ctl()
    );
    await sink.settled();
    expect(failures).toEqual([]);
    const recorded = await database.select().from(vendorItems);
    expect(recorded.map((row) => row.kind).toSorted()).toEqual([
      "speech",
      "speech",
      "transcript",
    ]);
    // Ids, kinds, environments and times only: the row has no column for anything else.
    expect(Object.keys(recorded[0] ?? {}).toSorted()).toEqual(
      [
        "attempts",
        "clearedAt",
        "id",
        "kind",
        "lastOutcome",
        "madeAt",
        "nextTryAt",
        "place",
        "ref",
        "vendor",
      ].toSorted()
    );
    const ours = new Set(recorded.flatMap((row) => (row.ref ? [row.ref] : [])));
    expect(ours.size).toBe(3);
    expect(account.history.size).toBe(3);

    // Not yet settled: nothing is tried.
    const early = await jobs.sweep();
    expect(early.tried).toBe(0);

    clock += 2 * 60_000;
    const swept = await jobs.sweep();
    expect(swept).toMatchObject({ ran: true, tried: 3, deleted: 3, failed: 0 });
    expect([...account.history]).toEqual([ownersItem]);
    expect(account.transcripts.size).toBe(0);
    // Every call after making named one of our ids; none listed, none touched the owner's item.
    expect(account.beyond(ours)).toEqual([]);
    expect(account.calls.some(({ path }) => path.includes(ownersItem))).toBe(
      false
    );
    expect((await jobs.report()).kept).toBe(0);
  });

  it("keeps a sound effect with no id and a song with no delete, counted, and never calls to delete them", async () => {
    const { account, sink, sound, jobs } = world();
    await sound.soundEffect(
      { prompt: described("a door creaking"), seconds: 2 },
      ctl()
    );
    await sound.music({ prompt: described("calm piano"), seconds: 10 }, ctl());
    await sink.settled();
    clock += 2 * 60_000;
    const before = account.calls.length;
    const swept = await jobs.sweep();
    expect(swept).toMatchObject({ tried: 1, unsupported: 1, deleted: 0 });
    expect(account.calls.length).toBe(before);
    const report = await jobs.report();
    expect(report).toMatchObject({ kept: 2, withoutId: 1, undeletable: 1 });
    expect(report.byKind).toMatchObject({ sound: 1, music: 1 });
  });
});

describe("the doctor's check of the history attestation (b)", () => {
  it("passes on a fresh item and fails on a 49-hour-old one, naming the attestation", async () => {
    const { sink, voice, jobs } = world({ failDeletes: () => 503 });
    await voice.speak({ text: "A made-up line.", format: "mp3" }, ctl());
    await sink.settled();
    expect((await jobs.doctorIssues()).overdue).toBeUndefined();

    clock += 47 * hourMs;
    expect((await jobs.doctorIssues()).overdue).toBeUndefined();

    clock += 2 * hourMs;
    const { overdue } = await jobs.doctorIssues();
    expect(overdue).toContain(
      'Attestation "elevenlabs-history-cleared" does not hold'
    );
    expect(overdue).toContain("49.0 hours ago");
  });

  it("says so through pnpm ctl vendor-items, and exits 1, with no id printed", async () => {
    const { sink, voice } = world();
    await voice.speak({ text: "A made-up line.", format: "mp3" }, ctl());
    await sink.settled();
    const [row] = await database.select().from(vendorItems);
    const printed: string[] = [];
    const context = {
      database,
      readEnv,
      now: () => clock + 49 * hourMs,
      fetch: () => Promise.reject(new Error("The report reaches no vendor.")),
      print: (line: string) => printed.push(line),
    };
    await expect(
      runVendorItems(context, undefined, { json: false })
    ).rejects.toBeInstanceOf(RefusedError);
    expect(printed.join("\n")).toContain(
      "1 items of ours still kept (1 speech)"
    );
    expect(printed.join("\n")).toContain("does not hold");
    expect(printed.join("\n")).not.toContain(row?.ref ?? "no ref");
    const fresh = { ...context, now: () => clock };
    printed.length = 0;
    await runVendorItems(fresh, undefined, { json: false });
    expect(printed.join("\n")).not.toContain("does not hold");
  });
});

describe("what the job does with a delete that does not clear", () => {
  it("tries a failed delete again on a doubling wait, and clears it once the vendor answers", async () => {
    let failing = true;
    const { account, sink, voice, jobs } = world({
      failDeletes: () => (failing ? 503 : undefined),
    });
    await voice.speak({ text: "A made-up line.", format: "mp3" }, ctl());
    await sink.settled();
    clock += 2 * 60_000;
    expect((await jobs.sweep()).failed).toBe(1);
    const [first] = await database.select().from(vendorItems);
    expect(first?.nextTryAt.getTime()).toBe(clock + limits.retryBaseMs);
    clock += limits.retryBaseMs;
    expect((await jobs.sweep()).failed).toBe(1);
    const [second] = await database.select().from(vendorItems);
    expect(second?.nextTryAt.getTime()).toBe(clock + 2 * limits.retryBaseMs);
    expect((await jobs.report()).failing).toBe(1);
    failing = false;
    clock += 2 * limits.retryBaseMs;
    expect((await jobs.sweep()).deleted).toBe(1);
    expect([...account.history]).toEqual([ownersItem]);
  });

  it("does not take an item the vendor has not written yet as gone, until it is old enough", async () => {
    const { account, sink, voice, jobs } = world();
    await voice.speak({ text: "A made-up line.", format: "mp3" }, ctl());
    await sink.settled();
    // The vendor has not written it yet: deletes and reads by its id find nothing.
    const [row] = await database.select().from(vendorItems);
    account.history.delete(row?.ref ?? "");
    clock += 2 * 60_000;
    expect((await jobs.sweep()).failed).toBe(1);
    const [kept] = await database
      .select()
      .from(vendorItems)
      .where(eq(vendorItems.id, row?.id ?? ""));
    expect(kept?.clearedAt).toBeNull();
    clock = (kept?.madeAt.getTime() ?? 0) + limits.absentAfterMs;
    clock = Math.max(clock, kept?.nextTryAt.getTime() ?? 0);
    expect((await jobs.sweep()).absent).toBe(1);
  });

  it("refuses to run with nothing to pace it by, and the doctor hears why", async () => {
    const { jobs } = world();
    const paceless = createVendorItemJobs({
      queries: vendorItemQueries(database),
      forgetters: {},
      limits: () => undefined,
      now,
    });
    expect((await paceless.sweep()).ran).toBe(false);
    expect((await paceless.doctorIssues()).notRunning).toContain("vendorItems");
    expect((await jobs.doctorIssues()).notRunning).toBeUndefined();
  });

  it("records nothing under Zero Retention Mode, which keeps nothing", async () => {
    const account = fakeElevenlabsAccount({ owners: [] });
    const made: unknown[] = [];
    const voice = elevenlabsVoiceDefinition.create({
      env: { ...env, ELEVENLABS_ZERO_RETENTION: "on" },
      fetch: account.fetch,
      now,
      vendorItems: { made: (item) => made.push(item) },
      routeFor: () => ({ model: "unused" }),
    });
    await voice.speak({ text: "A made-up line.", format: "mp3" }, ctl());
    expect(made).toEqual([]);
  });
});

describe("an isolation, by its audio-isolation-id (the sound round, probe c)", () => {
  it("is recorded by that id, and one sweep deletes it, read back by a second delete's 404", async () => {
    const { account, sink, sound, jobs } = world();
    await sound.isolateVoice(
      {
        audio: {
          bytes: new Uint8Array([1, 2, 3]),
          mediaType: "audio/mpeg",
          durationMs: 2_000,
        },
      },
      ctl()
    );
    await sink.settled();
    const [row] = await database.select().from(vendorItems);
    expect(row?.kind).toBe("isolation");
    expect(row?.ref).toMatch(/^iso/u);
    expect(account.isolations.has(row?.ref ?? "")).toBe(true);
    clock += 2 * 60_000;
    const before = account.calls.length;
    expect(await jobs.sweep()).toMatchObject({ tried: 1, deleted: 1 });
    const deletes = account.calls.slice(before);
    expect(deletes).toEqual([
      {
        method: "DELETE",
        path: `/v1/audio-isolation/history/${row?.ref ?? ""}`,
      },
      {
        method: "DELETE",
        path: `/v1/audio-isolation/history/${row?.ref ?? ""}`,
      },
    ]);
    expect(account.isolations.size).toBe(0);
    expect((await jobs.report()).kept).toBe(0);
    expect(account.beyond(new Set([row?.ref ?? ""]))).toEqual([]);
  });
});

describe("sound effects and songs, cleared by hand (SNA5)", () => {
  const hourAgo = (hours: number) => clock - hours * hourMs;
  const item = (
    kind: RecordedItem["kind"],
    hours: number,
    ref?: string
  ): RecordedItem => ({
    kind,
    ref,
    madeAt: hourAgo(hours),
    attempts: 1,
    lastOutcome: ref === undefined ? undefined : "unsupported",
  });

  it("never fail the history attestation, however old, while a speech item 72 hours old does", () => {
    const sound = clearingReport([item("sound", 72), item("music", 72, "s1")]);
    expect(overdueProblem("elevenlabs", sound, clock)).toBeUndefined();
    const speech = clearingReport([
      item("speech", 72, "h1"),
      item("sound", 72),
    ]);
    const problem = overdueProblem("elevenlabs", speech, clock);
    expect(problem).toContain(
      'Attestation "elevenlabs-history-cleared" does not hold'
    );
    // Only the speech item is counted against it, and its age is said.
    expect(problem).toContain("1 items of ours");
    expect(problem).toContain("(speech) made 72.0 hours ago");
  });

  it("are counted apart, with the oldest, in the report", () => {
    const report = clearingReport([
      item("sound", 30),
      item("music", 50, "s1"),
      item("speech", 1, "h1"),
    ]);
    expect(report.byHand).toEqual({ kept: 2, oldestMadeAt: hourAgo(50) });
    expect(report.byJob.kept).toBe(1);
    expect(report.kept).toBe(3);
  });

  it("are named in the digest at 50 items or 14 days, and not below", () => {
    const byHand = vendorItemSettings.byHand;
    expect(byHand).toEqual({ digestAtCount: 50, digestAtDays: 14 });
    const many = (count: number, hours: number) =>
      clearingReport(Array.from({ length: count }, () => item("sound", hours)));
    expect(byHandNote(many(50, 1), clock, byHand)).toContain(
      "50 sound effects and songs"
    );
    expect(byHandNote(many(2, 14 * 24), clock, byHand)).toContain(
      "oldest 14 days"
    );
    expect(byHandNote(many(49, 13 * 24), clock, byHand)).toBeUndefined();
    expect(byHandNote(many(0, 0), clock, byHand)).toBeUndefined();
  });

  it("the doctor passes with month-old sound effects and songs recorded", async () => {
    const { sink, sound, jobs } = world();
    await sound.soundEffect(
      { prompt: described("a door creaking"), seconds: 2 },
      ctl()
    );
    await sound.music({ prompt: described("calm piano"), seconds: 10 }, ctl());
    await sink.settled();
    clock += 30 * 24 * hourMs;
    expect((await jobs.doctorIssues()).overdue).toBeUndefined();
  });

  it("marks only sound and music made before the time given as cleared, by_hand", async () => {
    const { sink, sound, voice } = world();
    await sound.soundEffect(
      { prompt: described("a door creaking"), seconds: 2 },
      ctl()
    );
    await sound.music({ prompt: described("calm piano"), seconds: 10 }, ctl());
    await voice.speak({ text: "A made-up line.", format: "mp3" }, ctl());
    await sink.settled();
    const cut = clock + 60_000;
    clock += 2 * 60_000;
    // One made after the time given: not this.
    await sound.soundEffect(
      { prompt: described("soft rain"), seconds: 2 },
      ctl()
    );
    await sink.settled();
    const marked = await markClearedByHand(database, {
      vendor: "elevenlabs",
      kinds: ["sound", "music"],
      before: cut,
      now: clock,
    });
    expect(marked).toBe(2);
    const rows = await database.select().from(vendorItems);
    const cleared = rows.filter((row) => row.clearedAt !== null);
    expect(cleared.map((row) => row.kind).toSorted()).toEqual([
      "music",
      "sound",
    ]);
    expect(cleared.every((row) => row.lastOutcome === "by_hand")).toBe(true);
    expect(
      rows
        .filter((row) => row.clearedAt === null)
        .map((row) => row.kind)
        .toSorted()
    ).toEqual(["sound", "speech"]);
  });

  it("pnpm ctl vendor-items shows them by hand and clears them with cleared, which needs a reason", async () => {
    const { sink, sound } = world();
    await sound.soundEffect(
      { prompt: described("a door creaking"), seconds: 2 },
      ctl()
    );
    await sink.settled();
    const printed: string[] = [];
    const context = {
      database,
      readEnv,
      now: () => clock + 20 * 24 * hourMs,
      fetch: () =>
        Promise.reject(new Error("Clearing by hand reaches no vendor.")),
      print: (line: string) => printed.push(line),
    };
    // Month-old sound is no reason to exit 1.
    await runVendorItems(context, undefined, { json: false });
    expect(printed.join("\n")).toContain("By hand: 1 sound effects and songs");
    expect(printed.join("\n")).toContain("elevenlabs.io");
    const before = new Date(clock + 60_000).toISOString();
    await expect(
      runVendorItems(context, "cleared", {
        json: false,
        kinds: "sound,music",
        before,
      })
    ).rejects.toBeInstanceOf(UsageError);
    await expect(
      runVendorItems(context, "cleared", {
        json: false,
        kinds: "speech",
        before,
        reason: "Cleared on the website",
      })
    ).rejects.toBeInstanceOf(UsageError);
    // A reason goes on the ledger, which keeps codes only (cold audit 348).
    await expect(
      runVendorItems(context, "cleared", {
        json: false,
        kinds: "sound,music",
        before,
        reason: "Cleared on the website by a founder",
      })
    ).rejects.toBeInstanceOf(UsageError);
    // With no ledger to write to first, nothing is marked. The marking, on the ledger first, is
    // tests/vendor-items/cleared-on-ledger.test.ts, through pnpm ctl on the tree's schema.
    await expect(
      runVendorItems(context, "cleared", {
        json: false,
        kinds: "sound,music",
        before,
        reason: "founder_cleared_on_website",
      })
    ).rejects.toBeInstanceOf(RefusedError);
    printed.length = 0;
    await runVendorItems(context, undefined, { json: false });
    expect(printed.join("\n")).toContain("By hand: 1 sound effects and songs");
  });
});
