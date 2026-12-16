/**
 * The decide lane's scenarios that need nothing real (`pnpm test:e2e-decide`), as journeys: the
 * same bodies (`scripts/lib/scenarios/decide/scenarios.ts`) against the app composed in this
 * worker, with the lane's own front answering Jev, Decisions, the larger model, the Bot API and Linq.
 * Each is the quick decision layer at the door: a reaction, the eyes, the referral and its pause,
 * all decided in the channel's route before any turn. The lane's other 29 wait for the agent's
 * answer to a turn, which needs the framework, so they stay there.
 */
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  decideEnv,
  decideFront,
  larger,
  linqKey,
  ruleFor,
  telegramToken,
} from "../../scripts/lib/scenarios/decide/front";
import {
  decideScenarios,
  decideWorld,
  freshScenario,
} from "../../scripts/lib/scenarios/decide/scenarios";
import type {
  DecideBase,
  DecideScenarioWorld,
} from "../../scripts/lib/scenarios/decide/scenarios";
import { startFakeLinq } from "../helpers/fake-linq";
import { textStreamEvents } from "../helpers/fake-openai";
import type { FakeLinq } from "../helpers/fake-linq";
import { startFakeTelegram } from "../helpers/fake-telegram";
import type { FakeTelegram } from "../helpers/fake-telegram";
import { startFakeTypesafe } from "../helpers/fake-typesafe";
import type { FakeTypesafe } from "../helpers/fake-typesafe";
import { journeyApp } from "./harness";
import type { JourneyApp } from "./harness";

let app: JourneyApp;
let telegram: FakeTelegram;
let linq: FakeLinq;
let jev: FakeTypesafe;
let front: ReturnType<typeof createServer>;
let world: DecideScenarioWorld;

beforeAll(async () => {
  const scratch = mkdtempSync(join(tmpdir(), "journey-decide-"));
  telegram = await startFakeTelegram(telegramToken);
  linq = await startFakeLinq({ apiKey: linqKey });
  jev = await startFakeTypesafe();
  jev.rule(ruleFor);
  front = createServer(
    decideFront({ scriptedModel: textStreamEvents, telegram, linq, jev })
  );
  await new Promise<void>((resolve) => {
    front.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(front.address());
  app = await journeyApp({
    env: decideEnv({
      blobDir: join(scratch, "blob"),
      frontUrl: `http://127.0.0.1:${String(port)}`,
      betterAuthUrl: "http://127.0.0.1",
    }),
    // A turn's first ask in the lane is the larger model's, which `replyCalls()` counts.
    onTurn: () => {
      larger.requests.push({
        path: "/v1/responses",
        body: '{"model":"gpt-6.1-journey-turn-kept"}',
      });
    },
    channels: [
      () => import("@agent/channels/telegram"),
      () => import("@agent/channels/imessage"),
    ],
  });
  const base: DecideBase = {
    fetchApp: app.request,
    telegram,
    linq,
    jev,
    sql: app.sql,
    until: app.until,
    pause: app.advance,
  };
  world = { ...decideWorld(base), ...base };
});

beforeEach(() => {
  freshScenario(jev);
});

afterAll(async () => {
  await app.close();
  await telegram.close();
  await linq.close();
  await jev.close();
  front.close();
});

describe("the decide lane's journeys", () => {
  test("no words needed: no larger model runs, and a reaction is the whole answer", async () => {
    await expect(decideScenarios.reactionAlone(world)).resolves.toBeUndefined();
  });
  test("work that takes time gets eyes before there is an answer", async () => {
    await expect(decideScenarios.eyesFirst(world)).resolves.toBeUndefined();
  });
  test("a clear reading of danger gets the referral and a pause, in fixed words, in a language no list reads", async () => {
    await expect(decideScenarios.clearDanger(world)).resolves.toBeUndefined();
  });
  test("a possible one gets gentle words and stops nothing", async () => {
    await expect(
      decideScenarios.possibleDanger(world)
    ).resolves.toBeUndefined();
  });
  test("with both vendors down, what nobody says by accident still gets the referral, in Hinglish", async () => {
    await expect(
      decideScenarios.bothDownReferral(world)
    ).resolves.toBeUndefined();
  });
  test("with a reading off trial, Decisions reads that, and the decision model the rest", async () => {
    await expect(decideScenarios.offTrial(world)).resolves.toBeUndefined();
  });
});
