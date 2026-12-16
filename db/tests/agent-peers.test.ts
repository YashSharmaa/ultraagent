/**
 * What A2A keeps, on real SQL (agent protocols, P4 and P5; AGB-p4-p5-1): a handle is off until
 * turned on, random, its owner's alone, and gone at once when turned off; a blocked agent is kept
 * by origin; a calling agent's token id is good once; the same message from the same agent is one
 * request; an agent reads and cancels only its own task, and only while it waits; the person
 * answers once; the chat that was told of a request is tainted once; keys are pinned per person
 * and domain; and everything goes at its end and with an erasure, beside other services' rows.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { verification } from "@db/schema/auth";
import {
  allowBot,
  answerRequest,
  blockPeer,
  businessErrandOf,
  changeBusinessErrand,
  keepBusinessErrand,
  moveBusinessTarget,
  tableAskedOf,
  tableAskOf,
  cancelPeerTask,
  eraseAgentPeersOf,
  handleOf,
  keepMeetErrand,
  keepRequest,
  moveMeetErrand,
  noteRequestTold,
  ownerOfHandle,
  peerTaskOf,
  pinKeys,
  pinnedKeysOf,
  purgeEndedAgentPeers,
  requestOf,
  requestsOf,
  spendTokenId,
  takePeerTurn,
  takeTaintFromPeerRequests,
  turnHandleOff,
  turnHandleOn,
} from "@db/services/agent-peers";

const client = new PGlite();
const database = drizzle(client);
const start = Date.parse("2026-11-25T12:00:00Z");
const at = (seconds: number) => new Date(start + seconds * 1000);
const peer = "https://agents.peer.example";
const conversationId = "0f0e0d0c-0b0a-4908-8706-050403020100";

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(verification);
});

afterAll(async () => {
  await client.close();
});

async function request(handle: string, messageId = "m1", userId = "owner") {
  const kept = await keepRequest(database, {
    userId,
    handle,
    peerOrigin: peer,
    messageId,
    skill: "request-meeting",
    text: "Thursday at 3?",
    contextId: undefined,
    now: at(0),
    days: 30,
  });
  if (!kept) throw new Error("not kept");
  return kept;
}

describe("a person's handle (AGP5)", () => {
  it("is off until turned on, then random, theirs, the same while on, and gone when turned off", async () => {
    expect(await handleOf(database, "owner", at(0))).toBe(undefined);
    const handle = await turnHandleOn(database, {
      userId: "owner",
      now: at(0),
      days: 365,
    });
    expect(handle).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(
      await turnHandleOn(database, { userId: "owner", now: at(1), days: 365 })
    ).toBe(handle);
    const other = await turnHandleOn(database, {
      userId: "someone",
      now: at(0),
      days: 365,
    });
    expect(other).not.toBe(handle);
    expect(await ownerOfHandle(database, handle, at(2))).toEqual({
      userId: "owner",
      blocked: [],
      bots: [],
    });
    expect(await turnHandleOff(database, "owner")).toBe(true);
    expect(await ownerOfHandle(database, handle, at(3))).toBe(undefined);
    expect(await ownerOfHandle(database, other, at(3))).toMatchObject({
      userId: "someone",
    });
    // A new one is a new address: the old one never comes back.
    const again = await turnHandleOn(database, {
      userId: "owner",
      now: at(4),
      days: 365,
    });
    expect(again).not.toBe(handle);
  });

  it("ends at its time, and is never found for anything that is not a handle", async () => {
    const handle = await turnHandleOn(database, {
      userId: "owner",
      now: at(0),
      days: 1,
    });
    expect(await ownerOfHandle(database, handle, at(86_401))).toBe(undefined);
    expect(await ownerOfHandle(database, "%", at(0))).toBe(undefined);
    expect(await ownerOfHandle(database, "a2a:handle:%", at(0))).toBe(
      undefined
    );
  });

  it("keeps the agents they blocked, by origin, once each", async () => {
    expect(
      await blockPeer(database, { userId: "owner", origin: peer, now: at(0) })
    ).toBe(false);
    const handle = await turnHandleOn(database, {
      userId: "owner",
      now: at(0),
      days: 365,
    });
    expect(
      await blockPeer(database, { userId: "owner", origin: peer, now: at(1) })
    ).toBe(true);
    expect(
      await blockPeer(database, { userId: "owner", origin: peer, now: at(2) })
    ).toBe(true);
    expect((await ownerOfHandle(database, handle, at(3)))?.blocked).toEqual([
      peer,
    ]);
  });
});

describe("a calling agent's token", () => {
  it("is good once, by its origin and id", async () => {
    const spend = (origin: string) =>
      spendTokenId(database, {
        origin,
        jti: "j".repeat(24),
        expiresAt: at(300),
        now: at(0),
      });
    expect(await spend(peer)).toBe(true);
    expect(await spend(peer)).toBe(false);
    expect(await spend("https://other.example")).toBe(true);
  });
});

describe("a request another agent sent", () => {
  it("is one request however often the same message is sent", async () => {
    const first = await request("H".repeat(22));
    const again = await request("H".repeat(22));
    expect(first.fresh).toBe(true);
    expect(again).toEqual({ taskId: first.taskId, fresh: false });
    const other = await request("H".repeat(22), "m2");
    expect(other.taskId).not.toBe(first.taskId);
  });

  it("is read and cancelled only by the agent that sent it, to that handle, while it waits", async () => {
    const handle = "H".repeat(22);
    const { taskId } = await request(handle);
    const where = { taskId, handle, peerOrigin: peer, now: at(1) };
    expect(await peerTaskOf(database, where)).toMatchObject({
      state: "submitted",
      contextId: taskId,
    });
    expect(
      await peerTaskOf(database, {
        ...where,
        peerOrigin: "https://other.example",
      })
    ).toBe(undefined);
    expect(
      await peerTaskOf(database, { ...where, handle: "G".repeat(22) })
    ).toBe(undefined);
    expect(
      await cancelPeerTask(database, {
        ...where,
        peerOrigin: "https://other.example",
      })
    ).toBe(undefined);
    expect(await cancelPeerTask(database, where)).toMatchObject({
      state: "canceled",
    });
    expect(await cancelPeerTask(database, where)).toBe("not_cancelable");
  });

  it("takes the person's answer once, and only theirs", async () => {
    const { taskId } = await request("H".repeat(22));
    expect(
      await answerRequest(database, {
        userId: "someone",
        taskId,
        reply: "No",
        now: at(1),
      })
    ).toBe(undefined);
    expect(
      await answerRequest(database, {
        userId: "owner",
        taskId,
        reply: "3 works.",
        now: at(2),
      })
    ).toMatchObject({ state: "completed", reply: "3 works." });
    expect(
      await answerRequest(database, {
        userId: "owner",
        taskId,
        reply: undefined,
        now: at(3),
      })
    ).toBe("answered");
    expect(
      await requestOf(database, { userId: "owner", taskId, now: at(4) })
    ).toMatchObject({
      state: "completed",
    });
    expect(
      await requestOf(database, { userId: "someone", taskId, now: at(4) })
    ).toBe(undefined);
  });

  it("is listed for its person, newest first, waiting ones alone when asked", async () => {
    const first = await request("H".repeat(22), "m1");
    await request("H".repeat(22), "m2");
    await request("H".repeat(22), "m3", "someone");
    await answerRequest(database, {
      userId: "owner",
      taskId: first.taskId,
      reply: undefined,
      now: at(1),
    });
    const all = await requestsOf(database, {
      userId: "owner",
      now: at(2),
      limit: 10,
      waitingOnly: false,
    });
    expect(all).toHaveLength(2);
    const waiting = await requestsOf(database, {
      userId: "owner",
      now: at(2),
      limit: 10,
      waitingOnly: true,
    });
    expect(waiting.map((one) => one.state)).toEqual(["submitted"]);
  });

  it("taints the chat it was told in once (AGP5)", async () => {
    const { taskId } = await request("H".repeat(22));
    expect(await takeTaintFromPeerRequests(database, conversationId)).toBe(
      false
    );
    await noteRequestTold(database, { taskId, conversationId, now: at(1) });
    expect(await takeTaintFromPeerRequests(database, conversationId)).toBe(
      true
    );
    expect(await takeTaintFromPeerRequests(database, conversationId)).toBe(
      false
    );
    // The record still reads after its taint was taken.
    expect(
      await requestOf(database, { userId: "owner", taskId, now: at(2) })
    ).toMatchObject({
      state: "submitted",
    });
  });
});

describe("keys pinned per domain (P5)", () => {
  it("are kept per person and domain, and replaced whole", async () => {
    const pin = (userId: string, x: string) =>
      pinKeys(database, {
        userId,
        domain: "peer.example",
        keys: [{ kid: "k", x }],
        now: at(0),
        days: 365,
      });
    expect(
      await pinnedKeysOf(database, {
        userId: "owner",
        domain: "peer.example",
        now: at(0),
      })
    ).toBe(undefined);
    await pin("owner", "x1");
    await pin("someone", "x9");
    await pin("owner", "x2");
    expect(
      await pinnedKeysOf(database, {
        userId: "owner",
        domain: "peer.example",
        now: at(1),
      })
    ).toEqual([{ kid: "k", x: "x2" }]);
  });
});

describe("retention and erasure", () => {
  it("purges what ended and erases what names them, and leaves other services' rows alone", async () => {
    await database.insert(verification).values([
      {
        id: "web",
        identifier: "web-sign-in:x",
        value: "not json",
        expiresAt: at(-10),
      },
      {
        id: "mcp",
        identifier: "mcp-oauth:grant:owner:g",
        value: '{"userId":"owner"}',
        expiresAt: at(9999),
      },
    ]);
    await turnHandleOn(database, { userId: "owner", now: at(0), days: 365 });
    await request("H".repeat(22));
    await spendTokenId(database, {
      origin: peer,
      jti: "j".repeat(24),
      expiresAt: at(10),
      now: at(0),
    });
    await pinKeys(database, {
      userId: "owner",
      domain: "peer.example",
      keys: [{ kid: "k", x: "x" }],
      now: at(0),
      days: 365,
    });
    await turnHandleOn(database, { userId: "someone", now: at(0), days: 365 });
    expect(await purgeEndedAgentPeers(database, at(60))).toBe(1);
    expect(await eraseAgentPeersOf(database, "owner")).toBe(3);
    const left = await database
      .select({ id: verification.identifier })
      .from(verification);
    expect(
      left
        .map((row) => row.id.split(":")[0] ?? "")
        .toSorted((a, b) => a.localeCompare(b))
    ).toEqual(["a2a", "mcp-oauth", "web-sign-in"]);
  });
});

describe("a find-time errand (AGR-s1-2)", () => {
  const errand = (userId = "owner", target = "assist.example", seconds = 0) =>
    keepMeetErrand(database, {
      userId,
      route: "agent",
      who: "Priya",
      target,
      minutes: 30,
      slots: ["2026-12-01T04:30:00.000Z"],
      now: at(seconds),
      days: 14,
      most: 3,
    });

  it("is kept at found, its owner's alone, and goes at its end", async () => {
    const kept = await errand();
    expect(kept).toMatchObject({
      stage: "found",
      route: "agent",
      who: "Priya",
    });
    const move = (userId: string, seconds: number) =>
      moveMeetErrand(database, {
        userId,
        route: "agent",
        target: "assist.example",
        stage: "asked",
        now: at(seconds),
      });
    expect(await move("other", 1)).toBeUndefined();
    expect(await move("owner", 15 * 86_400)).toBeUndefined();
    expect(await move("owner", 1)).toMatchObject({
      id: kept.id,
      stage: "asked",
    });
  });

  it("moves on its newest open one on that route to that target, and never an ended one", async () => {
    const older = await errand("owner", "assist.example", 0);
    const newer = await errand("owner", "assist.example", 10);
    const moved = await moveMeetErrand(database, {
      userId: "owner",
      route: "agent",
      target: "assist.example",
      stage: "asked",
      now: at(20),
    });
    expect(moved).toMatchObject({ id: newer.id, stage: "asked" });
    const answered = await moveMeetErrand(database, {
      userId: "owner",
      route: "agent",
      target: "assist.example",
      stage: "answered",
      now: at(30),
    });
    expect(answered).toMatchObject({ id: newer.id, stage: "answered" });
    // The newer one has ended, so the next answer moves the older one, still open.
    const next = await moveMeetErrand(database, {
      userId: "owner",
      route: "agent",
      target: "assist.example",
      stage: "declined",
      now: at(40),
    });
    expect(next).toMatchObject({ id: older.id, stage: "declined" });
    expect(
      await moveMeetErrand(database, {
        userId: "owner",
        route: "agent",
        target: "assist.example",
        stage: "asked",
        now: at(50),
      })
    ).toBeUndefined();
    // Another person's, another route's or another target's is never moved.
    await errand("other", "assist.example", 60);
    expect(
      await moveMeetErrand(database, {
        userId: "owner",
        route: "email",
        target: "assist.example",
        stage: "asked",
        now: at(70),
      })
    ).toBeUndefined();
  });

  it("keeps at most the cap for a person, the oldest going first, and goes with an erasure", async () => {
    const first = await errand("owner", "a.example", 0);
    await errand("owner", "b.example", 1);
    await errand("owner", "c.example", 2);
    await errand("owner", "d.example", 3);
    const left = await database.select().from(verification);
    expect(left).toHaveLength(3);
    expect(JSON.stringify(left)).not.toContain(first.id);
    await errand("other", "a.example", 5);
    expect(await eraseAgentPeersOf(database, "owner")).toBe(3);
    expect(await database.select().from(verification)).toHaveLength(1);
  });
});

describe("an errand with businesses (AGR-s2-2)", () => {
  const kept = (userId: string, seconds: number, kind = "quote" as const) =>
    keepBusinessErrand(database, {
      userId,
      kind,
      what: "fixing the geyser",
      targets: [
        {
          route: "agent",
          target: "a.example",
          label: "a.example",
          stage: "found",
        },
        {
          route: "email",
          target: "b@b.example",
          label: "b@b.example",
          stage: "found",
        },
      ],
      now: at(seconds),
      days: 30,
      most: 3,
    });

  it("is its owner's alone, and moves the newest open business on its route", async () => {
    const errand = await kept("owner", 0);
    expect(
      await businessErrandOf(database, {
        userId: "other",
        id: errand.id,
        now: at(1),
      })
    ).toBe(undefined);
    const moved = await moveBusinessTarget(database, {
      userId: "owner",
      route: "agent",
      target: "a.example",
      stage: "asked",
      now: at(2),
    });
    expect(moved?.targets.map((one) => one.stage)).toEqual(["asked", "found"]);
    // Another person's send moves nothing of theirs, and a business on another route is not it.
    expect(
      await moveBusinessTarget(database, {
        userId: "other",
        route: "agent",
        target: "a.example",
        stage: "declined",
        now: at(3),
      })
    ).toBe(undefined);
    expect(
      await moveBusinessTarget(database, {
        userId: "owner",
        route: "agent",
        target: "b@b.example",
        stage: "declined",
        now: at(3),
      })
    ).toBe(undefined);
    expect(
      await changeBusinessErrand(database, {
        userId: "other",
        id: errand.id,
        now: at(4),
        change: () => [],
      })
    ).toBe(undefined);
  });

  it("says where a table's ask of a place's agent stands, keeps at most the cap, and goes with an erasure", async () => {
    await keepBusinessErrand(database, {
      userId: "owner",
      kind: "book",
      what: "Thai Garden, Fri 27 Nov at 8:00 pm, 4",
      targets: [
        {
          route: "agent",
          target: "thai.example",
          label: "Thai Garden",
          stage: "found",
        },
      ],
      now: at(0),
      days: 30,
      most: 3,
    });
    const asked = (what: string) =>
      tableAskedOf(database, {
        userId: "owner",
        target: "thai.example",
        what,
        now: at(1),
      });
    expect(await asked("Thai Garden, Fri 27 Nov at 8:00 pm, 4")).toBe("found");
    expect(await asked("Thai Garden, Fri 27 Nov at 9:00 pm, 4")).toBe(
      undefined
    );
    await kept("owner", 2);
    await kept("owner", 3);
    await kept("owner", 4);
    expect(await database.select().from(verification)).toHaveLength(3);
    await kept("other", 5);
    expect(await eraseAgentPeersOf(database, "owner")).toBe(3);
    expect(await database.select().from(verification)).toHaveLength(1);
  });

  it("says whether a table's errand was kept on this turn, by the turn's hash alone (AGR-s2-9)", async () => {
    const what = "Thai Garden, Fri 27 Nov at 8:00 pm, 4";
    await keepBusinessErrand(database, {
      userId: "owner",
      kind: "book",
      what,
      targets: [
        {
          route: "agent",
          target: "thai.example",
          label: "Thai Garden",
          stage: "found",
        },
      ],
      now: at(0),
      days: 30,
      most: 3,
      turn: "turn-key-1",
    });
    const ask = (turn: string | undefined) =>
      tableAskOf(database, {
        userId: "owner",
        target: "thai.example",
        what,
        now: at(1),
        turn,
      });
    expect(await ask("turn-key-1")).toEqual({ stage: "found", thisTurn: true });
    expect(await ask("turn-key-2")).toEqual({
      stage: "found",
      thisTurn: false,
    });
    expect(await ask(undefined)).toEqual({ stage: "found", thisTurn: false });
    // The turn's key is never kept, only its hash.
    const [row] = await database.select().from(verification);
    expect(row?.value).not.toContain("turn-key-1");
  });
});

describe("bots allowed at a handle (AGR-s3-1)", () => {
  it("allows none until named, one by one, only while the handle is on, and goes with it", async () => {
    expect(
      await allowBot(database, {
        userId: "owner",
        bot: "acmebot",
        allowed: true,
        now: at(0),
      })
    ).toBe(false);
    const handle = await turnHandleOn(database, {
      userId: "owner",
      now: at(0),
      days: 365,
    });
    expect((await ownerOfHandle(database, handle, at(1)))?.bots).toEqual([]);
    await allowBot(database, {
      userId: "owner",
      bot: "acmebot",
      allowed: true,
      now: at(1),
    });
    await allowBot(database, {
      userId: "owner",
      bot: "otherbot",
      allowed: true,
      now: at(1),
    });
    await allowBot(database, {
      userId: "owner",
      bot: "acmebot",
      allowed: true,
      now: at(1),
    });
    expect((await handleOf(database, "owner", at(2)))?.bots).toEqual([
      "otherbot",
      "acmebot",
    ]);
    await allowBot(database, {
      userId: "owner",
      bot: "otherbot",
      allowed: false,
      now: at(2),
    });
    expect((await ownerOfHandle(database, handle, at(3)))?.bots).toEqual([
      "acmebot",
    ]);
    // A block beside it keeps the list.
    await blockPeer(database, {
      userId: "owner",
      origin: "tg-bot://acmebot",
      now: at(3),
    });
    expect(await ownerOfHandle(database, handle, at(4))).toMatchObject({
      bots: ["acmebot"],
      blocked: ["tg-bot://acmebot"],
    });
    await turnHandleOff(database, "owner");
    const again = await turnHandleOn(database, {
      userId: "owner",
      now: at(5),
      days: 365,
    });
    expect((await ownerOfHandle(database, again, at(6)))?.bots).toEqual([]);
  });

  it("keeps where a bot reads its answer, and nothing for an agent's request", async () => {
    const kept = await keepRequest(database, {
      userId: "owner",
      handle: "H".repeat(22),
      peerOrigin: "tg-bot://acmebot",
      messageId: "1",
      skill: undefined,
      text: "Thursday?",
      contextId: "acmebot:2026-11-25",
      via: { channel: "telegram", conversationId: "7001" },
      now: at(0),
      days: 30,
    });
    expect(
      await requestOf(database, {
        userId: "owner",
        taskId: kept?.taskId ?? "",
        now: at(1),
      })
    ).toMatchObject({ via: { channel: "telegram", conversationId: "7001" } });
    const agent = await request("H".repeat(22), "m2");
    expect(
      (
        await requestOf(database, {
          userId: "owner",
          taskId: agent.taskId,
          now: at(1),
        })
      )?.via
    ).toBe(undefined);
  });
});

describe("turns of one exchange with a peer (AGR-s3-2)", () => {
  const turn = ({
    userId = "owner",
    to = peer,
    now = at(0),
    fresh = false,
  } = {}) =>
    takePeerTurn(database, { userId, peer: to, cap: 3, now, hours: 24, fresh });

  it("takes turns up to the cap, then none, per person and peer, and nothing else keys it", async () => {
    expect(await turn()).toEqual({ taken: true, turns: 1 });
    expect(await turn()).toEqual({ taken: true, turns: 2 });
    expect(await turn()).toEqual({ taken: true, turns: 3 });
    expect(await turn()).toEqual({ taken: false });
    expect(await turn({ now: at(3600) })).toEqual({ taken: false });
    expect(await turn({ userId: "someone-else" })).toEqual({
      taken: true,
      turns: 1,
    });
    expect(await turn({ to: "tg-bot://acmebot" })).toEqual({
      taken: true,
      turns: 1,
    });
  });

  it("starts a new exchange once its time is up, or on their fresh yes, and only then", async () => {
    for (let one = 0; one < 3; one += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn after another.
      await turn();
    }
    expect(await turn({ now: at(24 * 3600 - 1) })).toEqual({ taken: false });
    expect(await turn({ now: at(24 * 3600) })).toEqual({
      taken: true,
      turns: 1,
    });
    await turn({ now: at(24 * 3600 + 1) });
    await turn({ now: at(24 * 3600 + 2) });
    expect(await turn({ now: at(24 * 3600 + 3) })).toEqual({ taken: false });
    expect(await turn({ now: at(24 * 3600 + 4), fresh: true })).toEqual({
      taken: true,
      turns: 1,
    });
  });

  it("never lets two at once both take the last turn", async () => {
    await turn();
    await turn();
    const both = await Promise.all([turn(), turn(), turn()]);
    expect(both.filter((one) => one.taken)).toHaveLength(1);
  });

  it("ends with its time and goes with an erasure", async () => {
    await turn();
    await turn({ userId: "someone-else" });
    expect(await eraseAgentPeersOf(database, "owner")).toBe(1);
    expect(await purgeEndedAgentPeers(database, at(25 * 3600))).toBe(1);
  });
});
