/**
 * Registry batch 6's second cold check (decision PRG204): an adapter call on a turn reads the
 * registry's words its turn pinned, for its market and its population, and its cost row's version
 * set names the words it sent (PRG190). The page reader and the local embedder were read with no
 * trace, and the embedder with no market: a row scoped to the founders or to a market never reached
 * them, and a version that went live during a turn's pin made the cost row name words the reader
 * did not send. The real composition and registry, with rows the registry reads as a server reads
 * them, and a recording `fetch` for the vendors.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import plane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import type { CostLedgerRow } from "@compose/metering";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { artifactDigest } from "@core/control-plane/registry/digest";
import { emptyRegistryRows } from "@core/control-plane/registry/types";
import type { RegistryRows } from "@core/control-plane/registry/types";
import type { Ctl } from "@core/ports/common";
import { registeredWords } from "@core/ports/registered-text";

const askText = "system/ocr.ask-text";
const queryTask = "system/memory-search.query-task";
const loopback = "http://127.0.0.1:47391";
const page = {
  bytes: new Uint8Array([0x89, 0x50]),
  mimeType: "image/png",
} as const;

/** A deployed seed's next version, other words, approved by the other founder, live at a scope. */
function nextVersion(id: string, body: string, scope: string): RegistryRows {
  const seed = promptSeeds.find((each) => each.id === id);
  if (!seed) throw new Error(`${id} is not deployed.`);
  const words = { body, slots: seed.slots, promise: seed.promise };
  const version = seed.version + 1;
  return {
    versions: [
      {
        artifactId: id,
        version,
        class: seed.class,
        proposedBy: "yash",
        reason: "other words",
        createdAt: 1,
        seedVersion: seed.version,
        seedDigest: seed.digest,
        ...words,
        digest: artifactDigest(words),
      },
    ],
    approvals: [
      {
        artifactId: id,
        version,
        approvedBy: "dhruv",
        solo: false,
        reason: "ok",
        at: 2,
      },
    ],
    active: [
      {
        artifactId: id,
        scope,
        mode: "version",
        version,
        killed: false,
        updatedBy: "dhruv",
        reason: "go",
        updatedAt: 3,
      },
    ],
  };
}

/** A request a vendor was sent, read where it arrives: the page reader's and the embedder's input. */
const sentSchema = z.looseObject({
  input: z.array(z.unknown()),
});
type Sent = z.infer<typeof sentSchema>;
const readerAskSchema = z.tuple([
  z.looseObject({
    content: z.tuple([z.unknown(), z.looseObject({ text: z.string() })]),
  }),
]);

/** The page reader's ask in a request it sent: its user message's text part. */
function askIn(sent: Sent | undefined) {
  const [message] = readerAskSchema.parse(sent?.input);
  return message.content[1].text;
}

/** The embedder's one input in a request it sent. */
function embeddedIn(sent: Sent | undefined) {
  return z.tuple([z.string()]).parse(sent?.input)[0];
}

/** The rows the registry reads, held where a test can change them as a server's would change. */
function rowsOf(current: RegistryRows) {
  return { current };
}

/** The market's stack on the real registry of adapters, with rows the caller can change. */
function composed(rows: ReturnType<typeof rowsOf>) {
  let clock = 1_000_000;
  const sent: Sent[] = [];
  const recording: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    sent.push(sentSchema.parse(JSON.parse(z.string().parse(init?.body))));
    return Promise.resolve(
      Response.json(
        url.pathname.endsWith("/v1/embeddings")
          ? { data: [{ index: 0, embedding: [1, 0] }] }
          : {
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [{ type: "output_text", text: "Total 4,838.00" }],
                },
              ],
              usage: { input_tokens: 2000, output_tokens: 300 },
            }
      )
    );
  };
  let tree = controlPlaneTree(plane);
  tree = setAtPath(tree, "markets.dev.overrides.ocr", ["openai-ocr"]);
  tree = setAtPath(tree, "markets.dev.overrides.memory-search", [
    "local-llama-memory",
  ]);
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const env = new Map([
    ["OPENAI_API_KEY", "test-key"],
    ["MEMORY_EMBED_URL", loopback],
    ["MEMORY_RERANK_URL", loopback],
  ]);
  const costs: CostLedgerRow[] = [];
  const built = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: (name) => env.get(name),
    production: false,
    fetch: recording,
    now: () => clock,
    readRegistryRows: () => Promise.resolve(rows.current),
    writeCost: (row) => {
      costs.push(row);
      return Promise.resolve();
    },
  });
  return {
    built,
    stack: built.stackFor("dev", { asDeployment: true }),
    sent,
    costs,
    /** Time passes, past the registry's refresh. */
    later: () => {
      clock += 60_000;
    },
  };
}

