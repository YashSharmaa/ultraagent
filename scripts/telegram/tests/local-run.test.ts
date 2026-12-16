/**
 * What the one-command phone test opens, through the real engine. It has to reach the
 * founder and it must reach nobody else, on any number, whatever market that falls in.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { subjectHash } from "@shared/identity/subject-hash";
import {
  isOurServer,
  liveRunOf,
  localOverrides,
  overridesForRun,
  parseRunRecord,
  postgresDirectoryFor,
  serverEnvironmentFrom,
  unlistedSenderNotice,
  wiringNotices,
} from "../local-run";

const listedId = "4242";

function composition(production = false) {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production,
    decisionSink: () => Promise.resolve(),
    readEnv: (name) => {
      switch (name) {
        case "CONTROL_PLANE_OVERRIDES":
          return localOverrides(controlPlane);
        case "INTERNAL_SUBJECTS":
          return `telegram:${listedId}`;
        case "SUBJECT_HASH_KEY":
          return "test-subject-key";
        case "TELEGRAM_BOT_TOKEN":
        case "TELEGRAM_WEBHOOK_SECRET_TOKEN":
        case "OPENAI_API_KEY":
          return "not-real";
        default:
          return undefined;
      }
    },
  });
}

async function decide(market: string, who: string) {
  const correlationHash = subjectHash("telegram", who);
  return composition()
    .stackFor(market)
    .authorize(
      { port: "channel", channel: "telegram", adapter: "telegram" },
      { market, signal: new AbortController().signal, correlationHash }
    );
}

describe("what the phone test opens", () => {
  // It reaches the hash through the real env, so this and the composition have to agree.
  beforeEach(() => {
    vi.stubEnv("SUBJECT_HASH_KEY", "test-subject-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["us", "us-ny", "ca", "ca-qc", "au", "nz", "sg", "in"])(
    "lets the listed person into %s and nobody else",
    async (market) => {
      expect((await decide(market, listedId)).outcome).toBe("allow");
      expect((await decide(market, "5151")).outcome).toBe("deny");
    }
  );

  it.each(["eu", "uk", "ch", "br", "tr", "jp", "ru"])(
    "leaves %s shut, even for the person on the list",
    async (market) => {
      expect((await decide(market, listedId)).outcome).toBe("deny");
    }
  );

  it("only touches a market's status, where it keeps a file, and where this run's data rests", () => {
    const entries = z
      .record(z.string(), z.json())
      .parse(JSON.parse(localOverrides(controlPlane)));
    const paths = Object.keys(entries).filter((path) => path !== "host");
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(path).toMatch(/^markets\.[\w-]+\.(?:status|overrides\.blob)$/u);
    }
    // A founder's own computer, in India, for the record's words alone (PT3); never the cell.
    expect(entries.host).toEqual({ kind: "own_machine", country: "IN" });
    expect(Object.keys(entries).some((path) => path.startsWith("cell"))).toBe(
      false
    );
  });

  // Since CBA5 a market the file gives an invite cap is one too: `et` (ETP1) and the closed
  // beta's market of places alone, which only the file can open this way (G4).
  it("names only a market a person could already be invited to", () => {
    const named = new Set(
      Object.keys(
        z
          .record(z.string(), z.json())
          .parse(JSON.parse(localOverrides(controlPlane)))
      )
        .filter((path) => path.startsWith("markets."))
        .map((path) => path.split(".")[1] ?? "")
    );
    expect(named).toEqual(
      new Set([
        "us",
        "us-ny",
        "us-ca",
        "us-co",
        "ca",
        "ca-qc",
        "au",
        "nz",
        "sg",
        "in",
        "et",
        "closed-beta",
      ])
    );
  });

  it("is applied by the real plane, with nothing refused", async () => {
    const { plane, rejected } = await composition().source.effective();
    expect(rejected).toEqual([]);
    expect(plane.markets.in?.status).toBe("internal");
  });
});

// A run whose caller sets CONTROL_PLANE_OVERRIDES of its own got no `host`, so its record kept the
// hosted cell's place (the builder's PT3 caveat). The run still states where it is, unless the
// caller says so itself; nothing else in the caller's overrides moves.
describe("where this run says its data rests, whoever sets its overrides", () => {
  it("is the local run's own overrides when the caller sets none", () => {
    expect(overridesForRun(undefined, controlPlane)).toBe(
      localOverrides(controlPlane)
    );
  });

  it("adds the run's host to a caller's own overrides, and changes nothing else in them", () => {
    const caller = JSON.stringify({
      "markets.in.status": "internal",
      "adapters.openai.enabled": false,
    });
    expect(JSON.parse(overridesForRun(caller, controlPlane))).toEqual({
      "markets.in.status": "internal",
      "adapters.openai.enabled": false,
      host: { kind: "own_machine", country: "IN" },
    });
  });

  it("keeps a caller's own host, and passes on what it cannot read as it was", () => {
    const own = JSON.stringify({ host: { kind: "cell" } });
    expect(overridesForRun(own, controlPlane)).toBe(own);
    const nested = JSON.stringify({ "host.country": "AU" });
    expect(overridesForRun(nested, controlPlane)).toBe(nested);
    const broken = '{"adapters.openai.enabled":false';
    expect(overridesForRun(broken, controlPlane)).toBe(broken);
    expect(overridesForRun("[1]", controlPlane)).toBe("[1]");
  });

  it("is what the phone test hands its server", () => {
    expect(readFileSync("scripts/dev-telegram.ts", "utf8")).toMatch(
      /CONTROL_PLANE_OVERRIDES:\s*overridesForRun\(\s*caller\.CONTROL_PLANE_OVERRIDES,\s*controlPlane,?\s*\)/u
    );
  });
});

describe("where its database lives", () => {
  it("is its own folder when nothing says otherwise, as it always has been", () => {
    expect(postgresDirectoryFor({}, "/somewhere/.local")).toBe(
      "/somewhere/.local/pg"
    );
  });

  it("is the folder it is told, so the simulator's run cannot reach a phone test's", () => {
    expect(
      postgresDirectoryFor(
        { LOCAL_PG_DIR: "/tmp/e2e-sim-1/pg" },
        "/somewhere/.local"
      )
    ).toBe("/tmp/e2e-sim-1/pg");
  });
});

/**
 * A lane switches operator lines off for its made-up people (DLN3). The founders' own run, in the
 * shared folder, never carries that switch from a shell, so no operator line is lost to it; a
 * harness's run of this script, in a folder of its own, keeps it (DY1).
 */
