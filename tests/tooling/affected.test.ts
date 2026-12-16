import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { FileChange } from "../../scripts/lib/affected/git";
import {
  closedLists,
  keyedTables,
  typedParses,
} from "../../scripts/lib/affected/keyed";
import {
  idsReadBy,
  narrowedReaders,
} from "../../scripts/lib/affected/narrowed";
import type { LaneEntry } from "../../scripts/lib/affected/lane-map";
import {
  readLaneHarness,
  surfaceMatches,
} from "../../scripts/lib/affected/lane-map";
import { roundReport, selectAffected } from "../../scripts/lib/affected/plan";
import {
  packageChange,
  ruleFor,
  seedId,
} from "../../scripts/lib/affected/rules";
import { changedUnits, parse, unitsOf } from "../../scripts/lib/affected/units";

/** A small project shaped like ours: a port, its adapter, the composition root, three tools. */
const project = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      target: "ES2022",
      noEmit: true,
      skipLibCheck: true,
      types: [],
    },
    include: ["**/*.ts"],
  }),
  "core/ports/mail.ts": `export type Address = string;

export interface MailPort {
  send(to: Address): Promise<void>;
  list(): Promise<string[]>;
}
`,
  "core/format.ts": `/** Loud. */
export function shout(text: string) {
  return text.toUpperCase();
}
`,
  "adapters/mail/index.ts": `import type { MailPort } from "../../core/ports/mail";

export function createMail(): MailPort {
  return {
    async send(to) {
      await Promise.resolve(to);
    },
    async list() {
      return [];
    },
  };
}
`,
  "compose/stack.ts": `import { createMail } from "../adapters/mail/index";
import type { MailPort } from "../core/ports/mail";

const mail: MailPort = createMail();
export const stack = { mail, clock: () => Date.now() };
`,
  "agent/tools/send_mail.ts": `import { stack } from "../../compose/stack";

export default async function run() {
  await stack.mail.send("a@example.com");
}
`,
  "agent/tools/list_mail.ts": `import { stack } from "../../compose/stack";

export default async function run() {
  return stack.mail.list();
}
`,
  "agent/tools/clock.ts": `import { stack } from "../../compose/stack";
import { shout } from "../../core/format";

export default function run() {
  return shout(String(stack.clock()));
}
`,
  "agent/tools/seeded.ts": `export const seeded = { id: "tool/seeded", words: () => "hi" };
`,
  // A second implementer of the port, in a surface of its own: a sibling of the adapter, not a caller.
  "agent/tools/fake_mail.ts": `import type { MailPort } from "../../core/ports/mail";

export const fakeMail: MailPort = {
  async send() {},
  async list() {
    return ["one"];
  },
};
`,
  "tests/clock.test.ts": `import run from "../agent/tools/clock";
export const used = run;
`,
} satisfies Record<string, string>;
const projectFiles = new Map<string, string>(Object.entries(project));

const laneMap: LaneEntry[] = [
  {
    lane: "mail-send",
    surfaces: ["tool:send_mail"],
    source: "static",
    at: "2026-11-30",
  },
  {
    lane: "mail-list",
    surfaces: ["tool:list_mail"],
    source: "static",
    at: "2026-11-30",
  },
  {
    lane: "clock",
    surfaces: ["tool:clock"],
    source: "static",
    at: "2026-11-30",
  },
  {
    lane: "seeds",
    surfaces: ["tool:seeded"],
    source: "static",
    at: "2026-11-30",
  },
  {
    lane: "fake",
    surfaces: ["tool:fake_mail"],
    source: "static",
    at: "2026-11-30",
  },
];
const lanes = [
  "clock",
  "fake",
  "gate",
  "mail-list",
  "mail-send",
  "seeds",
  "telegram",
  "render",
];

const rule = (path: string, before?: string, after?: string) =>
  ruleFor({ path, before: () => before, after: () => after });

const diff = (before: string, after: string) =>
  changedUnits(unitsOf(parse("x.ts", before)), unitsOf(parse("x.ts", after)));

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "affected-fixture-"));
  roots.push(root);
  for (const [path, text] of projectFiles) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** One file changed in the fixture: its old text is the project's, its new text is written. */
function edit(
  root: string,
  path: string,
  after: string | undefined
): FileChange {
  const before = projectFiles.get(path);
  if (after !== undefined) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), after);
  }
  return {
    path,
    status:
      before === undefined
        ? "added"
        : after === undefined
          ? "deleted"
          : "modified",
    before: () => before,
    after: () => after,
  };
}

const select = (
  root: string,
  changes: FileChange[],
  extra: Partial<Parameters<typeof selectAffected>[0]> = {}
) =>
  selectAffected({
    root,
    base: "base",
    head: "head",
    changes,
    laneMap: { entries: laneMap },
    harness: { files: new Map() },
    lanes,
    related: () => Promise.resolve([]),
    ...extra,
  });

