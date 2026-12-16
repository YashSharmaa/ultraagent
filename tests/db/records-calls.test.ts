/**
 * OWN2 and OWN7, on real SQL with the tree's migrations. A job's calls of `records` take their
 * places and relayed calls under the job's own lock, so two calls of one step side by side never
 * share a place (every row id of a call carries it) and never pass the job's caps together; a call
 * that used fewer relayed calls than it held gives the rest back. And our reading of what they
 * asked stays on a job that ended until its answer is said, so the answer's shape can read it,
 * and goes at delivery. Made-up words only.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseBrief } from "@core/orchestration/brief";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  forgetInTaskWords,
  markTaskDelivered,
  moveTask,
  noteRecordsRelayed,
  openRootsMentioning,
  readTask,
  releaseRecordsCall,
  reserveRecordsCall,
  settleRecordsCall,
  takeRowThreadRead,
} from "@db/services/tasks";

const client = new PGlite();
const database = drizzle(client);

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
}, 120_000);
afterAll(async () => {
  await client.close();
});

async function aJob(context?: string) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `records-${randomUUID()}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `records-${randomUUID()}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${randomUUID()}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    kind: "research",
    label: "Segments",
    request: "Which sectors should we go after first?",
    assignment: "Rank the sectors.",
    derivedBrief: parseBrief(
      {
        answer: "ranked",
        depth: "analysis",
        goal: "Rank sectors to enter.",
        context,
      },
      { connected: undefined, depth: false }
    ),
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  return { id, userId: identity.userId };
}

const caps = { calls: 3, relayMost: 4 };
let made = 0;
/**
 * A call of its own: its own input and call id, held for a minute from now (RLY23, RLY24). The
 * same `input` again is the same count asked again.
 */
function own(input?: string, at = Date.now()) {
  made += 1;
  return {
    until: at + 60_000,
    input: input ?? `{"source":"mail","n":${String(made)}}`,
    callId: `call_${String(made)}`,
    now: at,
  };
}

