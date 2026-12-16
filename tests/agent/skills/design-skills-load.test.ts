/**
 * The root agent's design skills, loaded by the installed framework itself with a fake model
 * (field round 1, decisions DSK1 and DSK2). Two small apps of their own hold the skill files
 * exactly as `agent/skills/` had them, written out from their seeds (registry batch 3): one with every design skill, one with the core `design`
 * skill alone. The fake model writes down the system prompt and the tools it is handed, and on a
 * message `LOAD <name>` calls `eve__skill` for that skill and writes down what came back.
 *
 * So this proves, on the framework and not on its source:
 * - `eve__skill` loads each of the 8 skills, and each load returns that file's own text;
 * - the 7 deferred skills add nothing to the system prompt (the diff between the two apps'
 *   prompts is empty), so they cost no tokens on a turn, and `eve__search` still finds them.
 *
 * It runs offline (OPS3-2): every process the eval starts loads a preload that refuses any
 * connection or lookup beyond this machine and writes down what it refused. The compiler's model
 * catalog is stubbed with a fresh, empty cache file, and the probe agent names its own context
 * window, so nothing asks AI Gateway for model metadata.
 */
import { execFile } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { rootSkillFile } from "@tests/helpers/prompts";

const deferred = [
  "design-slides",
  "design-docs",
  "design-sheets",
  "design-pages",
  "design-charts",
  "design-images",
  "design-refine",
] as const;
const all = ["design", ...deferred] as const;

/** The first heading of a skill body: what a load must hand back. */
function headingOf(name: (typeof all)[number]) {
  const text = rootSkillFile(name);
  const heading = text.split("\n").find((line) => line.startsWith("# "));
  if (!heading) throw new Error(`${name} has no heading`);
  return heading;
}

/** The description line in a skill's frontmatter. */
function descriptionOf(name: (typeof all)[number]) {
  const text = rootSkillFile(name);
  const found = /^description: "([^"]+)"/mu.exec(text)?.[1];
  if (!found) throw new Error(`${name} has no description`);
  return found;
}

const model = `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";

/** Loads the skill a message names, and writes down what it was handed and what came back. */
export function probeModel() {
  return new MockLanguageModelV4({
    provider: "openai",
    modelId: "gpt-5.4-mini",
    async doStream({ prompt, tools }) {
      const probe = join(".eve", "probe");
      mkdirSync(probe, { recursive: true });
      const system = prompt
        .filter((message) => message.role === "system")
        .map((message) => message.content)
        .join("\\n");
      writeFileSync(join(probe, "system.txt"), system);
      appendFileSync(
        join(probe, "tools.jsonl"),
        \`\${JSON.stringify((tools ?? []).map((tool) => tool.name))}\\n\`
      );
      const userIndex = prompt.findLastIndex((message) => message.role === "user");
      const user = prompt[userIndex];
      const text =
        user?.role === "user"
          ? user.content.map((part) => (part.type === "text" ? part.text : "")).join("")
          : "";
      const results = prompt.slice(userIndex + 1).filter((message) => message.role === "tool");
      const name = /^LOAD ([\\w-]+)/u.exec(text)?.[1];
      const query = /^SEARCH (.+)/u.exec(text)?.[1];
      if (name && results.length > 0)
        writeFileSync(join(probe, \`loaded-\${name}.txt\`), JSON.stringify(results));
      if (query && results.length > 0)
        writeFileSync(join(probe, "searched.txt"), JSON.stringify(results));
      const call = (name ?? query) !== undefined && results.length === 0;
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            if (call)
              controller.enqueue({
                type: "tool-call",
                toolCallId: name ? \`load-\${name}\` : "search",
                toolName: name ? "eve__skill" : "eve__search",
                input: JSON.stringify(name ? { name } : { query }),
              });
            else {
              controller.enqueue({ type: "text-start", id: "reply" });
              controller.enqueue({ type: "text-delta", id: "reply", delta: "Loaded." });
              controller.enqueue({ type: "text-end", id: "reply" });
            }
            controller.enqueue({
              type: "finish",
              finishReason: { unified: call ? "tool-calls" : "stop", raw: undefined },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      };
    },
  });
}
`;

/**
 * A preload that takes the network away: a connection or lookup to anywhere but this machine
 * fails as an unreachable network does, and the host is written down in `log`.
 */
