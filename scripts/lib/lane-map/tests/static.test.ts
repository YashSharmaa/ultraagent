/**
 * The static lane map's read (AFG41, AFG42), on a tree made here: what a lane's literals name, read
 * by AST, and what they must not be read as.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readLanes } from "../static.ts";
import { appRoute, matchPattern, readUniverse } from "../universe.ts";

let root = "";
const manifest = JSON.stringify({
  scripts: {
    "test:e2e-demo":
      "node scripts/gate-lock.ts lane -- tsx scripts/e2e-demo.ts",
    "test:e2e-free":
      "node scripts/gate-lock.ts lane -- tsx scripts/e2e-free.ts",
  },
});

function put(file: string, text: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

const routeTable = Array.from(
  { length: 30 },
  (_, at) => `"/account/r${String(at)}"`
).join(", ");

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lane-map-"));
  put("package.json", manifest);

  put(
    "config/tools.ts",
    `import { extraTools } from "./extra";
export const tools = { web_search: {}, "gmail-search": {}, low_min: {}, weather: {}, "eve__*": {}, ...extraTools };`
  );
  put(
    "config/extra.ts",
    `export const extraTools = { "monitors-create": {} };`
  );
  put(
    "agent/channels/telegram.ts",
    `export default defineChannel({ path: "/webhooks/telegram" });`
  );
  put(
    "agent/channels/messaging-ops.ts",
    `import { checkMonitors } from "@agent/lib/monitors";
export default defineChannel({ routes: [
  POST("/internal/proactive/:job", async (request, { params }) => {
    switch (params.job) {
      case "monitors":
        return Response.json(await checkMonitors());
      case "help":
        return Response.json(await offerHelp());
      case "checkpoint":
        return Response.json(await ledgerJobs.checkpoint());
    }
  }),
] });`
  );
  put(
    "agent/channels/account.ts",
    `export default defineChannel({ routes: [
  ${Array.from({ length: 30 }, (_, at) => `POST("/account/r${String(at)}", async () => new Response(null)),`).join("\n  ")}
] });`
  );
  put(
    "agent/tools/web.ts",
    `const search = registeredTool("tool/web-search", {});
export default defineDynamic(() => ({ web_search: search }));`
  );
  put(
    "agent/schedules/monitors.ts",
    `import { defineSchedule } from "eve/schedules";
import { checkMonitors } from "@agent/lib/monitors";
export default defineSchedule({ run({ waitUntil }) { waitUntil(checkMonitors()); } });`
  );
  put(
    "scripts/ctl/commands.ts",
    `export function runCtl(command: string) { switch (command) { case "doctor": return 1; case "set": return 2; } }`
  );
  put(
    "app/ops/(console)/traces/[id]/page.tsx",
    "export default function Page() {}"
  );
  put("tests/helpers/fake-openai.ts", "export function toolStreamEvents() {}");
  put("scripts/lib/live-budget.ts", "export function startLiveBudget() {}");
  put("scripts/lib/routes.ts", `export const table = [${routeTable}];`);
  put("scripts/lib/scenarios/b1/run.ts", `const ask = "monitors-create";`);
  put("scripts/lib/scenarios/b2/run.ts", `const ask = "gmail-search";`);
  put("core/turn/questions.ts", "export const nextStepQuestionId = 'x';");
  put(
    "scripts/e2e-demo.ts",
    `import { toolStreamEvents } from "../tests/helpers/fake-openai.ts";
import { nextStepQuestionId } from "../core/turn/questions.ts";
import { table } from "./lib/routes.ts";
const base = "http://127.0.0.1:1";
const steps = [{ call: /^web_search$/u }, { call: /low|min/iu }, { say: "weather" }];
await fetch(\`\${base}/webhooks/telegram\`);
await fetch(\`\${base}/internal/proactive/monitors\`);
await fetch(\`\${base}/ops/traces/\${"t1"}\`);
spawn("pnpm", ["ctl", "doctor"]);
console.log("run pnpm ctl set when it fails");
const file = "compose.yaml";
for (const builder of ["b1"]) spawn("pnpm", [\`scripts/lib/scenarios/\${builder}/run.ts\`]);
void [toolStreamEvents, nextStepQuestionId, table, steps, file];`
  );
  put(
    "scripts/e2e-free.ts",
    `import { startLiveBudget } from "./lib/live-budget.ts";
startLiveBudget(); spawn("tsx", ["scripts/lib/missing/run.ts"]);`
  );
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the product's surfaces", () => {
  it("reads the tools table through its spreads, its x__* rows as prefixes", () => {
    const universe = readUniverse(root);
    expect([...universe.tools].toSorted()).toEqual(
      [
        "gmail-search",
        "low_min",
        "monitors-create",
        "weather",
        "web_search",
      ].toSorted()
    );
    expect(universe.toolPrefixes).toEqual(["eve__"]);
    expect([...universe.ctl].toSorted()).toEqual(["doctor", "set"]);
  });

  it("ties a route's job to the schedule that runs the same work", () => {
    const route = readUniverse(root).routes.find(
      (r) => r.pattern === "/internal/proactive/:job"
    );
    expect(route?.ids).toEqual(["channel:messaging-ops"]);
    expect(route?.cases?.reach.get("monitors")).toEqual({
      schedules: ["monitors"],
      jobs: [],
    });
    expect(route?.cases?.reach.get("help")).toEqual({
      schedules: [],
      jobs: [],
    });
    expect(route?.cases?.reach.get("checkpoint")?.jobs).toEqual(["ledgerJobs"]);
  });

  it("places a tool where the selector places a change to it", () => {
    expect([...(readUniverse(root).toolHomes.get("web_search") ?? [])]).toEqual(
      ["tool:web"]
    );
  });

  it("names a web app route or page as the selector does, and matches a request to it", () => {
    expect(appRoute("app/ops/(console)/traces/[id]/page.tsx")).toBe(
      "/ops/traces/[id]"
    );
    expect(matchPattern("/ops/traces/[id]")).toBe("/ops/traces/:id");
    expect(matchPattern("/ops/prompts/[...id]")).toBe("/ops/prompts/:id*");
  });
});

describe("a lane's static read", () => {
  it("reads the surfaces its script and harness name", () => {
    const demo = readLanes(root, readUniverse(root)).find(
      (lane) => lane.lane === "demo"
    );
    expect(demo?.surfaces).toEqual([
      "channel:messaging-ops",
      "channel:telegram",
      "ctl:doctor",
      "ctl:set",
      "deploy",
      "route:/ops/traces/[id]",
      "schedule:monitors",
      "tool:monitors-create",
      "tool:web",
      "tool:web_search",
    ]);
  });

  it("never reads a word pattern, a bare word or a route table as exercised", () => {
    const demo = readLanes(root, readUniverse(root)).find(
      (lane) => lane.lane === "demo"
    );
    expect(demo?.surfaces).not.toContain("tool:low_min");
    expect(demo?.surfaces).not.toContain("tool:weather");
    expect(demo?.surfaces).not.toContain("channel:account");
    // A child process's script is followed only for the values the lane names (b1, not b2).
    expect(demo?.surfaces).not.toContain("tool:gmail-search");
    expect(demo?.files).toContain("scripts/lib/scenarios/b1/run.ts");
  });

  it("records a product declaration the harness imports by name", () => {
    const demo = readLanes(root, readUniverse(root)).find(
      (lane) => lane.lane === "demo"
    );
    expect(demo?.productImports).toEqual([
      { file: "core/turn/questions.ts", names: ["nextStepQuestionId"] },
    ]);
  });

  it("never leaves a lane with an empty entry", () => {
    put(
      "package.json",
      JSON.stringify({
        scripts: { "test:e2e-quiet": "tsx scripts/e2e-quiet.ts" },
      })
    );
    put("scripts/e2e-quiet.ts", "export {};");
    const quiet = readLanes(root, readUniverse(root));
    put("package.json", manifest);
    expect(quiet.map((lane) => [lane.lane, lane.surfaces])).toEqual([
      ["quiet", ["unknown:no-surface-read"]],
    ]);
  });

  it("marks a lane whose real model picks its tools, and a child it cannot resolve, as unknown", () => {
    const free = readLanes(root, readUniverse(root)).find(
      (lane) => lane.lane === "free"
    );
    expect(free?.surfaces).toEqual([
      "unknown:live-model",
      "unknown:spawns scripts/lib/missing/run.ts",
    ]);
  });
});