describe("a job's records calls, under its lock (OWN2)", () => {
  it("gives calls side by side their own places, and holds the job's calls and relayed calls", async () => {
    const { id: job } = await aJob();
    const side = await Promise.all([
      reserveRecordsCall(database, job, {
        ...caps,
        ...own(),
        relayWanted: 0,
        relayLeast: 0,
      }),
      reserveRecordsCall(database, job, {
        ...caps,
        ...own(),
        relayWanted: 0,
        relayLeast: 0,
      }),
    ]);
    expect(
      side
        .map((one) => (one !== undefined && "place" in one ? one.place : 0))
        .toSorted((a, b) => a - b)
    ).toEqual([1, 2]);
    // Two that each want three relayed calls of the four: the first takes three, and the one
    // left is too few for the second.
    const { id: relayJob } = await aJob();
    const [a, b] = await Promise.all([
      reserveRecordsCall(database, relayJob, {
        ...caps,
        ...own(),
        relayWanted: 3,
        relayLeast: 2,
      }),
      reserveRecordsCall(database, relayJob, {
        ...caps,
        ...own(),
        relayWanted: 3,
        relayLeast: 2,
      }),
    ]);
    const granted = [a, b].map((one) =>
      one !== undefined && "relayCalls" in one ? one.relayCalls : one?.refused
    );
    expect(
      granted.toSorted((one, other) => String(one).localeCompare(String(other)))
    ).toEqual([3, "relay"]);
    const first = [a, b].find(
      (one) => one !== undefined && "relayCalls" in one && one.relayCalls === 3
    );
    if (first === undefined || !("place" in first)) throw new Error("no call");
    // What a call did not use goes back to the job.
    await settleRecordsCall(database, relayJob, {
      place: first.place,
      relayCalls: 2,
    });
    expect(
      await reserveRecordsCall(database, relayJob, {
        ...caps,
        ...own(),
        relayWanted: 2,
        relayLeast: 2,
      })
    ).toEqual({ place: 2, relayCalls: 2, afterDeath: false });
    expect(
      await reserveRecordsCall(database, relayJob, {
        ...caps,
        ...own(),
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ place: 3, relayCalls: 0, afterDeath: false });
    expect(
      await reserveRecordsCall(database, relayJob, {
        ...caps,
        ...own(),
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ refused: "calls" });
  });
});

describe("a records call whose process died while it read (RLY23, RLY24)", () => {
  // The live job of 2026-12-04: a mail count held three of the job's four relayed calls, began
  // one, and its process was killed for memory. The count after the restart was refused in 97 ms
  // with nothing read, the three still held, and the answer came back partial.
  it("gives back what it held and never began once its step is taken back, reads once more, and is not made a third time", async () => {
    const { id: job } = await aJob();
    const dead = own('{"source":"mail","from":"2025-12-04"}');
    const held = await reserveRecordsCall(database, job, {
      ...caps,
      ...dead,
      relayWanted: 3,
      relayLeast: 2,
    });
    expect(held).toEqual({ place: 1, relayCalls: 3, afterDeath: false });
    // One relayed call begun, written before it was made.
    await noteRecordsRelayed(database, job, { place: 1, begun: 1 });
    // Its step's recovery ends it abandoned.
    expect(await releaseRecordsCall(database, job, dead.callId)).toBe(true);
    expect(await releaseRecordsCall(database, job, dead.callId)).toBe(false);
    // Another count gets what the dead one never began: three of the four.
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(),
        relayWanted: 3,
        relayLeast: 2,
      })
    ).toEqual({ place: 2, relayCalls: 3, afterDeath: false });
    // The same count again is made once more (RLY58): a deploy's restart stops a call as surely
    // as its own read, and one death is not a loop. It is told it died before, to ask for less.
    const again = own(dead.input);
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...again,
        relayWanted: 1,
        relayLeast: 0,
      })
    ).toEqual({ place: 3, relayCalls: 0, afterDeath: true });
    // It dies too: that is the read taking its process down, and a third try is refused.
    expect(await releaseRecordsCall(database, job, again.callId)).toBe(true);
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(dead.input),
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ refused: "rerun" });
  });

  it("counts a hold nothing settled past its own time at the relayed calls it began", async () => {
    const { id: job } = await aJob();
    const start = Date.now();
    const lost = own(undefined, start);
    await reserveRecordsCall(database, job, {
      ...caps,
      ...lost,
      relayWanted: 3,
      relayLeast: 2,
    });
    await noteRecordsRelayed(database, job, { place: 1, begun: 1 });
    // While its hold lasts, it holds its three: one is left, too few for a mail count.
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(undefined, start + 1000),
        relayWanted: 3,
        relayLeast: 2,
      })
    ).toEqual({ refused: "relay" });
    // Past it, only the one it began.
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(undefined, start + 61_000),
        relayWanted: 3,
        relayLeast: 2,
      })
    ).toEqual({ place: 2, relayCalls: 3, afterDeath: false });
  });

  it("settles a call that ran to its end, so the same count may be asked again", async () => {
    const { id: job } = await aJob();
    const done = own('{"source":"calendar","from":"2026-09-01"}');
    await reserveRecordsCall(database, job, {
      ...caps,
      ...done,
      relayWanted: 2,
      relayLeast: 1,
    });
    // The same count while it is open, as one whose settle was never written stays (RLY58), is
    // no death: it is made, on the job's caps.
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(done.input),
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ place: 2, relayCalls: 0, afterDeath: false });
    await settleRecordsCall(database, job, { place: 1, relayCalls: 2 });
    expect(await releaseRecordsCall(database, job, done.callId)).toBe(false);
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(done.input),
        relayWanted: 2,
        relayLeast: 1,
      })
    ).toEqual({ place: 3, relayCalls: 2, afterDeath: false });
    // What the job keeps of a call is digests and numbers alone, never its words.
    const kept = (await readTask(database, job))?.readableAddresses ?? [];
    expect(kept.join(" ")).not.toMatch(/calendar|2026-09-01|call_/u);
  });
});

