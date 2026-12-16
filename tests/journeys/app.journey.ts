/**
 * The app lane's scenarios that need nothing real (`pnpm test:e2e-app`, AP-01, AP-02, AP-03 and
 * AP-08), as journeys: the same bodies (`scripts/lib/scenarios/app/scenarios.ts`) against the app
 * composed in this worker, with the lane's own front answering every vendor call. What stays in the
 * lane, and why: the page drawn at a phone's size (AP-04) and the page read in a frame (AP-07) need
 * Chromium; approvals, the board, the connect screen and data and privacy (AP-05, AP-06, AP-09,
 * AP-10) start from an agent's turn or a tool's run, which needs the framework; AP-11 reads what
 * AP-09 left; and turning the app off (AP-01's second half) needs `pnpm ctl` against the server's
 * own database.
 */
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  appFront,
  world as scriptedWorld,
} from "../../scripts/lib/scenarios/app/front";
import {
  appBotToken,
  appEnv,
  appScenarios,
  appSweepSecret,
  appTelegramIds,
  appTelegramSecret,
  appWorld,
} from "../../scripts/lib/scenarios/app/scenarios";
import type {
  AppBase,
  AppScenarioWorld,
} from "../../scripts/lib/scenarios/app/scenarios";
import { startFakeTelegram } from "../helpers/fake-telegram";
import type { FakeTelegram } from "../helpers/fake-telegram";
import { journeyApp } from "./harness";
import type { JourneyApp } from "./harness";

const publicOrigin = "https://app.e2e-app.example";

let app: JourneyApp;
let telegram: FakeTelegram;
let front: ReturnType<typeof createServer>;
let world: AppScenarioWorld;

beforeAll(async () => {
  const scratch = mkdtempSync(join(tmpdir(), "journey-app-"));
  telegram = await startFakeTelegram(appBotToken);
  front = createServer(appFront(telegram));
  await new Promise<void>((resolve) => {
    front.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(front.address());
  // The lane's own server environment (`appEnv`, which `scripts/e2e-app.ts` spreads too), less
  // its database, ports and Chromium, which a journey does not have.
  app = await journeyApp({
    env: appEnv({
      blobDir: join(scratch, "blob"),
      stateDir: join(scratch, "state"),
      frontUrl: `http://127.0.0.1:${String(port)}`,
      publicOrigin,
    }),
    channels: [
      () => import("@agent/channels/telegram"),
      () => import("@agent/channels/app"),
    ],
    // A turn's first ask in the lane is the coordinator's, which `world.asked` counts.
    onTurn: () => {
      scriptedWorld.asked += 1;
    },
  });
  const base: AppBase = {
    fetchApp: app.request,
    telegram,
    telegramIds: appTelegramIds,
    publicOrigin,
    telegramSecret: appTelegramSecret,
    sweepSecret: appSweepSecret,
    sql: app.sql,
    until: app.until,
    settle: app.untilIdle,
  };
  const helpers = appWorld(base);
  const asha = await helpers.person();
  const ben = await helpers.person();
  world = { ...helpers, ...base, asha, ben };
});

afterAll(async () => {
  await app.close();
  // The fake clock was the journey's alone: once closed, Date and the timers are the machine's
  // again, so nothing after it (and nothing in production, which never loads the harness) reads it.
  if (
    vi.isFakeTimers() ||
    Math.abs(Date.now() - (performance.timeOrigin + performance.now())) > 1000
  ) {
    throw new Error("The journey's clock outlived the journey.");
  }
  await telegram.close();
  front.close();
});

describe("the app lane's journeys", () => {
  test("each private chat's menu button opens the app, and a group's never (AP-01)", async () => {
    await expect(appScenarios.menuButtons(world)).resolves.toBeUndefined();
  });
  test("/app hands over a button that opens it inside Telegram, with no model asked (AP-02)", async () => {
    await expect(appScenarios.appCommand(world)).resolves.toBeUndefined();
  });
  test("it opens only for its own person (AP-03, CX39)", async () => {
    await expect(appScenarios.ownPerson(world)).resolves.toBeUndefined();
  });
  test("memory changed and forgotten, and health words held for a yes (AP-08)", async () => {
    await expect(appScenarios.memory(world)).resolves.toBeUndefined();
  });
});