function blockerFor(log: string) {
  return `import { appendFileSync } from "node:fs";
import dns from "node:dns";
import net from "node:net";

const log = ${JSON.stringify(log)};
const local = (host) =>
  host === undefined || host === null || host === "" || host === "localhost" ||
  host === "::1" || host === "0.0.0.0" || /^127\\./u.test(String(host));
function refused(host) {
  appendFileSync(log, \`\${String(host)}\\n\`);
  return Object.assign(new Error(\`network blocked: \${String(host)}\`), { code: "ENETUNREACH" });
}
function hostOf(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === "object") return first.path === undefined ? first.host : undefined;
  if (typeof first === "number" || /^\\d+$/u.test(String(first)))
    return typeof args[1] === "string" ? args[1] : "localhost";
  return undefined;
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const host = hostOf(args);
  if (local(host)) return connect.apply(this, args);
  const error = refused(host);
  process.nextTick(() => this.destroy(error));
  return this;
};
const lookup = dns.lookup;
dns.lookup = function (host, ...rest) {
  if (local(host)) return lookup.call(this, host, ...rest);
  const callback = rest.at(-1);
  const error = refused(host);
  process.nextTick(() => callback(error));
};
const lookupAsync = dns.promises.lookup;
dns.promises.lookup = async (host, ...rest) => {
  if (local(host)) return lookupAsync(host, ...rest);
  throw refused(host);
};
const fetched = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!local(url.hostname.replace(/^\\[|\\]$/gu, ""))) throw new TypeError("fetch failed", { cause: refused(url.hostname) });
  return fetched(input, init);
};
`;
}

function evalsFor(names: readonly string[]) {
  return `import { defineEval } from "eve/evals";

const loads = ${JSON.stringify(names)}.map((name) =>
  defineEval({
    description: \`loads \${name}\`,
    async test(t) {
      const turn = await t.send(\`LOAD \${name}\`);
      turn.expectOk();
      t.calledSkill(name, { count: 1 });
      t.noFailedCalls();
    },
  })
);

// A deferred skill is out of the prompt, so the model finds it by searching.
const search = defineEval({
  description: "finds a deferred skill by searching",
  async test(t) {
    const turn = await t.send("SEARCH slides deck presentation");
    turn.expectOk();
    t.calledTool("eve__search", { count: 1 });
    t.noFailedCalls();
  },
});

export default ${names.length > 1 ? "[...loads, search]" : "loads"};
`;
}

function appWith(names: readonly (typeof all)[number][]) {
  const app = {
    "package.json": JSON.stringify({
      name: "design-skills-probe",
      private: true,
      type: "module",
      dependencies: { eve: "*" },
    }),
    "tsconfig.json": JSON.stringify({ compilerOptions: {} }),
    "agent/instructions.md": "You are a probe. Answer in one short line.\n",
    "agent/agent.ts": `import { defineAgent } from "eve";
import { probeModel } from "./lib/model";

// As the root agent: no default tools, so eve's skill tools are the only ones. The window is
// named, so the compiler never asks AI Gateway's catalog for it (the run is offline).
export default defineAgent({
  defaultTools: false,
  model: probeModel(),
  modelContextWindowTokens: 1_000_000,
});
`,
    "agent/lib/model.ts": model,
    "evals/evals.config.ts": `import { defineEvalConfig } from "eve/evals";

export default defineEvalConfig({ timeoutMs: 60_000, maxConcurrency: 1 });
`,
    "evals/load.eval.ts": evalsFor(names),
  };
  return [
    ...Object.entries(app),
    ...names.map(
      (name) => [`agent/skills/${name}.md`, rootSkillFile(name)] as const
    ),
  ];
}

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

