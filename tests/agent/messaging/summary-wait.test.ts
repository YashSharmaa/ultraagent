/**
 * That a message waits behind a summary, proved on the installed framework itself (CX-QUIET-COMPACT,
 * decision CS4), as `tests/control-plane/framework-count.test.ts` proves what it counts. A small
 * app of its own, with a mock model whose summary call takes 6 seconds, compacts a conversation
 * between turns, as the channel asks it to, and a message sent 2 seconds in waits for the summary
 * before its turn can start: about 4 seconds, against well under one with no summary running. That
 * wait is what the quiet spell takes off a message in the middle of a burst. If an upgrade stops
 * queueing behind a compaction, the premise is gone, and this says so here.
 */
import { execFile } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

/** The framework's own first words on its summary call, as the agent pins them (CS2). */
const summaryCallHead = "You are performing a CONTEXT CHECKPOINT COMPACTION.";

const app = {
  "package.json": JSON.stringify({
    name: "summary-wait",
    private: true,
    type: "module",
    dependencies: { eve: "*" },
  }),
  "tsconfig.json": JSON.stringify({ compilerOptions: {} }),
  "agent/instructions.md": "You are a probe. Answer in one short line.\n",
  "agent/agent.ts": `import { defineAgent } from "eve";
import { probeModel } from "./lib/model";

export default defineAgent({
  defaultTools: false,
  model: probeModel(),
});
`,
  "agent/lib/model.ts": `import { MockLanguageModelV4 } from "ai/test";

const summaryHead = ${JSON.stringify(summaryCallHead)};

function stream(text: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "reply" });
      controller.enqueue({ type: "text-delta", id: "reply", delta: text });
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
  });
}

/** Answers at once, and takes 6 seconds over a summary, as a long one does. */
export function probeModel() {
  return new MockLanguageModelV4({
    provider: "openai",
    modelId: "gpt-5.4-mini",
    async doStream({ prompt }) {
      const first = prompt.find((message) => message.role === "system");
      const summary =
        typeof first?.content === "string" && first.content.startsWith(summaryHead);
      if (summary) {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        return { stream: stream("They said hello, and were answered.") };
      }
      return { stream: stream("Settled.") };
    },
  });
}
`,
  "evals/evals.config.ts": `import { defineEvalConfig } from "eve/evals";

export default defineEvalConfig({ timeoutMs: 90_000, maxConcurrency: 1 });
`,
  "evals/wait.eval.ts": `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineEval } from "eve/evals";

function note(name: string, ms: number) {
  mkdirSync(join(".eve", "probe"), { recursive: true });
  writeFileSync(join(".eve", "probe", name), String(ms));
}

export default [
  defineEval({
    description: "a message with no summary running is answered at once",
    async test(t) {
      const first = await t.send("hello");
      first.expectOk();
      const sentAt = Date.now();
      const second = await first.session.send("are you there?");
      second.expectOk();
      note("plain.ms", Date.now() - sentAt);
    },
  }),
  defineEval({
    description: "a message sent while a summary is written waits for it",
    async test(t) {
      const first = await t.send("hello");
      first.expectOk();
      const compacting = first.session.compact();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const sentAt = Date.now();
      const second = await first.session.send("are you there?");
      second.expectOk();
      note("behind.ms", Date.now() - sentAt);
      await compacting;
    },
  }),
];
`,
} as const;

const folder = mkdtempSync(join(tmpdir(), "summary-wait-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

it("queues a message behind a summary written between turns, for the summary's time", async () => {
  for (const [path, content] of Object.entries(app)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  symlinkSync(
    join(process.cwd(), "node_modules"),
    join(folder, "node_modules"),
    "junction"
  );
  // A mock model and no key or service, so it gets the paths a process needs and no more.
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
        timeout: 170_000,
      },
      (_failed, stdout, stderr) => {
        resolve(`${stdout}\n${stderr}`);
      }
    );
  });
  expect(output).toContain("Results: 2 passed (2 total)");
  const read = (name: string) =>
    Number(readFileSync(join(folder, ".eve", "probe", name), "utf8"));
  const plain = read("plain.ms");
  const behind = read("behind.ms");
  // Sent 2 seconds into a 6-second summary: it waits out the other 4, and a plain one does not.
  expect(plain).toBeLessThan(1500);
  expect(behind).toBeGreaterThan(3500);
  expect(behind - plain).toBeGreaterThan(3000);
}, 200_000);
