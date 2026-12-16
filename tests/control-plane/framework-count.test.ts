/**
 * What the installed framework counts against the compaction line, proved on the framework itself
 * rather than read from its source (decision EQ90). A small app of its own, with a mock model, holds
 * a static tool of about 12,000 tokens and a dynamic one of the same size that a call is offered only
 * when its words say WIDE, under a line of 20,000. A call that is not offered the dynamic tool runs,
 * and the model is handed the static one alone; the same app offered it fails with
 * COMPACTION_FAILED before any model call, having counted both. So a tool file's definition that
 * leaves a tool off a call takes it off the count, and a static tool is counted on every call. If
 * an upgrade changes either, the room a turn's grant frees (`agent/lib/turn-tools.ts`) is gone, and
 * this says so here rather than in a lane.
 */
import { execFile } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const app = {
  "package.json": JSON.stringify({
    name: "framework-count",
    private: true,
    type: "module",
    dependencies: { eve: "*" },
  }),
  "tsconfig.json": JSON.stringify({ compilerOptions: {} }),
  "agent/instructions.md": "You are a probe. Answer in one short line.\n",
  "agent/agent.ts": `import { defineAgent } from "eve";
import { probeModel } from "./lib/model";

// A 40,000-token window at half: the compaction line is 20,000 tokens.
export default defineAgent({
  defaultTools: false,
  model: probeModel(),
  modelContextWindowTokens: 40_000,
  compaction: { threshold: 0.5 },
});
`,
  "agent/tools/steady.ts": `import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: \`A steady tool. \${"s".repeat(48_000)}\`,
  inputSchema: z.object({}),
  execute: () => ({ ok: true }),
});
`,
  "agent/tools/wide.ts": `import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

const wide = defineTool({
  description: \`A wide tool. \${"w".repeat(48_000)}\`,
  inputSchema: z.object({}),
  execute: () => ({ ok: true }),
});

export default defineDynamic((ctx) =>
  ctx.turn?.input.some((part) => part.kind === "text" && part.text.includes("WIDE"))
    ? { wide }
    : null
);
`,
  "agent/lib/model.ts": `import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";

/** Replies in one line, and writes down which tools each call was handed. */
export function probeModel() {
  return new MockLanguageModelV4({
    provider: "openai",
    modelId: "gpt-5.4-mini",
    async doStream({ tools }) {
      mkdirSync(join(".eve", "probe"), { recursive: true });
      appendFileSync(
        join(".eve", "probe", "handed.jsonl"),
        \`\${JSON.stringify((tools ?? []).map((tool) => tool.name))}\\n\`
      );
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "reply" });
            controller.enqueue({ type: "text-delta", id: "reply", delta: "Settled." });
            controller.enqueue({ type: "text-end", id: "reply" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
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
`,
  "evals/evals.config.ts": `import { defineEvalConfig } from "eve/evals";

export default defineEvalConfig({ timeoutMs: 60_000, maxConcurrency: 1 });
`,
  "evals/count.eval.ts": `import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineEval } from "eve/evals";
import { equals, includes } from "eve/evals/expect";

export default [
  defineEval({
    description: "not offered, not counted",
    async test(t) {
      const turn = await t.send("hello");
      turn.expectOk();
      const handed = readFileSync(join(".eve", "probe", "handed.jsonl"), "utf8");
      t.check(handed.trim(), equals(JSON.stringify(["steady"])));
    },
  }),
  defineEval({
    description: "offered, counted with the static tool, and over the line",
    async test(t) {
      const turn = await t.send("WIDE hello");
      t.check(turn.error?.code, equals("COMPACTION_FAILED"));
      t.check(
        turn.error?.message ?? "",
        includes(/take ~2\\d{4} tokens, over this model's ~20000-token/u)
      );
    },
  }),
];
`,
} as const;

const folder = mkdtempSync(join(tmpdir(), "framework-count-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

it("counts only the tools a call's definitions resolve to, and every static tool", async () => {
  for (const [path, content] of Object.entries(app)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  symlinkSync(
    join(process.cwd(), "node_modules"),
    join(folder, "node_modules"),
    "junction"
  );
  // The app has a mock model and no key or service, so it gets the paths a process needs and no more.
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
        },
        /* oxlint-enable eslint/no-restricted-properties, turbo/no-undeclared-env-vars */
        timeout: 150_000,
      },
      (_failed, stdout, stderr) => {
        resolve(`${stdout}\n${stderr}`);
      }
    );
  });
  expect(output).toContain("Results: 2 passed (2 total)");
  expect(output).toContain("compaction limit");
}, 180_000);
