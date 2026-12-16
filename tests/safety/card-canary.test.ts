/**
 * The card canary (F27, decision KE1): a made-up test card number and its code are planted at each
 * surface the PCI obligation `no-card-data-in-model-logs-traces` names, inbound ingestion, model
 * input, tool-result storage, logs and trace export, and none of them may come out the other side.
 * The number is the networks' public test number and the code is made up; no real card is used.
 */
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import type { CallRequested, ContentCompleted } from "eve/events";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import * as Database from "@db";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RouteCall } from "@core/ports/llm-route/model";
import { guardInboundText } from "@core/safety/card-guard";
import { prepareInboundMedia } from "@core/media/inbound";
import type { InboundFile, PreparedMedia } from "@core/media/inbound";
import { cardStatement } from "@core/media/tests/card-statement";
import type { MediaPort } from "@core/ports/media";
import { registeredTool } from "@agent/subagents/browser-agent/lib/tool-results";
import { traceTimelineRows } from "@agent/subagents/browser-agent/lib/trace/timeline";
import { hookContextFor } from "@tests/helpers/hook-context";
import { toolContextFor } from "@tests/helpers/tool-context";

const planted = "4111 1111 1111 1111 exp 12/29 card code 9183";
const canary = `pay with my visa ${planted} please`;

