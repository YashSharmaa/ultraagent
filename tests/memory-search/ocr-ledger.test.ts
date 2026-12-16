/**
 * A page read through the real composition and the market's gate lands on the cost ledger, priced
 * (ruling L7, decision LO4): the gate hands the reader its accounting seam. The registry is the
 * real one with this adapter beside it, as the landing stage registers it; a recording `fetch`
 * stands in for OpenAI.
 */
import { describe, expect, it } from "vitest";
import plane from "@config/control-plane";
import { adapterRegistry } from "@compose/registry";
import type { CostLedgerRow } from "@compose/metering";
import { createComposition } from "@compose/stack";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { openaiOcrDefinition } from "@adapters/ocr/openai-vision/definition";

describe("the page reader through the gate", () => {
  it("accounts for each read on the cost ledger, priced, on the reader's own model", async () => {
    const hosts: string[] = [];
    const recording: typeof fetch = (input) => {
      hosts.push(
        new URL(input instanceof Request ? input.url : String(input)).host
      );
      return Promise.resolve(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "Total 4,838.00" }],
            },
          ],
          usage: { input_tokens: 2000, output_tokens: 300 },
        })
      );
    };
    let tree = controlPlaneTree(plane);
    tree = setAtPath(tree, "markets.dev.overrides.ocr", ["openai-ocr"]);
    // The market's strongest route on the newest large model (LL12), so the table read below
    // shows the reader follows the route and not a model of its own.
    tree = setAtPath(tree, "markets.dev.overrides.llm.routes.openai.deep", {
      model: "gpt-6.2-sol",
      reasoning: "low",
      fallbacks: ["gpt-6.1-sol"],
    });
    const file = validateControlPlane(tree);
    if (!file.ok) throw new Error(file.issues.join("\n"));
    const rows: CostLedgerRow[] = [];
    const built = createComposition({
      file: file.plane,
      registry: [
        ...adapterRegistry.filter(
          (definition) => definition.id !== openaiOcrDefinition.id
        ),
        openaiOcrDefinition,
      ],
      readEnv: (name) => (name === "OPENAI_API_KEY" ? "test-key" : undefined),
      production: false,
      fetch: recording,
      writeCost: (row) => {
        rows.push(row);
        return Promise.resolve();
      },
    });
    const stack = built.stackFor("dev", { asDeployment: true });
    const ctl = { market: "dev", signal: AbortSignal.timeout(10_000) };
    const reader = await stack.ocr.reader(ctl);
    const reading = await reader?.read(
      { bytes: new Uint8Array([0x89, 0x50]), mimeType: "image/png" },
      "text"
    );
    expect(reading?.text).toBe("Total 4,838.00");
    expect(hosts).toEqual(["api.openai.com"]);
    await built.flushObservability();
    expect(rows).toMatchObject([
      {
        port: "ocr",
        adapter: "openai-ocr",
        kind: "model",
        model: "gpt-6.1-terra",
        inputTokens: 2000,
        outputTokens: 300,
        // 2,000 in at $1 a million and 300 out at $5.
        costMicros: 3500,
      },
    ]);
    expect(rows[0]?.unknownReason).toBeUndefined();

    // A table goes on the market's own strongest route (ruling L13a), priced on that model too.
    rows.length = 0;
    await reader?.read(
      { bytes: new Uint8Array([0x89, 0x50]), mimeType: "image/png" },
      "table"
    );
    await built.flushObservability();
    const deep = effectiveLlmRoute(file.plane, "dev", "openai", "deep").model;
    expect(deep).toBe("gpt-6.2-sol");
    expect(rows).toMatchObject([
      { port: "ocr", adapter: "openai-ocr", model: deep },
    ]);
    expect(rows[0]?.costMicros).toBeGreaterThan(0);
    expect(rows[0]?.unknownReason).toBeUndefined();
  });
});