describe("the founders' own run never takes a lane's operator switch", () => {
  it("drops OPERATOR_LINES_OFF on the founders' run, in the shared folder", () => {
    const out = serverEnvironmentFrom({
      OPERATOR_LINES_OFF: "1",
      INTERNAL_SUBJECTS: `telegram:${listedId}`,
    });
    expect(out).not.toHaveProperty("OPERATOR_LINES_OFF");
    expect(out).toHaveProperty("INTERNAL_SUBJECTS", `telegram:${listedId}`);
  });

  it("keeps it on a harness's run, which names a state folder of its own", () => {
    const out = serverEnvironmentFrom({
      OPERATOR_LINES_OFF: "1",
      LOCAL_STATE_DIR: "/somewhere/run-1/phone-local",
    });
    expect(out).toHaveProperty("OPERATOR_LINES_OFF", "1");
  });
});

describe("what someone on no list is told", () => {
  it("names them and the exact line, keeping whoever is listed already", () => {
    const notice = unlistedSenderNotice("5151", new Set(["4242"])).join("\n");
    expect(notice).toContain("Telegram user 5151 wrote");
    expect(notice).toContain("INTERNAL_SUBJECTS=telegram:4242,telegram:5151");
    // The shared file's copy is dropped outside the bot's tree, so it never says to put it there.
    expect(notice).toContain(
      "export this in your shell (.env.local does not set it)"
    );
    expect(notice).toContain(
      "  export INTERNAL_SUBJECTS=telegram:4242,telegram:5151"
    );
  });

  // Outside the bot's worktree the shared file's wiring is dropped (FCV6), so a fresh clone
  // following the setup steps saw nothing happen: the start says which, by name (cold audit 160).
  it("names each bot wiring line the shared file held and this run dropped", () => {
    const lines = wiringNotices({ LIVE_TUNNEL: "cloudflared" }, [
      "INTERNAL_SUBJECTS",
      "LIVE_TUNNEL",
      "SECRET_ENCRYPTION_KEY",
    ]);
    expect(lines).toEqual([
      "INTERNAL_SUBJECTS is in .env.local, which never sets it: export it in your shell instead.",
      "SECRET_ENCRYPTION_KEY is in .env.local, which never sets it: export it in your shell instead.",
    ]);
    expect(wiringNotices({}, [])).toEqual([]);
  });
});

/** Only this test's own process is running, as far as `liveRunOf` is told. */
const thisProcessRuns = (pid: number) => pid === process.pid;

describe("what one run leaves for the next", () => {
  it("reads back what it wrote", () => {
    expect(
      parseRunRecord(JSON.stringify({ serverPid: 42, startedPostgres: true }))
    ).toEqual({ serverPid: 42, startedPostgres: true });
  });

  it.each([
    undefined,
    "",
    "not json",
    "{}",
    '{"serverPid":"42","startedPostgres":true}',
    '{"serverPid":-1,"startedPostgres":true}',
    '{"serverPid":1.5,"startedPostgres":false}',
  ])("does not act on %j", (text) => {
    expect(parseRunRecord(text)).toBeUndefined();
  });

  // A sibling run on the same state folder must never stop the founders' bot (cold audit 154).
  it("stops nothing while the run that wrote the record is still polling", () => {
    const record = parseRunRecord(
      JSON.stringify({
        serverPid: 42,
        startedPostgres: true,
        pollerPid: process.pid,
      })
    );
    expect(record?.pollerPid).toBe(process.pid);
    expect(liveRunOf(record, thisProcessRuns, 1)).toBe(process.pid);
    // Its own record, or one whose poller is gone, is a run to clear.
    expect(liveRunOf(record, thisProcessRuns, process.pid)).toBeUndefined();
    expect(liveRunOf(record, () => false, 1)).toBeUndefined();
    expect(
      liveRunOf(
        parseRunRecord(
          JSON.stringify({ serverPid: 42, startedPostgres: true })
        ),
        thisProcessRuns,
        1
      )
    ).toBeUndefined();
  });

  it("stops only a process running the built server, as a pid comes round again", () => {
    expect(isOurServer("/usr/bin/node .output/server/index.mjs")).toBe(true);
    expect(isOurServer("/usr/sbin/postgres -D /var/db")).toBe(false);
    expect(isOurServer("vim scripts/dev-telegram.ts")).toBe(false);
    expect(isOurServer("")).toBe(false);
    expect(isOurServer(undefined)).toBe(false);
  });
});