/** Writes an app, runs its evals on the installed framework, and returns where it ran. */
async function run(names: readonly (typeof all)[number][]) {
  const folder = mkdtempSync(join(tmpdir(), "design-skills-"));
  folders.push(folder);
  for (const [path, content] of appWith(names)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  symlinkSync(
    join(process.cwd(), "node_modules"),
    join(folder, "node_modules"),
    "junction"
  );
  // The compiler reads its model catalog from this cache while it is under 5 minutes old, and
  // fetches it from AI Gateway otherwise: a fresh, empty one keeps the compile offline.
  mkdirSync(join(folder, ".eve/cache"), { recursive: true });
  writeFileSync(
    join(folder, ".eve/cache/model-catalog.json"),
    JSON.stringify({
      fetchedAt: new Date().toISOString(),
      kind: "eve-model-catalog-cache",
      models: [],
      providerAliases: {},
      version: 2,
    })
  );
  const refusedLog = join(folder, "network-refused.txt");
  writeFileSync(refusedLog, "");
  const blocker = join(folder, "block-network.mjs");
  writeFileSync(blocker, blockerFor(refusedLog));
  // The app has a fake model and no key or service, so it gets the paths a process needs and no more.
  const output = await new Promise<string>((resolve) => {
    execFile(
      join(process.cwd(), "node_modules/.bin/eve"),
      ["eval", "--strict", "--skip-report"],
      {
        cwd: folder,
        /* oxlint-disable eslint/no-restricted-properties, turbo/no-undeclared-env-vars -- a standalone process's own bootstrap. */
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          NODE_ENV: "development",
          // Every process the eval starts loads the blocker first: no network beyond this machine.
          NODE_OPTIONS: `--import ${pathToFileURL(blocker).href}`,
        },
        /* oxlint-enable eslint/no-restricted-properties, turbo/no-undeclared-env-vars */
        timeout: 240_000,
      },
      (_failed, stdout, stderr) => {
        resolve(`${stdout}\n${stderr}`);
      }
    );
  });
  return { folder, output, refused: readFileSync(refusedLog, "utf8") };
}

describe("the root agent's design skills, on the framework", () => {
  const both = Promise.all([run(all), run(["design"])]);

  it("runs with the network taken away, and asks for nothing beyond this machine", async () => {
    const [full, core] = await both;
    for (const { output, refused } of [full, core]) {
      expect(output).not.toContain("AI Gateway model metadata");
      expect(refused).toBe("");
    }
  }, 300_000);

  it("loads each of the 8 skills through eve__skill, each handing back its own text", async () => {
    const [full] = await both;
    // The 8 loads and the one search.
    const evals = String(all.length + 1);
    expect(full.output).toContain(`Results: ${evals} passed (${evals} total)`);
    const probe = join(full.folder, ".eve/probe");
    for (const name of all) {
      const loaded = readFileSync(join(probe, `loaded-${name}.txt`), "utf8");
      expect(loaded).toContain(JSON.stringify(headingOf(name)).slice(1, -1));
    }
    // Every call was handed the skill loader.
    const handed = readFileSync(join(probe, "tools.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => z.array(z.string()).parse(JSON.parse(line)));
    expect(handed.every((tools) => tools.includes("eve__skill"))).toBe(true);
    expect(handed.every((tools) => tools.includes("eve__search"))).toBe(true);
    // A search for a deck finds the deferred slides skill.
    expect(readFileSync(join(probe, "searched.txt"), "utf8")).toContain(
      "design-slides"
    );
    expect(
      readdirSync(probe).filter((file) => file.startsWith("loaded-"))
    ).toHaveLength(all.length);
  }, 300_000);

  it("lets the deferred skills add nothing to the system prompt", async () => {
    const [full, core] = await both;
    expect(core.output).toContain("Results: 1 passed (1 total)");
    const withAll = readFileSync(
      join(full.folder, ".eve/probe/system.txt"),
      "utf8"
    );
    const coreOnly = readFileSync(
      join(core.folder, ".eve/probe/system.txt"),
      "utf8"
    );
    // The core skill is listed with its description in both.
    for (const prompt of [withAll, coreOnly])
      expect(prompt).toContain(`- design: ${descriptionOf("design")}`);
    const before = new Set(coreOnly.split("\n"));
    const added = withAll.split("\n").filter((line) => !before.has(line));
    const removed = coreOnly
      .split("\n")
      .filter((line) => !withAll.includes(line));
    expect(removed).toEqual([]);
    // The snapshot diff: at the framework version we pin, the deferred skills add no line at all,
    // not even a name (the core skill names them, and `eve__search` finds them). If an upgrade
    // starts listing them, this shows the exact lines to review, and nothing more than a name
    // may ever appear.
    expect(added).toEqual([]);
    for (const name of deferred) {
      expect(withAll).not.toContain(descriptionOf(name));
      expect(withAll).not.toContain(headingOf(name));
    }
  }, 300_000);
});
