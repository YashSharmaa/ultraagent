/**
 * A harness's server screens with the hosted guard real people's reads are screened by, never a
 * local one (decisions LHG1 to LHG5; until v0.33.18 it screened with a guard host of the run's own,
 * CSH7 and R3CX3), and starts with operator lines off (DLN3). What the relay does with a read is
 * `lane-guard.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ownGuardEnv } from "../own-guard.ts";

const scriptsFolder = fileURLToPath(new URL("../..", import.meta.url));
const scenariosFolder = join(scriptsFolder, "lib", "scenarios");

/** Every top-level harness script, by name, and its source. */
function harnesses() {
  return readdirSync(scriptsFolder)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => ({
      name,
      source: readFileSync(join(scriptsFolder, name), "utf8"),
    }));
}

/** A local guard, the switch that put the local helpers back, or a local model host's address. */
const localModel =
  /LOCAL_GUARD_URL|LOCAL_GUARD_MODEL|LOCAL_HELPER_MODELS|guard-host|\.local-models|local-models\/serve|MEMORY_EMBED_URL|MEMORY_RERANK_URL|OCR_LOCAL_URL|OCR_LOCAL_TABLE_URL/u;

describe("no harness's server gets a local guard (LHG2, LHG5)", () => {
  it("refuses to start without the run's own OpenAI key in the shell, as it once refused without a guard host", async () => {
    await expect(ownGuardEnv({})).rejects.toThrow(/OPENAI_API_KEY/u);
    await expect(ownGuardEnv({ OPENAI_API_KEY: " " })).rejects.toThrow(
      /OPENAI_API_KEY/u
    );
  });

  it("gives the server the helper jobs' way out to the lane's relay, and no local model's address, whatever the shell sets", async () => {
    const env = await ownGuardEnv({
      OPENAI_API_KEY: "e2e-own-guard-key-not-real",
      LOCAL_GUARD_URL: "http://127.0.0.1:48190",
      LOCAL_HELPER_MODELS: "1",
    });
    expect(Object.keys(env).toSorted()).toEqual([
      "EGRESS_HELPER_PROXY",
      "OPERATOR_LINES_OFF",
    ]);
    expect(env.EGRESS_HELPER_PROXY).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
  });

  it("gives a lane whose front reaches the real vendor no relay: its helpers go that way, as shipped", async () => {
    expect(await ownGuardEnv({}, { vendor: "real" })).toEqual({
      OPERATOR_LINES_OFF: "1",
    });
  });

  it("no lane, nor a scenario a lane runs, names a local guard, the local switch or a local model host", () => {
    const lanes = harnesses().filter(
      ({ name }) => name.startsWith("e2e-") || name === "stress-run.ts"
    );
    // The lanes this rule was found on are among them, so the scan cannot pass on finding none.
    expect(lanes.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "e2e-gate.ts",
        "e2e-telegram.ts",
        "e2e-files-media.ts",
      ])
    );
    const scenarios = readdirSync(scenariosFolder).flatMap((folder) => {
      const runner = join(scenariosFolder, folder, "run.ts");
      try {
        return [
          {
            name: `scenarios/${folder}/run.ts`,
            source: readFileSync(runner, "utf8"),
          },
        ];
      } catch {
        // A folder with no runner of its own.
        return [];
      }
    });
    expect(scenarios.length).toBeGreaterThan(3);
    const naming = [...lanes, ...scenarios]
      .filter(({ source }) => localModel.test(source))
      .map(({ name }) => name);
    expect(naming).toEqual([]);
  });

  it("no script starts a guard host any more: its starter and its weight pins are gone", () => {
    const names = harnesses().map(({ name }) => name);
    expect(names).not.toContain("guard-host.ts");
    const packageJson = readFileSync(
      join(scriptsFolder, "..", "package.json"),
      "utf8"
    );
    expect(packageJson).not.toMatch(/guard-host|"guard:host"/u);
  });
});

/**
 * A lane lists its made-up people in `INTERNAL_SUBJECTS`, and the server counts everyone listed
 * there as an operator, so each would be sent the operator digest, alert pages and incident lines
 * (decision DLN3: 33 digests in one second, two into `e2e-gate`'s counted scenarios). The shared
 * start every harness uses turns them off, and every harness that lists people starts with it.
 * `tests/agent/proactive/operators-lanes.test.ts` shows the server sends nothing with it set.
 */
describe("a harness's made-up people are never sent operator lines (DLN3)", () => {
  it("the shared start a harness's server takes turns operator lines off", async () => {
    expect(await ownGuardEnv({}, { vendor: "real" })).toHaveProperty(
      "OPERATOR_LINES_OFF",
      "1"
    );
    expect(
      await ownGuardEnv({ OPENAI_API_KEY: "e2e-own-guard-key-not-real" })
    ).toHaveProperty("OPERATOR_LINES_OFF", "1");
  });

  it("every harness that lists people in INTERNAL_SUBJECTS starts its server with it", () => {
    const listing = harnesses().filter(({ source }) =>
      source.includes("INTERNAL_SUBJECTS")
    );
    // The lanes this was found on are among them, so the scan cannot pass on finding none.
    expect(listing.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["e2e-gate.ts", "e2e-telegram.ts"])
    );
    const without = listing
      .filter(({ source }) => !/\.\.\.\(await ownGuardEnv\(/u.test(source))
      .map(({ name }) => name);
    // `dev-telegram.ts` is the founders' own test bot, whose listed people are its operators. The
    // simulator's servers (`scripts/simulator`) take `e2e-sim.ts`'s environment, which is in here.
    expect(without).toEqual(["dev-telegram.ts"]);
  });

  // The founders' own bot starts its server from its caller's environment through the helper that
  // drops a shell's OPERATOR_LINES_OFF on their run (DY1), never from the caller as it stands.
  it("the founders' bot starts its server through serverEnvironmentFrom", () => {
    const source = readFileSync(join(scriptsFolder, "dev-telegram.ts"), "utf8");
    expect(source).toMatch(/\.\.\.serverEnvironmentFrom\(caller\)/u);
    expect(source).not.toMatch(/\.\.\.caller,\s*\n\s*DATABASE_URL:/u);
  });
});
