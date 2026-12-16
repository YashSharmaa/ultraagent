/**
 * The real script in a real process, because a signal is the one thing a test inside this
 * process cannot send. It starts the way a person starts it, as `pnpm telegram:poll` under the
 * pnpm `packageManager` pins, because what reaches the script is not one signal per press: the
 * terminal sends Ctrl-C to the whole job, and pnpm's runner then sends the script a SIGINT of
 * its own. The only thing replaced is where `api.telegram.org` goes.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { repeatedSignalMs } from "../../lib/stop-signals";
import { startFakeTelegram, textUpdate } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";

const token = "333444:process-test-token";
const secret = "process-test-secret";

let fake: FakeTelegram;
let route: Server;
let routeUrl = "";
let scratch = "";
let offsetFile = "";
const received: { readonly updateId: number; readonly secret: unknown }[] = [];
/** A local server that takes its time: each forward waits here until it is let go. */
let holdForwards = false;
const heldForwards: (() => void)[] = [];
const started: RunningPoller[] = [];

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));

const pinnedPnpm = z
  .object({ packageManager: z.string().regex(/^pnpm@\d+\.\d+\.\d+$/) })
  .parse(JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")))
  .packageManager.slice("pnpm@".length);

/** The script runs on the Node running this test, whatever else is on PATH. */
const searchPath = [
  dirname(process.execPath),
  readEnvironmentVariable("PATH"),
].join(":");

interface Ending {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface RunningPoller {
  readonly child: ChildProcess;
  output: string;
  readonly ended: Promise<Ending>;
}

/**
 * How pnpm itself ends once the script it runs has stopped with `code`. On macOS pnpm 11 ends with
 * its script's code. On Linux it waits for its script, prints that the command failed and ends by
 * `linuxSignal`, the way a shell job interrupted by Ctrl-C ends: the signal its group was sent when
 * the script stopped cleanly on it, and SIGTERM when a second press sent the script out at once
 * (pnpm 11.24.0, corepack's and pnpm's own executable alike, in the image CI runs; the Linux run of
 * BG-3, decision EV16). Since pnpm 11.29.0 macOS too ends by SIGTERM wherever Linux does, and
 * still with the script's code where Linux ends by SIGINT (measured on macOS against 11.24.0,
 * decision CI17). Either way the script's own stop is what the cases check, by what it said and the
 * offset it kept.
 */
function pnpmEnding(code: number, linuxSignal: NodeJS.Signals): Ending {
  return process.platform === "linux" || linuxSignal === "SIGTERM"
    ? { code: null, signal: linuxSignal }
    : { code, signal: null };
}

/**
 * How pnpm ends after two signals sent to its group at once, with its script stopping with `code`.
 * The two reach pnpm as one where it has not yet taken the first when the second lands, and as two
 * where it has (its thread on another core, or this process held up between the two sends): pnpm
 * 11.29.0 reads a second SIGINT as a second press, sends its script a SIGTERM and ends by SIGTERM
 * itself, whatever its script then does (measured on macOS on 2026-12-10, a second group SIGINT
 * 5 ms and 50 ms after the first, decision GHY2). Which of the two is the kernel's timing, not the
 * script's, so either is pnpm's; that the script stopped cleanly is what it said and the offset it
 * kept, which a stop on the spot never writes.
 */
function pnpmEndingsForTwoAtOnce(code: number): readonly Ending[] {
  return [pnpmEnding(code, "SIGINT"), pnpmEnding(code, "SIGTERM")];
}

/** pnpm passes a signal sent to it alone on to its script only on macOS (see `pnpmEnding`). */
const pnpmPassesItsOwnSignal = process.platform !== "linux";

const updateSchema = z.looseObject({ update_id: z.number() });

function startPoller() {
  const child = spawn(
    "pnpm",
    ["telegram:poll", "--url", routeUrl, "--offset-file", offsetFile],
    {
      cwd: repositoryRoot,
      // The script also reads the repository's `.env.local`, and a variable set here wins.
      env: {
        NODE_ENV: "test",
        PATH: searchPath,
        HOME: readEnvironmentVariable("HOME"),
        TMPDIR: readEnvironmentVariable("TMPDIR"),
        NODE_OPTIONS: `--import ${pathToFileURL(join(scratch, "route-to-fake.mjs")).href}`,
        TELEGRAM_BOT_TOKEN: token,
        TELEGRAM_WEBHOOK_SECRET_TOKEN: secret,
        FAKE_TELEGRAM_ORIGIN: fake.origin,
      },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, as a terminal's foreground job has.
      detached: true,
    }
  );
  const poller: RunningPoller = {
    child,
    output: "",
    ended: new Promise<Ending>((resolve) => {
      child.once("exit", (code, signal) => {
        resolve({ code, signal });
      });
    }),
  };
  const keep = (chunk: Buffer) => {
    poller.output += chunk.toString("utf8");
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  started.push(poller);
  return poller;
}

/** What a terminal's Ctrl-C does: everything in the foreground group gets it at once. */
function signalGroup(poller: RunningPoller, signal: NodeJS.Signals) {
  process.kill(-z.number().parse(poller.child.pid), signal);
}

function offsetSaved() {
  return z
    .object({ offset: z.number() })
    .parse(JSON.parse(readFileSync(offsetFile, "utf8"))).offset;
}

/** A machine under load takes its time over a signal, so this waits to hear it was taken. */
async function untilStopping(poller: RunningPoller) {
  await vi.waitFor(
    () => {
      expect(poller.output).toContain("Stopping");
    },
    { timeout: 20_000, interval: 25 }
  );
}

async function untilForwarded(count: number) {
  await vi.waitFor(
    () => {
      expect(received).toHaveLength(count);
    },
    { timeout: 20_000, interval: 25 }
  );
}

beforeAll(async () => {
  const pnpm = spawnSync("pnpm", ["--version"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: searchPath,
      HOME: readEnvironmentVariable("HOME"),
      TMPDIR: readEnvironmentVariable("TMPDIR"),
    },
  });
  // Another pnpm may treat a signal otherwise, so a pass under it would prove nothing here.
  if (pnpm.stdout.trim() !== pinnedPnpm) {
    throw new Error(
      `This needs pnpm ${pinnedPnpm}, as package.json pins, and found ${pnpm.stdout.trim() || "none"}.`
    );
  }
  route = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        updateId: updateSchema.parse(
          JSON.parse(Buffer.concat(chunks).toString("utf8"))
        ).update_id,
        secret: request.headers["x-telegram-bot-api-secret-token"],
      });
      const answer = () => {
        response.writeHead(202);
        response.end();
      };
      if (holdForwards) heldForwards.push(answer);
      else answer();
    });
  });
  await new Promise<void>((resolve) => {
    route.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(route.address());
  routeUrl = `http://127.0.0.1:${String(port)}/webhooks/telegram`;
});

