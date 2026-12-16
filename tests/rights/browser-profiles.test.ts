/**
 * A browser's profile folder is deleted with it, as local-chromium's declaration says (cold audit
 * 11): an orphan the supervisor reaps loses its folder too, and the service clears the folders a
 * crash left before it serves anyone. Folders here are made-up ones in a temp folder of this test's
 * own, never the machine's shared temp folder.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createSupervisor } from "@adapters/browser/browser-pod/supervisor";
import { sweepStaleProfiles } from "@compose/browser-service";

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((path) => rm(path, { recursive: true, force: true }))
  );
});

describe("a browser's profile folder (cold audit 11)", () => {
  it("goes with an orphan the supervisor reaps", async () => {
    const removed: string[] = [];
    const supervisor = createSupervisor({
      readProcesses: () =>
        Promise.resolve([
          {
            pid: 200,
            ppid: 1,
            memoryBytes: 1,
            cpuMs: 0,
            args: "/usr/bin/chromium --headless --user-data-dir=/tmp/browser-left --remote-debugging-port=0",
          },
        ]),
      kill: () => undefined,
      removeProfile: (path) => {
        removed.push(path);
        return Promise.resolve();
      },
      ownPid: 4242,
      now: () => 0,
      limits: {
        browserMemoryBytes: 1024 * 1024 * 1024,
        cpuPercent: 90,
        cpuStrikes: 3,
        reapOrphans: true,
        profilePrefix: "/tmp/browser-",
      },
    });
    await supervisor.check();
    expect(removed, "an orphan's cookies outlived it").toEqual([
      "/tmp/browser-left",
    ]);
  });

  it("left by a crash is cleared before the service serves anyone, and nothing else is", async () => {
    const dir = await mkdtemp(join(tmpdir(), "a2a-profiles-"));
    made.push(dir);
    await mkdir(join(dir, "browser-leftover"));
    await writeFile(join(dir, "browser-leftover", "Cookies"), "made-up");
    await mkdir(join(dir, "someone-else"));
    await sweepStaleProfiles(dir);
    expect((await readdir(dir)).toSorted()).toEqual(["someone-else"]);
  });
});

describe("the browser service's start (cold audit 11)", () => {
  it("clears a crash's profile folders before it supervises or serves anyone", async () => {
    const source = await readFile("compose/browser-service.ts", "utf8");
    const start = source.indexOf("export async function startBrowserService(");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    const sweep = body.indexOf("await sweepStaleProfiles(tmpdir())");
    expect(
      sweep,
      "the start no longer clears leftover profiles"
    ).toBeGreaterThan(0);
    expect(sweep).toBeLessThan(body.indexOf("createSupervisor("));
    expect(sweep).toBeLessThan(body.indexOf("serveBrowserPort("));
  });
});