/** Extra files written into a fixture's tree, as they stand before and after the change. */
function place(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const shoutChange = (root: string) =>
  edit(
    root,
    "core/format.ts",
    project["core/format.ts"].replace("toUpperCase()", "toUpperCase() + '!'")
  );

const picked = (plan: Awaited<ReturnType<typeof selectAffected>>) =>
  plan.release.lanes.map((lane) => lane.lane);

describe("the affected selector on a small project", () => {
  it("picks one lane for a leaf change, with the chain that reached it (AFG15)", async () => {
    const root = fixture();
    const plan = await select(root, [
      edit(
        root,
        "core/format.ts",
        project["core/format.ts"].replace(
          "toUpperCase()",
          "toUpperCase() + '!'"
        )
      ),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["clock"]);
    const [reason] = plan.release.lanes[0]?.reasons ?? [];
    expect(reason?.surface).toBe("tool:clock");
    expect(reason?.chain).toStrictEqual([
      "core/format.ts#shout",
      "agent/tools/clock.ts#run",
    ]);
    expect(plan.release.smoke).toStrictEqual(["gate", "telegram"]);
    expect(plan.notSelected.count).toBe(lanes.length - 3);
  });

  it("picks only the callers of the port member an adapter changed (AFG16)", async () => {
    const root = fixture();
    const plan = await select(root, [
      edit(
        root,
        "adapters/mail/index.ts",
        project["adapters/mail/index.ts"].replace(
          "Promise.resolve(to)",
          "Promise.resolve(to.trim())"
        )
      ),
    ]);
    expect(plan.changed.declarations.map((unit) => unit.key)).toStrictEqual([
      "createMail.send",
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-send"]);
  });

  it("picks nothing but the smoke for a comment or a reformat (AFG17)", async () => {
    const root = fixture();
    const plan = await select(root, [
      edit(
        root,
        "adapters/mail/index.ts",
        project["adapters/mail/index.ts"]
          .replace(
            "async send(to) {",
            "// Sends one.\n    async   send( to ) {"
          )
          .replace("return [];", "/* none yet */ return [ ];")
      ),
    ]);
    expect(plan.changed.declarations).toStrictEqual([]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual([]);
    expect(plan.release.smoke).toStrictEqual(["gate", "telegram"]);
  });

  it("stops at a type's uses, since types are erased (AFG26)", async () => {
    const root = fixture();
    const plan = await select(root, [
      edit(
        root,
        "core/ports/mail.ts",
        project["core/ports/mail.ts"].replace(
          "Address = string;",
          "Address = `${string}@${string}`;"
        )
      ),
    ]);
    expect(
      plan.changed.declarations.map((unit) => `${unit.change} ${unit.key}`)
    ).toStrictEqual(["changed Address"]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual([]);
  });

  it("calls an unknown kind of file wide, so the whole system runs (AFG18)", async () => {
    const root = fixture();
    const plan = await select(root, [edit(root, "weird/thing.xyz", "?")]);
    expect(plan.wide).toBe(true);
    expect(plan.wideReasons.join(" ")).toContain("no rule places");
    expect(picked(plan)).toStrictEqual(
      lanes.filter((lane) => lane !== "gate" && lane !== "telegram")
    );
  });

  it("calls a file that does not parse wide (AFG27)", async () => {
    const root = fixture();
    const plan = await select(root, [
      edit(root, "core/format.ts", "export function shout( {"),
    ]);
    expect(plan.wide).toBe(true);
    expect(plan.wideReasons).toContain("core/format.ts does not parse");
  });

  it("calls a trace that hits its cap wide (AFG19)", async () => {
    const root = fixture();
    const change = edit(
      root,
      "core/format.ts",
      project["core/format.ts"].replace("toUpperCase()", "toLowerCase()")
    );
    const units = await select(root, [change], {
      limits: { depth: 40, units: 1, visit: 100, ms: 60_000, share: 1 },
    });
    expect(units.wide).toBe(true);
    expect(units.wideReasons.join(" ")).toContain("its cap");
    const depth = await select(root, [change], {
      limits: { depth: 0, units: 100, visit: 100, ms: 60_000, share: 1 },
    });
    expect(depth.wide).toBe(true);
    expect(depth.wideReasons.join(" ")).toContain("depth 0");
    const visit = await select(root, [change], {
      limits: { depth: 40, units: 100, visit: 1, ms: 60_000, share: 1 },
    });
    expect(visit.wide).toBe(true);
    expect(visit.wideReasons.join(" ")).toContain("more than 1 declarations");
  });

  it("calls a change wide when one declaration reaches more than the share of surfaces (AFG20)", async () => {
    const root = fixture();
    const plan = await select(
      root,
      [
        edit(
          root,
          "compose/stack.ts",
          project["compose/stack.ts"].replace(
            "const mail: MailPort = createMail();",
            "const mail: MailPort = createMail();\nvoid 0;"
          )
        ),
      ],
      { limits: { depth: 40, units: 100, visit: 100, ms: 60_000, share: 0.2 } }
    );
    expect(plan.wide).toBe(true);
  });

  it("traces a seed's change from the code that loads its id (AFG21)", async () => {
    const root = fixture();
    const seed = `---\n{\n  "id": "tool/seeded"\n}\n---\nHello.\n`;
    const plan = await select(root, [
      {
        path: "config/prompts/tool/seeded.md",
        status: "modified",
        before: () => seed,
        after: () => seed.replace("Hello.", "Hi."),
      },
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["seeds"]);
  });

  it("picks a free-scenario lane when the change reaches a surface no lane lists (AFG28)", async () => {
    const root = fixture();
    const plan = await select(
      root,
      [
        edit(
          root,
          "core/format.ts",
          project["core/format.ts"].replace(
            "toUpperCase()",
            "toLocaleUpperCase()"
          )
        ),
      ],
      {
        laneMap: {
          entries: [
            ...laneMap.filter((entry) => entry.lane !== "clock"),
            {
              lane: "free",
              surfaces: ["unknown:scripted by a model"],
              source: "static",
              at: "2026-11-30",
            },
          ],
        },
      }
    );
    expect(plan.wide).toBe(false);
    expect(plan.surfaces.uncovered).toStrictEqual(["tool:clock"]);
    expect(picked(plan)).toStrictEqual(["free"]);
  });

  it("collects the test files a traced declaration reaches", async () => {
    const root = fixture();
    const plan = await select(root, [
      edit(
        root,
        "core/format.ts",
        project["core/format.ts"].replace("toUpperCase()", "trim()")
      ),
    ]);
    expect(plan.release.tests).toContain("tests/clock.test.ts");
  });

  it("calls an empty lane map wide", async () => {
    const root = fixture();
    const plan = await select(root, [edit(root, "docs/x.md", "x")], {
      laneMap: { entries: [], problem: "the lane map is empty" },
    });
    expect(plan.wide).toBe(true);
  });
});

describe("what the selector must never miss (aff-check)", () => {
  it("walks through a lane's test helper to the lane script that imports it (AFG31)", async () => {
    const root = fixture();
    place(root, {
      "tests/helpers/fake-mail.ts": `import { shout } from "../../core/format";
export const fakeMail = () => shout("sent");
`,
      "scripts/e2e-mailer.ts": `import { fakeMail } from "../tests/helpers/fake-mail";
export function main() {
  return fakeMail();
}
`,
      "tests/fake-mail.test.ts": `import { fakeMail } from "./helpers/fake-mail";
export const used = fakeMail;
`,
    });
    const plan = await select(root, [shoutChange(root)]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toContain("mailer");
    const mailer = plan.release.lanes.find((lane) => lane.lane === "mailer");
    expect(mailer?.reasons[0]?.chain).toStrictEqual([
      "core/format.ts#shout",
      "tests/helpers/fake-mail.ts#fakeMail",
      "scripts/e2e-mailer.ts#main",
    ]);
    expect(plan.round.tests).toContain("tests/fake-mail.test.ts");
  });

  it("picks the lane whose harness starts a child script the change reaches, and a lane whose harness file changed (AFG31)", async () => {
    const root = fixture();
    place(root, {
      "scripts/e2e-media-run.ts": `import { spawnSync } from "node:child_process";
spawnSync("pnpm", ["exec", "tsx", "--import", "./scripts/lib/load.ts", "scripts/lib/child.ts"]);
`,
      "scripts/lib/child.ts": `import { shout } from "../../core/format";
console.log(shout("made"));
`,
      "scripts/lib/load.ts": `globalThis.loaded = true;
`,
      "scripts/lib/lane-map/evidence.json": JSON.stringify({
        lanes: [{ lane: "media-run", files: ["scripts/e2e-media-run.ts"] }],
      }),
    });
    const harness = readLaneHarness(root, {
      "test:e2e-media-run":
        "node scripts/gate-lock.ts lane -- tsx scripts/e2e-media-run.ts",
    });
    expect(harness.problem).toBeUndefined();
    expect(harness.files.get("scripts/lib/child.ts")).toStrictEqual([
      "media-run",
    ]);
    const plan = await select(root, [shoutChange(root)], { harness });
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toContain("media-run");
    const preload = await select(
      root,
      [edit(root, "scripts/lib/load.ts", "globalThis.loaded = false;\n")],
      { harness }
    );
    expect(picked(preload)).toStrictEqual(["media-run"]);
  });

  it("counts the files of a package script a harness runs by name as the lane's (GTM52)", () => {
    const root = fixture();
    place(root, {
      "scripts/e2e-migrates.ts": `import { spawnSync } from "node:child_process";
spawnSync("pnpm", ["db:migrate"]);
spawnSync("pnpm", ["-s", "seed:day"]);
`,
      "db/drizzle.config.ts": "export default {};\n",
      "scripts/seed-day.ts": "export {};\n",
      "db/unread.config.ts": "export default {};\n",
      "scripts/lib/lane-map/evidence.json": JSON.stringify({
        lanes: [{ lane: "migrates", files: ["scripts/e2e-migrates.ts"] }],
      }),
    });
    const harness = readLaneHarness(root, {
      "test:e2e-migrates": "tsx scripts/e2e-migrates.ts",
      "db:migrate": "drizzle-kit migrate --config db/drizzle.config.ts",
      "seed:day": "tsx scripts/seed-day.ts",
      "db:check": "drizzle-kit check --config db/unread.config.ts",
    });
    expect(harness.files.get("db/drizzle.config.ts")).toStrictEqual([
      "migrates",
    ]);
    expect(harness.files.get("scripts/seed-day.ts")).toStrictEqual([
      "migrates",
    ]);
    expect(harness.files.has("db/unread.config.ts")).toBe(false);
  });

  it("calls the change wide when the lane harness list is missing or unreadable (AFG31)", async () => {
    const root = fixture();
    const missing = readLaneHarness(root, {});
    expect(missing.problem).toContain("no lane harness list");
    const plan = await select(root, [shoutChange(root)], {
      harness: missing,
    });
    expect(plan.wide).toBe(true);
    const unread = await select(root, [shoutChange(root)], {
      harness: undefined,
    });
    expect(unread.wide).toBe(true);
  });

  it("picks a live-model lane for any tool or channel the change reaches, listed or not (AFG32)", async () => {
    const root = fixture();
    const plan = await select(root, [shoutChange(root)], {
      laneMap: {
        entries: [
          ...laneMap,
          {
            lane: "live",
            surfaces: ["channel:telegram", "unknown:live-model"],
            source: "static",
            at: "2026-11-30",
          },
        ],
      },
      lanes: [...lanes, "live"],
    });
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["clock", "live"]);
  });

  it("places eve's instrumentation and extensions folders on every chat, since eve loads them by folder (AFG33)", async () => {
    const root = fixture();
    const before = "export default { traceChannelRequests: true };\n";
    place(root, { "agent/instrumentation/otel.ts": before });
    const plan = await select(
      root,
      [
        {
          path: "agent/instrumentation/otel.ts",
          status: "modified",
          before: () => before,
          after: () => "export default { traceChannelRequests: false };\n",
        },
      ],
      {
        laneMap: {
          entries: [
            ...laneMap,
            {
              lane: "chat",
              surfaces: ["channel:telegram"],
              source: "static",
              at: "2026-11-30",
            },
          ],
        },
        lanes: [...lanes, "chat"],
      }
    );
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["chat"]);
  });
});

describe("the lanes AGENTS.md names for a kind of change (AFG35)", () => {
  it("picks the browser lane for the content screen and the request policy, and the made lane for made media", async () => {
    const root = fixture();
    const screen = await select(
      root,
      [
        edit(
          root,
          "core/content-screen/verdict.ts",
          "export const held = 1;\n"
        ),
      ],
      { lanes: [...lanes, "browser", "made"] }
    );
    expect(picked(screen)).toStrictEqual(["browser"]);
    const settings =
      "export const contentScreenConfig = { holdAt: 0.5 };\nexport const other = 1;\n";
    place(root, { "config/settings.ts": settings });
    const policy = await select(
      root,
      [
        {
          path: "config/settings.ts",
          status: "modified",
          before: () => settings,
          after: () => settings.replace("0.5", "0.6"),
        },
      ],
      { lanes: [...lanes, "browser", "made"] }
    );
    expect(picked(policy)).toStrictEqual(["browser"]);
    const other = await select(
      root,
      [
        {
          path: "config/settings.ts",
          status: "modified",
          before: () => settings,
          after: () => settings.replace("other = 1", "other = 2"),
        },
      ],
      { lanes: [...lanes, "browser", "made"] }
    );
    expect(picked(other)).toStrictEqual([]);
    const image = await select(
      root,
      [edit(root, "deploy/sandbox-image/Containerfile", "FROM x\n")],
      { lanes: [...lanes, "browser", "made"] }
    );
    expect(picked(image)).toStrictEqual(["made"]);
  });
});

/** A tools table and a feature table read by string, a generic reader of each, and tools naming their keys. */
const keyedFiles = {
  "config/tools.ts": `export const tools = {
  send_mail: { port: "mail", effect: "send" },
  list_mail: { port: "mail", effect: "read" },
  clock: { port: "clock", effect: "read" },
  orphan: { port: "none", effect: "read" },
} as const;
`,
  "config/features.ts": `export const launchFeatures = {
  loud: true,
  quiet: false,
};
`,
  "core/gate.ts": `import { tools } from "../config/tools";
import { launchFeatures } from "../config/features";

const rows: Record<string, { port: string; effect: string }> = tools;
const switches: Record<string, boolean> = launchFeatures;

export function gate(name: string) {
  return rows[name]?.port ?? "none";
}

export function featureOn(name: string) {
  return switches[name] === true;
}
`,
  "agent/tools/send_mail.ts": `import { stack } from "../../compose/stack";
import { featureOn, gate } from "../../core/gate";

export default async function run() {
  if (gate("send_mail") === "mail" && featureOn("quiet")) {
    await stack.mail.send("a@example.com");
  }
}
`,
  "agent/tools/list_mail.ts": `import { stack } from "../../compose/stack";
import { gate } from "../../core/gate";

export default async function run() {
  return gate("list_mail") === "mail" ? stack.mail.list() : [];
}
`,
  "agent/tools/clock.ts": `import { stack } from "../../compose/stack";
import { shout } from "../../core/format";
import { featureOn, gate } from "../../core/gate";

export default function run() {
  const loud = featureOn("loud");
  return gate("clock") === "clock" && loud ? shout(String(stack.clock())) : "";
}
`,
};

function keyedEdit(
  root: string,
  path: keyof typeof keyedFiles,
  from: string,
  to: string
): FileChange {
  const before = keyedFiles[path];
  const after = before.replace(from, to);
  expect(after).not.toBe(before);
  place(root, { [path]: after });
  return { path, status: "modified", before: () => before, after: () => after };
}

describe("tables read by a string key, traced per key (AFG50)", () => {
  it("a tool's row reaches the code that names that tool, not every reader of the table", async () => {
    const root = fixture();
    place(root, keyedFiles);
    const plan = await select(root, [
      keyedEdit(
        root,
        "config/tools.ts",
        'clock: { port: "clock", effect: "read" }',
        'clock: { port: "clock", effect: "write" }'
      ),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["clock"]);
  });

  it("a feature's switch reaches the code that names that feature", async () => {
    const root = fixture();
    place(root, keyedFiles);
    const plan = await select(root, [
      keyedEdit(root, "config/features.ts", "quiet: false", "quiet: true"),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-send"]);
  });

  it("a key nothing names is reached through its whole table, as before", async () => {
    const root = fixture();
    place(root, keyedFiles);
    const plan = await select(root, [
      keyedEdit(
        root,
        "config/tools.ts",
        'orphan: { port: "none", effect: "read" }',
        'orphan: { port: "none", effect: "send" }'
      ),
    ]);
    // Every reader of the table, here every tool, past the share that makes a change wide.
    expect(plan.wide).toBe(true);
    expect(plan.wideReasons.join(" ")).toContain(
      "config/tools.ts#tools.orphan.effect reaches"
    );
    expect(picked(plan)).toEqual(
      expect.arrayContaining(["clock", "mail-list", "mail-send"])
    );
  });

  it("a key's change reaches the code that reads the table whole, named or not (AFG54)", async () => {
    const root = fixture();
    const whole = {
      ...keyedFiles,
      // Every row read: the tools that only read, as a routine step is offered them.
      "core/limits.ts": `import { tools } from "../config/tools";

export const readTools = Object.entries(tools)
  .filter(([, row]) => row.effect === "read")
  .map(([name]) => name);
`,
      // The table under another name and a wider type, its keys read: a hash of the names.
      "core/plane.ts": `import { tools } from "../config/tools";

export const plane: { tools: Record<string, { port: string; effect: string }> } = { tools };

export function version() {
  return Object.keys(plane.tools).join(",");
}
`,
      "agent/tools/seeded.ts": `import { readTools } from "../../core/limits";

export const seeded = { id: "tool/seeded", words: () => readTools.join(" ") };
`,
      "agent/tools/fake_mail.ts": `import type { MailPort } from "../../core/ports/mail";
import { version } from "../../core/plane";

export const fakeMail: MailPort = {
  async send() {},
  async list() {
    return [version()];
  },
};
`,
    };
    place(root, whole);
    const field = await select(root, [
      keyedEdit(
        root,
        "config/tools.ts",
        'clock: { port: "clock", effect: "read" }',
        'clock: { port: "clock", effect: "write" }'
      ),
    ]);
    expect(field.wide).toBe(false);
    // The row's field: its readers by name, and the rows' readers; the keys' readers see no change.
    expect(picked(field)).toStrictEqual(["clock", "seeds"]);
    place(root, whole);
    const row = await select(root, [
      keyedEdit(
        root,
        "config/tools.ts",
        'clock: { port: "clock", effect: "read" }',
        'clock: { port: "clock", effect: "read", slow: true }'
      ),
    ]);
    // The row itself replaced: the keys' readers too (the hash, and the mail port it answers for),
    // which takes it past the share that makes a change wide. Without them it reaches one surface.
    // The added field is the start now, its separator its own (GTM11); it carries the row's reach.
    expect(row.wideReasons).toStrictEqual([
      "config/tools.ts#tools.clock.slow reaches 4 of 5 surfaces, over 40%",
    ]);
  });

  it("names every table it traces per key, each one a top-level object of the tree", () => {
    const tree = join(import.meta.dirname, "../..");
    expect(
      keyedTables.map((table) => `${table.file}#${table.container}`)
    ).toStrictEqual([
      "config/tools.ts#tools",
      "config/features.ts#launchFeatures",
      "config/features.ts#crmConnectorFeatures",
      "config/features.ts#workConnectorFeatures",
      "config/features.ts#speakUpFeatures",
      "core/telemetry/counters.ts#pointClosures",
    ]);
    for (const table of keyedTables) {
      const units = unitsOf(
        parse(table.file, readFileSync(join(tree, table.file), "utf8"))
      );
      expect(
        units.some(
          (unit) => unit.key === table.container && unit.kind === "declaration"
        )
      ).toBe(true);
      expect(
        units.filter((unit) => unit.parent === table.container).length
      ).toBeGreaterThan(0);
    }
  });
});

/** A registry of definitions, a harness that prices by id from two of them, and a product reader of all. */
const registryFiles = {
  "core/define.ts": `export function defineAdapter<T extends { handling: { adapterId: string } }>(input: T) {
  return { ...input, id: input.handling.adapterId };
}
`,
  "adapters/a/definition.ts": `import { defineAdapter } from "../../core/define";
export const aDefinition = defineAdapter({ handling: { adapterId: "a" }, pricing: () => 1, limit: 1 });
`,
  "adapters/b/definition.ts": `import { defineAdapter } from "../../core/define";
export const bDefinition = defineAdapter({ handling: { adapterId: "b" }, pricing: () => 2, limit: 2 });
`,
  "adapters/c/definition.ts": `import { defineAdapter } from "../../core/define";
export const cDefinition = defineAdapter({ handling: { adapterId: "c" }, pricing: () => 3, limit: 3 });
`,
  "compose/registry.ts": `import { aDefinition } from "../adapters/a/definition";
import { bDefinition } from "../adapters/b/definition";
import { cDefinition } from "../adapters/c/definition";

export const adapterRegistry = [aDefinition, bDefinition, cDefinition];
`,
  "scripts/lib/live-budget.ts": `import { adapterRegistry } from "../../compose/registry";

function priceListFor(model: string) {
  if (model.startsWith("x-")) return "a";
  return model.includes("/") ? "b" : "a";
}

export function priceOf(model: string) {
  return adapterRegistry.find(({ id }) => id === priceListFor(model))?.pricing() ?? 0;
}
`,
};

const budgetHarness = {
  files: new Map([["scripts/lib/live-budget.ts", ["budget"]]]),
};

function registryEdit(
  root: string,
  path: keyof typeof registryFiles,
  from: string,
  to: string
): FileChange {
  const before = registryFiles[path];
  const after = before.replace(from, to);
  expect(after).not.toBe(before);
  place(root, { [path]: after });
  return { path, status: "modified", before: () => before, after: () => after };
}

/** A settings object and the tools that read it, for member starts (GTM10, GTM11). */
const settingsBefore = `export const oneReply = {
  messageChars: 3800,
  captionChars: 1000,
};
`;
const settingsFiles = {
  "config/settings.ts": settingsBefore,
  "agent/tools/clock.ts": `import { oneReply } from "../../config/settings";

export default function run() {
  return oneReply.messageChars;
}
`,
  "agent/tools/list_mail.ts": `import { oneReply } from "../../config/settings";

export default function run() {
  return oneReply.captionChars;
}
`,
  "agent/tools/send_mail.ts": `import { oneReply } from "../../config/settings";

export default function run() {
  return oneReply.channelChars;
}
`,
};

function settingsEdit(root: string, after: string): FileChange {
  place(root, { "config/settings.ts": after });
  return {
    path: "config/settings.ts",
    status: "modified",
    before: () => settingsBefore,
    after: () => after,
  };
}

/** A closed list of literal places, its reader, and a tool writing each place (GTM12). */
const listBefore = `export const failurePlaces = ["mail send", "clock read"] as const;

const known: ReadonlySet<string> = new Set(failurePlaces);

export function failureCodeOf(where: string) {
  return known.has(where) ? where.replaceAll(" ", "_") : "other";
}
`;
const listFiles = {
  "core/telemetry/failure-places.ts": listBefore,
  "core/log.ts": `import { failureCodeOf } from "./telemetry/failure-places";

export function logFailure(where: string) {
  return failureCodeOf(where);
}
`,
  "agent/tools/send_mail.ts": `import { logFailure } from "../../core/log";

export default function run() {
  return logFailure("mail send");
}
`,
  "agent/tools/clock.ts": `import { logFailure } from "../../core/log";

export default function run() {
  return logFailure("clock read");
}
`,
  "agent/tools/list_mail.ts": `import { logFailure } from "../../core/log";

export default function run() {
  return logFailure("list read");
}
`,
};

function listEdit(root: string, after: string): FileChange {
  place(root, { "core/telemetry/failure-places.ts": after });
  return {
    path: "core/telemetry/failure-places.ts",
    status: "modified",
    before: () => listBefore,
    after: () => after,
  };
}

const shoutStart = (plan: Awaited<ReturnType<typeof selectAffected>>) =>
  plan.trace.perStart.find((start) => start.start === "core/format.ts#shout");

describe("the trace starts where a change is, not at its container (GTM10 to GTM13)", () => {
  it("an object literal's added member is a change to that member alone; an enum's is the enum's", () => {
    const before = "export const s = {\n  a: 1,\n  b: 2\n};";
    expect(
      diff(before, before.replace("b: 2", "b: 2,\n  c: 3")).map(
        (unit) => `${unit.change} ${unit.key}`
      )
    ).toStrictEqual(["added s.c"]);
    expect(
      diff(before, before.replace("a: 1,\n", "")).map(
        (unit) => `${unit.change} ${unit.key}`
      )
    ).toStrictEqual(["removed s.a"]);
    const numbered = "export enum E { A, B }";
    expect(
      diff(numbered, "export enum E { C, A, B }")
        .map((unit) => `${unit.change} ${unit.key}`)
        .toSorted()
    ).toStrictEqual(["added E.C", "changed E"]);
  });

  it("an added member reaches only its readers, not every reader of the object", async () => {
    const root = fixture();
    place(root, {
      ...settingsFiles,
      // A test's mock of the module spreads the object into its own: followed there, not taken
      // as every reader of the module's object.
      "tests/helpers/switch.ts": `import type * as settings from "../../config/settings";

export function withSwitch(real: typeof settings): typeof settings {
  return { ...real, oneReply: { ...real.oneReply, captionChars: 1 } };
}
`,
    });
    const plan = await select(root, [
      settingsEdit(
        root,
        settingsBefore.replace(
          "messageChars: 3800,",
          "messageChars: 3800,\n  channelChars: 4096,"
        )
      ),
    ]);
    expect(plan.changed.declarations.map((unit) => unit.key)).toStrictEqual([
      "oneReply.channelChars",
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-send"]);
  });

  it("an added member still reaches the code that uses its object whole", async () => {
    const root = fixture();
    place(root, {
      ...settingsFiles,
      "agent/tools/list_mail.ts": `import { oneReply } from "../../config/settings";

export default function run() {
  return JSON.stringify({ ...oneReply });
}
`,
    });
    const plan = await select(root, [
      settingsEdit(
        root,
        settingsBefore.replace(
          "messageChars: 3800,",
          "messageChars: 3800,\n  channelChars: 4096,"
        )
      ),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-list", "mail-send"]);
  });

  it("a member added to an object handed to a factory reaches what the factory builds, whole", async () => {
    const root = fixture();
    const wiredBefore = `function make(options: { a: number; b?: number }) {
  return { ...options };
}

export const wired = make({ a: 1 });
`;
    place(root, {
      "compose/wired.ts": wiredBefore,
      "agent/tools/clock.ts": `import { wired } from "../../compose/wired";

export default function run() {
  return wired.a;
}
`,
    });
    const wiredAfter = wiredBefore.replace(
      "make({ a: 1 })",
      "make({ a: 1, b: 2 })"
    );
    place(root, { "compose/wired.ts": wiredAfter });
    const plan = await select(root, [
      {
        path: "compose/wired.ts",
        status: "modified",
        before: () => wiredBefore,
        after: () => wiredAfter,
      },
    ]);
    expect(plan.changed.declarations.map((unit) => unit.key)).toStrictEqual([
      "wired.b",
    ]);
    expect(picked(plan)).toContain("clock");
  });

  it("a setting's changed key reaches its readers and a read of its object by a computed key", async () => {
    const root = fixture();
    place(root, {
      ...settingsFiles,
      "agent/tools/clock.ts": `import { oneReply } from "../../config/settings";

export default function run(key: "messageChars" | "captionChars") {
  return oneReply[key];
}
`,
      "agent/tools/send_mail.ts": `import { oneReply } from "../../config/settings";

export default function run() {
  return oneReply.messageChars;
}
`,
    });
    const plan = await select(root, [
      settingsEdit(
        root,
        settingsBefore.replace("captionChars: 1000", "captionChars: 900")
      ),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["clock", "mail-list"]);
  });

  it("a closed list's added entry reaches where that literal is written, and the list's tests", async () => {
    const root = fixture();
    place(root, listFiles);
    const plan = await select(root, [
      listEdit(
        root,
        listBefore.replace('"clock read"]', '"clock read", "list read"]')
      ),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-list"]);
    expect(plan.release.tests).toContain(
      "tests/telemetry/failure-places.test.ts"
    );
  });

  it("a closed list's added entry reaches a place that builds it at run time from a template (GTM20)", async () => {
    const root = fixture();
    place(root, {
      ...listFiles,
      "agent/tools/list_mail.ts": `import { logFailure } from "../../core/log";

export default function run(what = "read") {
  return logFailure(\`list \${what}\`);
}
`,
    });
    const plan = await select(root, [
      listEdit(
        root,
        listBefore.replace('"clock read"]', '"clock read", "list read"]')
      ),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-list"]);
  });

  it("an import that now names something else changes the units using it (GTM20)", async () => {
    const root = fixture();
    place(root, {
      "core/loud.ts":
        "export function shout(text: string) {\n  return `${text}!`;\n}\n",
    });
    const plan = await select(root, [
      edit(
        root,
        "agent/tools/clock.ts",
        project["agent/tools/clock.ts"].replace(
          '"../../core/format"',
          '"../../core/loud"'
        )
      ),
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["clock"]);
  });

  it("a re-export that now names something else reaches its importers' users (GTM20)", async () => {
    const root = fixture();
    const barrel = 'export { shout } from "./format";\n';
    place(root, {
      "core/loud.ts":
        "export function shout(text: string) {\n  return `${text}!`;\n}\n",
      "core/index.ts": barrel,
      "agent/tools/list_mail.ts": `import { stack } from "../../compose/stack";
import { shout } from "../../core/index";

export default async function run() {
  return (await stack.mail.list()).map(shout);
}
`,
    });
    const after = barrel.replace("./format", "./loud");
    place(root, { "core/index.ts": after });
    const change = (text: string): FileChange => ({
      path: "core/index.ts",
      status: "modified",
      before: () => barrel,
      after: () => text,
    });
    const plan = await select(root, [change(after)]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-list"]);
    const star = await select(root, [
      change(`${barrel}export * from "./loud";\n`),
    ]);
    expect(star.wide).toBe(true);
  });

  it("a closed list changed outside its entries is traced whole, through every reader", async () => {
    const root = fixture();
    place(root, listFiles);
    const plan = await select(root, [
      listEdit(
        root,
        listBefore.replace(
          '["mail send", "clock read"] as const',
          '["mail send", "clock read"].slice(0) as readonly string[]'
        )
      ),
    ]);
    expect(plan.wide).toBe(true);
    expect(plan.wideReasons.join(" ")).toContain(
      "core/telemetry/failure-places.ts#failurePlaces reaches"
    );
  });

  it("a walk that meets a unit another start walked whole takes its reach unchanged", async () => {
    const root = fixture();
    const clockChange = edit(
      root,
      "agent/tools/clock.ts",
      project["agent/tools/clock.ts"].replace(
        "String(stack.clock())",
        "String(stack.clock() + 1)"
      )
    );
    const alone = await select(root, [shoutChange(root)]);
    const both = await select(root, [clockChange, shoutChange(root)]);
    expect(shoutStart(both)?.visited).toBe(shoutStart(alone)?.visited);
    expect(shoutStart(both)?.surfaces).toBe(shoutStart(alone)?.surfaces);
    expect(picked(both)).toStrictEqual(picked(alone));
    expect(both.wide).toBe(false);
  });
});

describe("a harness that reads a product table by id, narrowed (AFG51)", () => {
  it("a definition the harness cannot read no longer reaches its lanes through it", async () => {
    const root = fixture();
    place(root, registryFiles);
    const plan = await select(
      root,
      [registryEdit(root, "adapters/c/definition.ts", "limit: 3", "limit: 4")],
      { harness: budgetHarness, lanes: [...lanes, "budget"] }
    );
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual([]);
  });

  it("a definition it can read, and the table itself, still reach them", async () => {
    const root = fixture();
    place(root, registryFiles);
    const read = await select(
      root,
      [
        registryEdit(
          root,
          "adapters/b/definition.ts",
          "pricing: () => 2",
          "pricing: () => 5"
        ),
      ],
      { harness: budgetHarness, lanes: [...lanes, "budget"] }
    );
    expect(picked(read)).toStrictEqual(["budget"]);
    const table = await select(
      root,
      [
        registryEdit(
          root,
          "compose/registry.ts",
          "[aDefinition, bDefinition, cDefinition]",
          "[bDefinition, aDefinition, cDefinition]"
        ),
      ],
      { harness: budgetHarness, lanes: [...lanes, "budget"] }
    );
    expect(picked(table)).toStrictEqual(["budget"]);
  });

  it("reads an entry made by a factory, or spread from one, by its own file's id", async () => {
    const root = fixture();
    place(root, {
      ...registryFiles,
      "adapters/c/definition.ts": `import { defineAdapter } from "../../core/define";
export const cDefinitions = () => [defineAdapter({ handling: { adapterId: "c" }, pricing: () => 3, limit: 3 })];
`,
      "adapters/b/definition.ts": `import { defineAdapter } from "../../core/define";
export const bDefinition = () => defineAdapter({ handling: { adapterId: "b" }, pricing: () => 2, limit: 2 });
`,
      "compose/registry.ts": `import { aDefinition } from "../adapters/a/definition";
import { bDefinition } from "../adapters/b/definition";
import { cDefinitions } from "../adapters/c/definition";

export const adapterRegistry = [aDefinition, bDefinition(), ...cDefinitions()];
`,
    });
    const change = (
      path: string,
      before: string,
      after: string
    ): FileChange => {
      place(root, { [path]: after });
      return {
        path,
        status: "modified",
        before: () => before,
        after: () => after,
      };
    };
    const c = `import { defineAdapter } from "../../core/define";
export const cDefinitions = () => [defineAdapter({ handling: { adapterId: "c" }, pricing: () => 3, limit: 3 })];
`;
    const unread = await select(
      root,
      [
        change(
          "adapters/c/definition.ts",
          c,
          c.replace("limit: 3", "limit: 4")
        ),
      ],
      {
        harness: budgetHarness,
        lanes: [...lanes, "budget"],
      }
    );
    expect(picked(unread)).toStrictEqual([]);
    const b = `import { defineAdapter } from "../../core/define";
export const bDefinition = () => defineAdapter({ handling: { adapterId: "b" }, pricing: () => 2, limit: 2 });
`;
    const read = await select(
      root,
      [
        change(
          "adapters/b/definition.ts",
          b,
          b.replace("pricing: () => 2", "pricing: () => 7")
        ),
      ],
      {
        harness: budgetHarness,
        lanes: [...lanes, "budget"],
      }
    );
    expect(picked(read)).toStrictEqual(["budget"]);
  });

  it("narrows nothing once the harness reads the table any other way", async () => {
    const root = fixture();
    place(root, {
      ...registryFiles,
      "scripts/lib/live-budget.ts": `${registryFiles["scripts/lib/live-budget.ts"]}
export const every = () => adapterRegistry.map(({ id }) => id);
`,
    });
    const plan = await select(
      root,
      [registryEdit(root, "adapters/c/definition.ts", "limit: 3", "limit: 4")],
      { harness: budgetHarness, lanes: [...lanes, "budget"] }
    );
    expect(picked(plan)).toStrictEqual(["budget"]);
  });

  it("the tree's live budget still reads the registry by id alone, from three ids", () => {
    const tree = join(import.meta.dirname, "../..");
    expect(narrowedReaders).toStrictEqual([
      {
        table: { file: "compose/registry.ts", key: "adapterRegistry" },
        reader: "scripts/lib/live-budget.ts",
      },
    ]);
    const reader = parse(
      "scripts/lib/live-budget.ts",
      readFileSync(join(tree, "scripts/lib/live-budget.ts"), "utf8")
    );
    expect(idsReadBy(reader, "adapterRegistry")?.toSorted()).toStrictEqual([
      "openai",
      "openrouter",
      "typesafe",
    ]);
  });
});

describe("the round's checks for an uncommitted change (AFG52)", () => {
  it("names the unit tests to run, related and traced, as one command, and no lane", async () => {
    const root = fixture();
    const plan = await select(root, [shoutChange(root)], {
      related: () => Promise.resolve(["core/format.test.ts"]),
    });
    const report = roundReport(plan);
    expect(report.split("\n")).toStrictEqual([
      "Round checks for the uncommitted change: 1 files, 1 declarations, 2 unit test files",
      "  core/format.test.ts",
      "  tests/clock.test.ts",
      "Run: pnpm exec vitest run --maxWorkers=2 core/format.test.ts tests/clock.test.ts",
      "Lint: pnpm exec oxlint core/format.ts",
    ]);
    expect(report).not.toContain("clock:");
    expect(report).not.toContain("lane");
  });

  it("says so when nothing is uncommitted", async () => {
    const root = fixture();
    expect(roundReport(await select(root, []))).toBe(
      "Round checks: no uncommitted change."
    );
  });
});

describe("the rules for what is not traced as TypeScript", () => {
  it("calls a migration, the lockfile, a patch, a compose file and a build setting wide (AFG22)", () => {
    for (const path of [
      "db/migrations/0108_x.sql",
      "pnpm-lock.yaml",
      "patches/eve.patch",
      "compose.yaml",
      "deploy/au-host/compose.prod.yaml",
      "tsconfig.json",
      "next.config.ts",
      "Dockerfile",
    ]) {
      expect(rule(path).wide).toBeDefined();
    }
  });

  it("sends docs to the docs tests and the site to the render lane and site tests (AFG23)", () => {
    expect(rule("docs/architecture.md")).toMatchObject({
      tests: ["tests/docs"],
    });
    expect(rule("README.md").wide).toBeUndefined();
    expect(rule("site/src/style.css")).toMatchObject({
      lanes: [{ lane: "render" }],
      tests: ["tests/site"],
    });
  });

  it("places deploy files on the deploy surface, a lane script on its lane, a test on itself (AFG24)", () => {
    expect(rule("deploy/au-host/host.sh").surfaces).toStrictEqual(["deploy"]);
    expect(rule("scripts/e2e-gate.ts").lanes?.[0]?.lane).toBe("gate");
    expect(rule("tests/x/y.test.ts").tests).toStrictEqual([
      "tests/x/y.test.ts",
    ]);
    expect(rule("agent/tools/x.ts").typescript).toBe(true);
  });

  it("reads a seed's id, and a package.json change confined to scripts (AFG25)", () => {
    expect(seedId(`---\n{"id": "tool/accounts"}\n---\nx`)).toBe(
      "tool/accounts"
    );
    expect(seedId("no front matter")).toBeUndefined();
    const was = JSON.stringify({
      scripts: { a: "1", "test:e2e-gate": "x" },
      dependencies: { z: "1" },
    });
    expect(packageChange(was, was.replace('"x"', '"y"')).scripts).toStrictEqual(
      ["test:e2e-gate"]
    );
    expect(
      packageChange(was, was.replace('"z":"1"', '"z":"2"')).wide
    ).toContain("dependencies");
    expect(
      rule("package.json", was, was.replace('"x"', '"y"')).lanes
    ).toStrictEqual([
      { lane: "gate", why: 'its script "test:e2e-gate" changed' },
    ]);
  });

  it("matches a reached surface to the lane map's ids, by kind wildcards too", () => {
    expect(
      surfaceMatches("tool:calendar_list_events", "tool:calendar-list-events")
    ).toBe(true);
    expect(surfaceMatches("channel:*", "channel:telegram")).toBe(true);
    expect(surfaceMatches("route:/ops/prompts", "route:/ops*")).toBe(true);
    expect(surfaceMatches("tool:a", "tool:b")).toBe(false);
  });
});

describe("changed declarations by syntax tree", () => {
  it("finds the one member of a nested settings object that changed", () => {
    const before =
      "export const settings = { signUp: { ttl: 10, tries: 5 }, other: 1 };";
    expect(diff(before, before.replace("ttl: 10", "ttl: 11"))).toStrictEqual([
      {
        key: "settings.signUp.ttl",
        change: "changed",
        kind: "member",
        parent: "settings.signUp",
      },
    ]);
  });

  it("ignores comments and layout, and sees a change inside a template literal", () => {
    const before =
      "export const a = `x ${1} // y`;\nexport function f() { return 1; }";
    expect(
      diff(
        before,
        `/** doc */\n${before.replace("return 1;", "\n  return 1 ;")}`
      )
    ).toStrictEqual([]);
    expect(
      diff(before, before.replace("// y", "// z")).map((unit) => unit.key)
    ).toStrictEqual(["a"]);
  });

  it("reports added and removed declarations and class members", () => {
    const before = "export class A { one() { return 1; } }";
    const after = "export class A { two() { return 2; } }\nexport const b = 1;";
    expect(
      diff(before, after)
        .map((unit) => `${unit.change} ${unit.key}`)
        .toSorted()
    ).toStrictEqual(["added A.two", "added b", "removed A.one"]);
  });
});

/**
 * A zod of our own for the fixture (GTM40): an object schema whose output maps its shape's keys,
 * so the type checker links a read of the parsed data to the shape's key, as zod's own types do.
 */
const fixtureZod = {
  "node_modules/zod/package.json": JSON.stringify({
    name: "zod",
    types: "index.d.ts",
  }),
  "node_modules/zod/index.d.ts": `export interface ZodType<O> {
  readonly _zod: { readonly output: O };
  parse(input: unknown): O;
  default(value: O): ZodType<O>;
  prefault(value: unknown): ZodType<O>;
}
type Shape = Record<string, ZodType<unknown>>;
export interface ZodObject<T extends Shape>
  extends ZodType<{ [K in keyof T]: T[K]["_zod"]["output"] }> {
  readonly shape: T;
  extend<U extends Shape>(shape: U): ZodObject<T & U>;
}
export declare const z: {
  strictObject<T extends Shape>(shape: T): ZodObject<T>;
  string(): ZodType<string>;
};
`,
};

const planeBefore = `import { z } from "zod";

export const taskCopySchema = z.strictObject({
  quiet: z.string().default("Quiet."),
  loud: z.string().default("Loud."),
});

const baseControlPlaneSchema = z.strictObject({
  copy: z.strictObject({ tasks: taskCopySchema.prefault({}) }),
  markets: z.strictObject({ open: z.string().default("au") }),
});

export const controlPlaneSchema = baseControlPlaneSchema.extend({});
`;

/** A control plane parsed from a zod schema, and three tools that read it (GTM40). */
const planeFiles = {
  ...fixtureZod,
  "core/control-plane/types.ts": planeBefore,
  "core/control-plane/define.ts": `import { controlPlaneSchema } from "./types";

export function definePlane(input: unknown) {
  return controlPlaneSchema.parse(input);
}
`,
  "core/lines.ts": `/** Its own type for the words, not the schema's: followed by name, not by type. */
export function lines(words: { readonly quiet: string; readonly loud: string }) {
  return words.quiet;
}
`,
  "agent/tools/send_mail.ts": `import { definePlane } from "../../core/control-plane/define";

export default function run() {
  return definePlane({}).copy.tasks.quiet;
}
`,
  "agent/tools/list_mail.ts": `import { definePlane } from "../../core/control-plane/define";

export default function run() {
  const copy = definePlane({}).copy.tasks;
  return copy.loud;
}
`,
  "agent/tools/clock.ts": `import { definePlane } from "../../core/control-plane/define";

export default function run() {
  return definePlane({}).markets.open;
}
`,
};

function planeEdit(root: string, from: string, to: string): FileChange {
  const after = planeBefore.replace(from, to);
  expect(after).not.toBe(planeBefore);
  place(root, { "core/control-plane/types.ts": after });
  return {
    path: "core/control-plane/types.ts",
    status: "modified",
    before: () => planeBefore,
    after: () => after,
  };
}

describe("a schema's key, a setting's key and a metric's name are starts of their own (GTM40, GTM42)", () => {
  it("a zod shape's keys are units, the default's keys with them, and an extended shape's too", () => {
    const before = `import { z } from "zod";
export const s = z.strictObject({ a: z.string(), b: z.string() }).default({ a: "x", b: "y" });
export const t = base.extend({ c: z.string() }).superRefine(() => undefined);
`;
    expect(
      diff(before, before.replace('a: "x"', 'a: "z"')).map(
        (unit) => `${unit.change} ${unit.key}`
      )
    ).toStrictEqual(["changed s.a"]);
    expect(
      diff(
        before,
        before.replace("b: z.string() }", "b: z.string(), d: z.string() }")
      ).map((unit) => `${unit.change} ${unit.key}`)
    ).toStrictEqual(["added s.d"]);
    expect(
      diff(before, before.replace("c: z.string()", "c: z.number()")).map(
        (unit) => `${unit.change} ${unit.key}`
      )
    ).toStrictEqual(["changed t.c"]);
  });

  it("a copy key reaches its readers, also through a local and a function of ours, not every parse", async () => {
    const root = fixture();
    place(root, {
      ...planeFiles,
      "agent/tools/list_mail.ts": `import { definePlane } from "../../core/control-plane/define";
import { lines } from "../../core/lines";

export default function run() {
  const copy = definePlane({}).copy.tasks;
  return lines(copy);
}
`,
    });
    const plan = await select(root, [
      planeEdit(root, 'default("Quiet.")', 'default("Hush.")'),
    ]);
    expect(plan.changed.declarations.map((unit) => unit.key)).toStrictEqual([
      "taskCopySchema.quiet",
    ]);
    expect(plan.wide).toBe(false);
    // The clock reads only the markets: the copy's parse takes only typed code (typedParses).
    expect(picked(plan)).toStrictEqual(["mail-list", "mail-send"]);
  });

  it("a copy key is not reached where another key is read", async () => {
    const root = fixture();
    place(root, planeFiles);
    const plan = await select(root, [
      planeEdit(root, 'default("Quiet.")', 'default("Hush.")'),
    ]);
    expect(picked(plan)).toStrictEqual(["mail-send"]);
  });

  it("a key outside the typed part changes what the parse accepts: every parse is reached", async () => {
    const root = fixture();
    place(root, planeFiles);
    const plan = await select(root, [
      planeEdit(root, 'default("au")', 'default("nz")'),
    ]);
    expect(plan.changed.declarations.map((unit) => unit.key)).toStrictEqual([
      "baseControlPlaneSchema.markets.open",
    ]);
    // Every tool parses the plane: all three, and wide here, where they are most of the surfaces.
    expect(picked(plan)).toStrictEqual(
      expect.arrayContaining(["clock", "mail-list", "mail-send"])
    );
  });

  it("a schema copied by its shape into another keeps its keys' path", async () => {
    const root = fixture();
    const betaBefore = `import { z } from "zod";

export const betaCopySchema = z.strictObject({
  soon: z.string().default("Soon."),
  last: z.string().default("Last."),
});
`;
    const betaAfter = betaBefore.replace(
      'default("Soon.")',
      'default("A week left.")'
    );
    place(root, {
      ...planeFiles,
      "core/beta/copy.ts": betaAfter,
      "core/control-plane/types.ts": `import { z } from "zod";
import { betaCopySchema } from "../beta/copy";

const baseControlPlaneSchema = z.strictObject({
  copy: z.strictObject({ beta: z.strictObject(betaCopySchema.shape) }),
});

export const controlPlaneSchema = baseControlPlaneSchema.extend({});
`,
      "agent/tools/send_mail.ts": `import { definePlane } from "../../core/control-plane/define";

export default function run() {
  return definePlane({}).copy.beta.soon;
}
`,
      "agent/tools/list_mail.ts": `import { definePlane } from "../../core/control-plane/define";

export default function run() {
  return definePlane({}).copy.beta.last;
}
`,
    });
    const plan = await select(root, [
      {
        path: "core/beta/copy.ts",
        status: "modified",
        before: () => betaBefore,
        after: () => betaAfter,
      },
    ]);
    expect(picked(plan)).toStrictEqual(["mail-send"]);
  });

  it("a setting destructured by its readers reaches only the reader of its own key", async () => {
    const root = fixture();
    const before = `export const agentProtocols = {
  findTime: { windowDays: 7 },
  other: { count: 1 },
};
`;
    const after = before.replace("windowDays: 7", "windowDays: 10");
    place(root, {
      "config/settings.ts": after,
      "agent/tools/send_mail.ts": `import { agentProtocols } from "../../config/settings";

const { findTime } = agentProtocols;

export default function run() {
  return findTime.windowDays;
}
`,
      "agent/tools/list_mail.ts": `import { agentProtocols } from "../../config/settings";

const { other } = agentProtocols;

export default function run() {
  return other.count;
}
`,
      "agent/tools/clock.ts": `import { agentProtocols } from "../../config/settings";

export default function run() {
  return Object.keys(agentProtocols).length;
}
`,
    });
    const plan = await select(root, [
      {
        path: "config/settings.ts",
        status: "modified",
        before: () => before,
        after: () => after,
      },
    ]);
    // The clock reads the object whole by `Object.keys`: kept, as every use that cannot be followed.
    expect(picked(plan)).toStrictEqual(["clock", "mail-send"]);
  });

  it("a setting read by a computed key keeps its reader; one handed on in a typed member is followed there", async () => {
    const root = fixture();
    const before = `export const screen = {
  boundary: { browser: { otherwise: false } },
  limit: 3,
};
`;
    const after = before.replace("otherwise: false", "otherwise: true");
    place(root, {
      "config/settings.ts": after,
      "agent/tools/send_mail.ts": `import { screen } from "../../config/settings";

export default function run(step: keyof typeof screen.boundary) {
  return screen.boundary[step];
}
`,
      "core/deps.ts": `import type { screen } from "../config/settings";

export interface Deps {
  readonly tuning?: typeof screen;
}

export function make(deps: Deps) {
  const tuning = deps.tuning;
  if (tuning === undefined) return 0;
  return tuning.limit;
}
`,
      "agent/tools/list_mail.ts": `import { screen } from "../../config/settings";
import { make } from "../../core/deps";

export default function run() {
  return make({ tuning: screen });
}
`,
    });
    const plan = await select(root, [
      {
        path: "config/settings.ts",
        status: "modified",
        before: () => before,
        after: () => after,
      },
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-send"]);
  });

  it("a metric name added reaches where it is recorded and the list's whole readers, not its per-name ones", async () => {
    const root = fixture();
    const before = `export const metricNames = ["mail.sent", "clock.read"] as const;
`;
    const after = `export const metricNames = ["mail.sent", "clock.read", "mail.listed"] as const;
`;
    place(root, {
      "core/ports/telemetry.ts": after,
      "core/telemetry/labels.ts": `import { metricNames } from "../ports/telemetry";

const telemetryNames: ReadonlySet<string> = new Set(metricNames);

export function record(name: string) {
  return telemetryNames.has(name) ? name : "other";
}
`,
      "agent/tools/clock.ts": `import { record } from "../../core/telemetry/labels";

export default function run() {
  return record("clock.read");
}
`,
      "agent/tools/list_mail.ts": `import { record } from "../../core/telemetry/labels";

export default function run() {
  return record("mail.listed");
}
`,
      "agent/tools/send_mail.ts": `import { metricNames } from "../../core/ports/telemetry";

export default function run() {
  return metricNames.filter((name) => name.startsWith("mail."));
}
`,
    });
    const plan = await select(root, [
      {
        path: "core/ports/telemetry.ts",
        status: "modified",
        before: () => before,
        after: () => after,
      },
    ]);
    expect(plan.wide).toBe(false);
    expect(picked(plan)).toStrictEqual(["mail-list", "mail-send"]);
  });

  it("names every list, parse and guard it narrows by, each one a unit of the tree", () => {
    const tree = join(import.meta.dirname, "../..");
    const unitsIn = (path: string) =>
      unitsOf(parse(path, readFileSync(join(tree, path), "utf8"))).map(
        (unit) => `${path}#${unit.key}`
      );
    const named: string[] = [];
    for (const list of closedLists) {
      named.push(`${list.file}#${list.container}`, ...(list.perName ?? []));
    }
    for (const one of typedParses) {
      named.push(
        `${one.file}#${one.schema}`,
        ...one.keys.map((key) => `${one.file}#baseControlPlaneSchema.${key}`),
        ...one.guards
      );
    }
    expect(named).toStrictEqual([
      "core/telemetry/failure-places.ts#failurePlaces",
      "core/ports/telemetry.ts#metricNames",
      "core/telemetry/labels.ts#telemetryNames",
      "compose/observability.ts#closedListsFor/names",
      "core/telemetry/counters.ts#counterPointNames",
      "core/control-plane/types.ts#controlPlaneSchema",
      "core/control-plane/types.ts#baseControlPlaneSchema.copy",
      "core/control-plane/overrides.ts#wordingChanges",
      "core/control-plane/overrides.ts#wordingChanges/was",
    ]);
    for (const id of named) {
      expect(unitsIn(id.slice(0, id.indexOf("#")))).toContain(id);
    }
  });

  it("a counter table's key with a dot in it is traced by that whole key", async () => {
    const root = fixture();
    const before = `const pointClosures = {
  "mail.sent": { outcome: ["sent"] },
};

export function closureOf(name: string) {
  return Object.hasOwn(pointClosures, name) ? name : undefined;
}
`;
    const after = before.replace(
      '  "mail.sent": { outcome: ["sent"] },',
      '  "mail.sent": { outcome: ["sent"] },\n  "mail.listed": { outcome: ["listed"] },'
    );
    place(root, {
      "core/telemetry/counters.ts": after,
      // The name is an entry of the metric list too: a sibling there, not a place that records it.
      "core/ports/telemetry.ts": `export const metricNames = ["mail.sent", "mail.listed"] as const;
`,
      "agent/tools/clock.ts": `import { metricNames } from "../../core/ports/telemetry";

export default function run() {
  return metricNames.length;
}
`,
      "agent/tools/list_mail.ts": `import { closureOf } from "../../core/telemetry/counters";

export default function run() {
  return closureOf("mail.listed");
}
`,
      "agent/tools/send_mail.ts": `export default function run() {
  return "mail";
}
`,
    });
    const plan = await select(root, [
      {
        path: "core/telemetry/counters.ts",
        status: "modified",
        before: () => before,
        after: () => after,
      },
    ]);
    expect(
      plan.changed.declarations.map((unit) => `${unit.change} ${unit.key}`)
    ).toStrictEqual([
      "added pointClosures.mail.listed",
      "added pointClosures.mail.listed.outcome",
    ]);
    expect(picked(plan)).toStrictEqual(["mail-list"]);
  });
});