beforeEach(async () => {
  fake = await startFakeTelegram(token);
  received.length = 0;
  holdForwards = false;
  heldForwards.length = 0;
  scratch = mkdtempSync(join(tmpdir(), "telegram-poll-process-"));
  offsetFile = join(scratch, "offset.json");
  writeFileSync(
    join(scratch, "route-to-fake.mjs"),
    `const real = globalThis.fetch;
globalThis.fetch = (input, init) =>
  real(String(input).replace("https://api.telegram.org", process.env.FAKE_TELEGRAM_ORIGIN), init);
`
  );
});

afterEach(async () => {
  for (const answer of heldForwards.splice(0)) answer();
  for (const poller of started.splice(0)) {
    if (poller.child.exitCode === null && poller.child.signalCode === null) {
      signalGroup(poller, "SIGKILL");
    }
  }
  await fake.close();
  rmSync(scratch, { recursive: true, force: true });
});

afterAll(async () => {
  await new Promise((resolve) => {
    route.close(resolve);
  });
});

describe("the poller as a process", { timeout: 60_000 }, () => {
  /** A poller with one update forwarded, ready to be stopped. */
  async function forwardingOne() {
    fake.pendingUpdates.push(textUpdate("first", { fromId: 7 }, 9100));
    const poller = startPoller();
    await untilForwarded(1);
    await vi.waitFor(
      () => {
        expect(poller.output).toContain("update 9100 forwarded");
      },
      { timeout: 10_000, interval: 25 }
    );
    return poller;
  }

  it.each([
    ["Ctrl-C in a terminal", "SIGINT"],
    ["a stop sent to the whole job", "SIGTERM"],
  ] as const)("stops cleanly on %s", async (_name, signal) => {
    const poller = await forwardingOne();
    signalGroup(poller, signal);

    await expect(poller.ended).resolves.toEqual(pnpmEnding(0, signal));
    expect(poller.output).toContain("stopped.");
    expect(offsetSaved()).toBe(9101);
  });

  it.skipIf(!pnpmPassesItsOwnSignal)(
    "stops cleanly on a kill sent to pnpm alone",
    async () => {
      const poller = await forwardingOne();
      poller.child.kill("SIGINT");

      await expect(poller.ended).resolves.toEqual({ code: 0, signal: null });
      expect(poller.output).toContain("stopped.");
      expect(offsetSaved()).toBe(9101);
    }
  );

  it("comes back from where it stopped, with nothing forwarded twice", async () => {
    fake.pendingUpdates.push(
      textUpdate("first", { fromId: 7 }, 9200),
      textUpdate("second", { fromId: 7 }, 9201)
    );
    const first = startPoller();
    await untilForwarded(2);
    await vi.waitFor(
      () => {
        expect(offsetSaved()).toBe(9202);
      },
      { timeout: 10_000, interval: 25 }
    );
    signalGroup(first, "SIGINT");
    await expect(first.ended).resolves.toEqual(pnpmEnding(0, "SIGINT"));

    const second = startPoller();
    await vi.waitFor(
      () => {
        expect(second.output).toContain("from 9202");
      },
      { timeout: 20_000, interval: 25 }
    );
    fake.pendingUpdates.push(textUpdate("third", { fromId: 7 }, 9202));
    await untilForwarded(3);
    signalGroup(second, "SIGINT");
    await expect(second.ended).resolves.toEqual(pnpmEnding(0, "SIGINT"));

    expect(received.map((update) => update.updateId)).toEqual([
      9200, 9201, 9202,
    ]);
    expect(received.every((update) => update.secret === secret)).toBe(true);
    expect(offsetSaved()).toBe(9203);
  });

  it("finishes the update it is on after one Ctrl-C", async () => {
    holdForwards = true;
    fake.pendingUpdates.push(textUpdate("first", { fromId: 7 }, 9400));
    const poller = startPoller();
    await untilForwarded(1);

    signalGroup(poller, "SIGINT");
    await untilStopping(poller);
    expect(poller.child.exitCode).toBeNull();

    heldForwards.shift()?.();
    await expect(poller.ended).resolves.toEqual(pnpmEnding(0, "SIGINT"));
    expect(poller.output).toContain("update 9400 forwarded");
    expect(offsetSaved()).toBe(9401);
  });

  it("takes a second signal at once after the first as the same press", async () => {
    holdForwards = true;
    fake.pendingUpdates.push(textUpdate("first", { fromId: 7 }, 9450));
    const poller = startPoller();
    await untilForwarded(1);

    signalGroup(poller, "SIGINT");
    signalGroup(poller, "SIGINT");
    await untilStopping(poller);
    await sleep(repeatedSignalMs / 2);
    expect(poller.child.exitCode).toBeNull();

    heldForwards.shift()?.();
    expect(pnpmEndingsForTwoAtOnce(0)).toContainEqual(await poller.ended);
    expect(poller.output).toContain("update 9450 forwarded");
    expect(offsetSaved()).toBe(9451);
  });

  it("goes at once on a second Ctrl-C, and has not claimed the update it was on", async () => {
    holdForwards = true;
    fake.pendingUpdates.push(textUpdate("first", { fromId: 7 }, 9500));
    const poller = startPoller();
    await untilForwarded(1);

    signalGroup(poller, "SIGINT");
    // It has heard the first press by the time it says so, so its moment is over after this.
    await untilStopping(poller);
    await sleep(repeatedSignalMs + 200);
    expect(poller.child.exitCode).toBeNull();
    signalGroup(poller, "SIGINT");

    await expect(poller.ended).resolves.toEqual(pnpmEnding(130, "SIGTERM"));
    expect(existsSync(offsetFile)).toBe(false);
  });

  it("never prints the token or the secret", async () => {
    fake.pendingUpdates.push(textUpdate("first", { fromId: 7 }, 9300));
    const poller = startPoller();
    await untilForwarded(1);
    signalGroup(poller, "SIGINT");
    await poller.ended;
    expect(poller.output).not.toContain(token);
    expect(poller.output).not.toContain(secret);
  });
});