describe("our reading of what they asked, kept until it is said (OWN7)", () => {
  it("stays on a job that ended until its answer is delivered, so the shape it reads is there", async () => {
    const { id: job } = await aJob();
    for (const to of ["running", "judging", "done"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each move after the one before it.
      await moveTask(database, { taskId: job, to, now: Date.now() });
    }
    const ended = await readTask(database, job);
    expect(ended?.assignment).toBe("");
    expect(ended?.derivedBrief?.depth).toBe("analysis");
    await markTaskDelivered(database, { rootId: job, now: Date.now() });
    expect((await readTask(database, job))?.derivedBrief).toBeNull();
  });
  it("goes with a forget of what it says, and stops open work it holds that for", async () => {
    const { id: job, userId } = await aJob(
      "A board advisor at Lumenhall Dental in Sydney."
    );
    expect(
      await openRootsMentioning(database, { userId, terms: ["Lumenhall"] })
    ).toEqual([job]);
    await forgetInTaskWords(database, {
      userId,
      terms: ["Lumenhall"],
      without: (text) => text.replaceAll("Lumenhall", ""),
    });
    expect((await readTask(database, job))?.derivedBrief).toBeNull();
  });
});

describe("a listed row's own thread after a count, under the job's lock (QCN35)", () => {
  it("takes at most the job's reads side by side, reads one again freely, and keeps the records calls' places", async () => {
    const { id: job } = await aJob();
    await reserveRecordsCall(database, job, {
      ...caps,
      ...own(),
      relayWanted: 0,
      relayLeast: 0,
    });
    // Four different threads at once, three allowed: exactly one is refused.
    const taken = await Promise.all(
      ["t-a", "t-b", "t-c", "t-d"].map((thread) =>
        takeRowThreadRead(database, job, { thread, most: 3 })
      )
    );
    expect(taken.filter((one) => one === true)).toHaveLength(3);
    expect(taken.filter((one) => one === false)).toHaveLength(1);
    const again = ["t-a", "t-b", "t-c", "t-d"].find(
      (_, at) => taken[at] === true
    );
    // One already read is read again freely; a new one is not.
    expect(
      await takeRowThreadRead(database, job, { thread: again ?? "", most: 3 })
    ).toBe(true);
    expect(
      await takeRowThreadRead(database, job, { thread: "t-e", most: 3 })
    ).toBe(false);
    // The records call's place is still the job's: the next call takes place 2.
    const next = await reserveRecordsCall(database, job, {
      ...caps,
      ...own(),
      relayWanted: 0,
      relayLeast: 0,
    });
    expect(next !== undefined && "place" in next ? next.place : 0).toBe(2);
    expect(
      await takeRowThreadRead(database, randomUUID(), {
        thread: "t-a",
        most: 3,
      })
    ).toBeUndefined();
  });
});

describe("a records call taken back while its process still ran (cold check, RLY23, RLY24)", () => {
  // A step's recovery ends a call abandoned whenever its model run is superseded, and nothing proves
  // the process that ran it is gone: one slow or stalled may still be reading. What it goes on to
  // begin must still count against the job's relayed calls, or the job's cap of four is passed.
  it("still counts the relayed calls a released call goes on to begin and settle, so the job's cap holds", async () => {
    const { id: job } = await aJob();
    const slow = own('{"source":"mail","from":"2025-12-04","slow":1}');
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...slow,
        relayWanted: 3,
        relayLeast: 2,
      })
    ).toEqual({ place: 1, relayCalls: 3, afterDeath: false });
    await noteRecordsRelayed(database, job, { place: 1, begun: 1 });
    expect(await releaseRecordsCall(database, job, slow.callId)).toBe(true);
    // The process was alive after all: it begins its second and third, and settles at three.
    await noteRecordsRelayed(database, job, { place: 1, begun: 2 });
    await noteRecordsRelayed(database, job, { place: 1, begun: 3 });
    await settleRecordsCall(database, job, { place: 1, relayCalls: 3 });
    // Three of the job's four were made: a mail count (least two) has no room left.
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(),
        relayWanted: 3,
        relayLeast: 2,
      })
    ).toEqual({ refused: "relay" });
    // Its one death is on the job: the same count asked again is read once more, told so.
    expect(
      await reserveRecordsCall(database, job, {
        ...caps,
        ...own(slow.input),
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ place: 2, relayCalls: 0, afterDeath: true });
  });
});

describe("a death is forgiven once, on every source (cold check, RLY58)", () => {
  const roomy = { ...caps, calls: 6 };

  it("reads a Gmail count again after a deploy's restart, and again after that read settled", async () => {
    const { id: job } = await aJob();
    const gmail = '{"source":"mail","from":"2025-12-04","provider":"google"}';
    const first = own(gmail);
    expect(
      await reserveRecordsCall(database, job, {
        ...roomy,
        ...first,
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ place: 1, relayCalls: 0, afterDeath: false });
    expect(await releaseRecordsCall(database, job, first.callId)).toBe(true);
    const again = own(gmail);
    expect(
      await reserveRecordsCall(database, job, {
        ...roomy,
        ...again,
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ place: 2, relayCalls: 0, afterDeath: true });
    await settleRecordsCall(database, job, { place: 2, relayCalls: 0 });
    // A late recovery of the settled call finds nothing in flight: no second death.
    expect(await releaseRecordsCall(database, job, again.callId)).toBe(false);
    expect(
      await reserveRecordsCall(database, job, {
        ...roomy,
        ...own(gmail),
        relayWanted: 0,
        relayLeast: 0,
      })
    ).toEqual({ place: 3, relayCalls: 0, afterDeath: true });
  });

  it("refuses no re-run where a settle write failed with the process alive, and counts its relayed calls once", async () => {
    const { id: job } = await aJob();
    const relayed =
      '{"source":"mail","from":"2025-11-04","provider":"microsoft"}';
    const at = Date.now();
    const one = { ...own(relayed, at), until: at + 1_000 };
    expect(
      await reserveRecordsCall(database, job, {
        ...roomy,
        ...one,
        relayWanted: 3,
        relayLeast: 2,
      })
    ).toEqual({ place: 1, relayCalls: 3, afterDeath: false });
    await noteRecordsRelayed(database, job, { place: 1, begun: 2 });
    // Its settle never landed: the marker stays open. Past its hold, the same count reads, on
    // the four relayed calls less the two it began.
    expect(
      await reserveRecordsCall(database, job, {
        ...roomy,
        ...own(relayed, at + 5_000),
        relayWanted: 3,
        relayLeast: 2,
      })
    ).toEqual({ place: 2, relayCalls: 2, afterDeath: false });
  });
});