/** A call on one turn of a founder's, as a turn's tools make one. */
function onTurn(turnKey: string, population = "founder"): Ctl {
  return {
    market: "dev",
    signal: AbortSignal.timeout(10_000),
    trace: { traceId: "a".repeat(32), turnKey, population },
  };
}

describe("an adapter's registry words on a turn (PRG190, PRG204)", () => {
  it("are the page reader's from the view its turn pinned, and its cost row names them", async () => {
    const rows = rowsOf(emptyRegistryRows);
    const { built, stack, sent, costs, later } = composed(rows);
    const ctl = onTurn("turn-pinned");
    // The turn's first read pins its view, as its first model call does.
    const pinned = await built.prompts.forTurn("turn-pinned", {
      market: "dev",
      population: "founder",
    });
    // A new ask goes live everywhere while the turn is still on.
    rows.current = nextVersion(askText, "Read every word on this page.", "all");
    later();
    await built.prompts.refresh();
    const reader = await stack.ocr.reader(ctl);
    await reader?.read(page, "text");
    expect(askIn(sent[0])).toBe(registeredWords(pinned.text(askText)));
    await built.flushObservability();
    expect(costs).toMatchObject([
      { port: "ocr", adapter: "openai-ocr", artifactSet: pinned.set },
    ]);
    // A read with no turn takes the current view, the new ask.
    const unpinned = await stack.ocr.reader({
      market: "dev",
      signal: AbortSignal.timeout(10_000),
    });
    await unpinned?.read(page, "text");
    expect(askIn(sent[1])).toBe("Read every word on this page.");
  });

  it("are the page reader's for its turn's population", async () => {
    const { stack, sent } = composed(
      rowsOf(
        nextVersion(
          askText,
          "Read every word on this page.",
          "population:founder"
        )
      )
    );
    const founders = await stack.ocr.reader(onTurn("turn-founder"));
    await founders?.read(page, "text");
    expect(askIn(sent[0])).toBe("Read every word on this page.");
    // Someone else's turn reads the deployed seed's ask.
    const others = await stack.ocr.reader(onTurn("turn-public", "public"));
    await others?.read(page, "text");
    expect(askIn(sent[1])).not.toBe("Read every word on this page.");
  });

  it("are the local embedder's for the call's market and its turn's population", async () => {
    const forMarket = composed(
      rowsOf(
        nextVersion(queryTask, "Find what they told us about it", "market:dev")
      )
    );
    const models = await forMarket.stack.memorySearch.models(
      onTurn("turn-market")
    );
    await models?.embedder.embed(["where do I live?"], "query");
    expect(embeddedIn(forMarket.sent[0])).toBe(
      "Instruct: Find what they told us about it\nQuery: where do I live?"
    );

    const forFounders = composed(
      rowsOf(
        nextVersion(
          queryTask,
          "Find what they told us about it",
          "population:founder"
        )
      )
    );
    const founders = await forFounders.stack.memorySearch.models(
      onTurn("turn-founders")
    );
    await founders?.embedder.embed(["where do I live?"], "query");
    expect(embeddedIn(forFounders.sent[0])).toBe(
      "Instruct: Find what they told us about it\nQuery: where do I live?"
    );
  });
});