const metrics = vi.hoisted((): string[] => []);
vi.mock("@compose/production", () => ({
  productionComposition: {
    telemetry: {
      metric: (...args: readonly string[]) => metrics.push(args.join(" ")),
    },
  },
}));
const vault = vi.hoisted(() => ({
  items: new Array<{
    readonly account: string;
    readonly hasSecret: boolean;
    readonly id: string;
    readonly kind: string;
    readonly label: string;
  }>(),
}));
vi.mock("@db/services/vault", () => ({
  readVaultItems: () => Promise.resolve(vault.items),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));

/** Whether any bytes are anywhere in what intake hands on: the files, the originals, anything. */
function bytesAnywhere(prepared: PreparedMedia) {
  const shown = inspect(prepared, {
    depth: null,
    maxArrayLength: null,
    maxStringLength: null,
  });
  return /Uint8Array|<Buffer|ArrayBuffer/u.test(shown);
}

/** Anything a sink was handed, as `JSON.stringify` takes it. */
type Sink = Parameters<typeof JSON.stringify>[0];

/** A sink as text. */
function written(sink: Sink) {
  return z.string().safeParse(sink).data ?? JSON.stringify(sink);
}

const rowsSchema = z.union([
  z.array(z.record(z.string(), z.unknown())),
  z.record(z.string(), z.unknown()).transform((row) => [row]),
]);

/** The words in what an insert or an update was handed: every text field of every row. */
function wordsWritten(argument: Sink) {
  return (rowsSchema.safeParse(argument).data ?? []).flatMap((row) =>
    Object.values(row).flatMap(
      (field) => z.string().safeParse(field).data ?? []
    )
  );
}

/** Whether a sink still holds the planted number or its code, however it was spaced. */
function leaks(sink: Sink) {
  const text = written(sink).replaceAll(/[\s-]/gu, "");
  // Twelve of its digits is already more of it than a receipt may show, as a cut can leave.
  return text.includes("411111111111") || text.includes("9183");
}

const context = toolContextFor();

describe("the card canary", () => {
  it("is caught where the sinks start, so a pass below means something", () => {
    expect(leaks(canary)).toBe(true);
  });

  describe("at inbound ingestion", () => {
    it("keeps none of the message and says none of it back", () => {
      const verdict = guardInboundText(canary, controlPlane);
      if (verdict.outcome !== "refuse") throw new Error("It should refuse.");
      expect(leaks(verdict.storedBody)).toBe(false);
      expect(leaks(verdict.reply)).toBe(false);
    });
  });

  describe("at model input", () => {
    it("sends a vendor no card from the person, a model's tool call or a tool's result", async () => {
      const seen: RouteCall[] = [];
      const spec = llmRouteSpecSchema.parse({ model: "fake" });
      const inner = {
        specificationVersion: "v3",
        provider: "fake",
        modelId: "fake",
        supportedUrls: {},
        doGenerate: (call: RouteCall) => {
          seen.push(call);
          return Promise.resolve({
            content: [{ type: "text", text: "ok" }],
            finishReason: { unified: "stop" },
            usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          });
        },
      };
      const model = createRouteModel({
        vendor: {
          // SAFETY: a fake vendor at the route's edge, keeping what it was sent.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One fake vendor's model.
          open: () => inner as never,
          prepare: ({ call }) => ({ call, degraded: [] }),
          bindingOptions: () => ({}),
        },
        market: "us",
        spec,
        // The registry's words for the route's own notes (registry batch 6, PRG190).
        words: seedPrompts,
        toolsSpec: () => spec,
        now: Date.now,
      });
      await model.doGenerate({
        prompt: [
          { role: "user", content: [{ type: "text", text: canary }] },
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "browser_act",
                input: { text: planted },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "c1",
                toolName: "browser_act",
                output: { type: "json", value: { page: canary } },
              },
            ],
          },
        ],
      });
      expect(seen).toHaveLength(1);
      expect(leaks(seen[0]?.prompt)).toBe(false);
    });
  });

  describe("at tool-result storage", () => {
    beforeEach(() => {
      vault.items = [];
    });

    it("stores a real worker tool's result with no card in it", async () => {
      vault.items = [
        {
          account: "me@example.com",
          hasSecret: true,
          id: "vault-1",
          kind: "login",
          label: `My ${planted}`,
        },
      ];
      const { default: listVault } =
        await import("@agent/subagents/browser-agent/tools/list_vault");
      const stored = await listVault.execute({}, context);
      expect(JSON.stringify(stored)).toContain("vault-1");
      expect(leaks(stored)).toBe(false);
    });

    it("cleans a result however a tool returns it, and leaves a picture's bytes alone", async () => {
      const picture = "iVBORw0KGgo4111111111111111AAAA";
      const returns = registeredTool("tool/browser-snapshot", {
        inputSchema: z.object({}),
        execute: () =>
          Promise.resolve({ page: canary, at: 3, screenshotBase64: picture }),
      });
      const result = z
        .object({
          page: z.string(),
          at: z.number(),
          screenshotBase64: z.string(),
        })
        .parse(await returns.execute({}, context));
      expect(leaks({ ...result, screenshotBase64: "" })).toBe(false);
      expect(result.at).toBe(3);
      expect(result.screenshotBase64).toBe(picture);

      const answers = registeredTool("tool/browser-snapshot", {
        inputSchema: z.object({}),
        execute: () => [canary],
      });
      expect(leaks(answers.execute({}, context))).toBe(false);

      const streams = registeredTool("tool/browser-snapshot", {
        inputSchema: z.object({}),
        async *execute() {
          yield await Promise.resolve({ part: canary });
        },
      });
      const parts: string[] = [];
      const streamed = streams.execute({}, context);
      if (!(Symbol.asyncIterator in streamed)) throw new Error("A stream.");
      for await (const part of streamed) parts.push(written(part));
      expect(parts).toHaveLength(1);
      expect(leaks(parts)).toBe(false);
    });

    it("hands back a result with nothing to take out as the very same value", async () => {
      const clean = { page: "Table for 2 at 8pm, order 4471-22" };
      const tool = registeredTool("tool/browser-snapshot", {
        inputSchema: z.object({}),
        execute: () => Promise.resolve(clean),
      });
      expect(await tool.execute({}, context)).toBe(clean);
    });
  });

  describe("in logs", () => {
    const lines: string[] = [];
    beforeEach(() => {
      lines.length = 0;
      metrics.length = 0;
      for (const level of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, level).mockImplementation(
          (...args: readonly string[]) => {
            lines.push(args.join(" "));
          }
        );
      }
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("writes no card from a failure's message, name or code", async () => {
      const { logFailure } = await import("@agent/lib/messaging/trace");
      const failure = Object.assign(new TypeError(canary), {
        code: planted.slice(0, 19).replaceAll(" ", ""),
      });
      logFailure("checkout", failure);
      logFailure("checkout", canary);
      expect(lines.length).toBeGreaterThan(0);
      expect(leaks(lines)).toBe(false);
      expect(leaks(metrics)).toBe(false);
    });
  });

  describe("at trace export", () => {
    it("draws no card into a browser trace's rows", () => {
      const at = hookContextFor();
      const long = `${"x".repeat(190)} ${planted}`;
      const requested: CallRequested = {
        data: {
          callId: "c1",
          capability: { kind: "tool", name: "browser_act" },
          input: { text: long },
          owner: { runId: "run-1" },
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "call.requested",
      };
      const said = {
        data: {
          kind: "text",
          partId: "part-1",
          phase: "reply",
          runId: "run-1",
          value: canary,
        },
        scope: { runId: "run-1", turnId: "turn-1" },
        type: "content.completed",
      } satisfies ContentCompleted;
      const rows = [
        ...traceTimelineRows(requested, at),
        ...traceTimelineRows(said, at),
      ];
      expect(rows).toHaveLength(2);
      expect(written(rows)).toContain("pay with my visa");
      expect(leaks(rows)).toBe(false);
    });

    it("stores no card in a trace's task, result or rows, whoever hands one in", async () => {
      const stored: string[] = [];
      const chain = new Proxy(() => undefined, {
        get: (_target, name) =>
          name === "then"
            ? (resolve: (rows: readonly { sessionId: string }[]) => void) => {
                resolve([{ sessionId: "worker-1" }]);
              }
            : (...args: readonly Sink[]) => {
                if (name === "values" || name === "set") {
                  stored.push(...args.flatMap(wordsWritten));
                }
                return chain;
              },
      });
      // SAFETY: a stand-in for the query builder that records what each insert and update writes,
      // and answers the one select with the trace it looks for.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The builder's surface, faked.
      vi.spyOn(Database, "db", "get").mockReturnValue(chain as never);
      const traces = await import("@db/services/browser-traces");
      const scope = { userId: "user-1", workspaceId: "workspace-1" };
      await traces.beginBrowserTrace(scope, {
        sessionId: "worker-1",
        task: canary,
        startedAt: new Date(0).toISOString(),
      });
      await traces.recordBrowserTraceEvents(scope, "worker-1", [
        {
          at: new Date(0).toISOString(),
          detail: canary,
          id: "1:0",
          label: planted,
          type: "call.settled",
        },
      ]);
      await traces.completeBrowserTrace(scope, "worker-1", {
        completedAt: new Date(1).toISOString(),
        resultMessage: canary,
        status: "success",
      });
      expect(stored.join(" ")).toContain("worker-1");
      expect(stored).toContain("worker-1");
      expect(stored.length).toBeGreaterThanOrEqual(6);
      expect(leaks(stored)).toBe(false);
      vi.restoreAllMocks();
    });
  });

  describe("at a file's or a photo's way in (FCG1, FCG3)", () => {
    const plantedNumber = planted.slice(0, planted.indexOf(" exp"));
    const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
    const photo = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const shrunk = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x91, 0x83]);
    const ctl = { market: "us" as const, signal: new AbortController().signal };
    const media = (words: string): MediaPort => ({
      normalizeImage: () =>
        Promise.resolve({
          bytes: shrunk,
          mediaType: "image/jpeg",
          width: 10,
          height: 10,
          droppedFrames: 0,
        }),
      transcodeAudio: () => Promise.reject(new Error("not in this test")),
      extractText: () => Promise.reject(new Error("not in this test")),
      checkPdf: () =>
        Promise.resolve({ pages: 1, text: words, truncated: false }),
      rasterizeSvg: () => Promise.reject(new Error("not in this test")),
    });
    const intake = (file: InboundFile, words: string) =>
      prepareInboundMedia(
        [file],
        {
          media: media(words),
          voice: { transcribe: () => Promise.reject(new Error("no")) },
          pageReader: {
            model: "stand-in",
            read: () =>
              Promise.resolve({ text: words, ms: 5, model: "stand-in" }),
          },
        },
        ctl,
        {
          keepOriginals: true,
          pictureReading: { minChars: 80, minFigures: 3, scannedPdfPages: 6 },
        }
      );

    it("reads a statement PDF with the planted card in its header, and nothing past its last 4 goes on", async () => {
      const prepared = await intake(
        { kind: "document", name: "statement.pdf", bytes: pdf },
        cardStatement(plantedNumber)
      );
      expect(prepared.context.join("\n")).toContain("[card ending 1111]");
      expect(leaks({ ...prepared, spokenByFile: [], heardInVideo: [] })).toBe(
        false
      );
      expect(prepared.files).toEqual([]);
      expect(prepared.originals).toEqual([]);
    });

    it("sends no model a photo in which the planted card was seen, and keeps none", async () => {
      const prepared = await intake(
        { kind: "image", name: "statement.jpg", bytes: photo },
        cardStatement(plantedNumber)
      );
      expect(prepared.context.join("\n")).toContain("[card ending 1111]");
      // The picture's bytes, shrunk or as sent, are nowhere in what goes on: 0 model requests can
      // carry them, since a message's file parts are `files` alone.
      expect(prepared.files).toEqual([]);
      expect(prepared.originals).toEqual([]);
      expect(bytesAnywhere(prepared)).toBe(false);
      expect(leaks({ ...prepared, spokenByFile: [], heardInVideo: [] })).toBe(
        false
      );
    });

    it.each([
      ["a PDF", { kind: "document" as const, bytes: pdf }],
      ["a photo", { kind: "image" as const, bytes: photo }],
    ])(
      "refuses %s holding the planted card with its expiry and code, whole",
      async (_label, file) => {
        const prepared = await intake(file, cardStatement(planted));
        expect(prepared.cardFileRefused).toBe(true);
        expect(prepared.files).toEqual([]);
        expect(prepared.originals).toEqual([]);
        expect(bytesAnywhere(prepared)).toBe(false);
        expect(leaks({ ...prepared, spokenByFile: [], heardInVideo: [] })).toBe(
          false
        );
      }
    );
  });
});
