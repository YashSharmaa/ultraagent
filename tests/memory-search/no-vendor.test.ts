/**
 * Memory search's vectors and a picture's reading never reach a vendor (MS; decisions MX2, WMS4).
 * The real registry and composition, a market that lists both local adapters, and a recording
 * `fetch`: every request the gated ports make goes to the loopback address the environment names,
 * and with a public address in its place the adapter refuses before a single request. Nothing here
 * needs a model: the stand-in answers on the wire as llama.cpp's server does.
 */
import { describe, expect, it } from "vitest";
import plane from "@config/control-plane";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { Ctl } from "@core/ports/common";

const loopback = "http://127.0.0.1:47391";

function composition(env: Readonly<Record<string, string>>) {
  const hosts: string[] = [];
  const recording: typeof fetch = (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.host);
    if (url.pathname.endsWith("/v1/embeddings")) {
      return Promise.resolve(
        Response.json({
          data: [
            { index: 0, embedding: [1, 0, 0] },
            { index: 1, embedding: [0, 1, 0] },
          ],
        })
      );
    }
    if (url.pathname.endsWith("/v1/rerank")) {
      return Promise.resolve(
        Response.json({ results: [{ index: 0, relevance_score: 0.9 }] })
      );
    }
    return Promise.resolve(
      Response.json({
        choices: [{ message: { content: "Invoice 2026-11 Total 4,838.00" } }],
      })
    );
  };
  let tree = controlPlaneTree(plane);
  tree = setAtPath(tree, "markets.dev.overrides.memory-search", [
    "local-llama-memory",
  ]);
  tree = setAtPath(tree, "markets.dev.overrides.ocr", ["local-llama-ocr"]);
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const built = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: (name) => env[name],
    production: false,
    fetch: recording,
  });
  return { stack: built.stackFor("dev", { asDeployment: true }), hosts };
}

const ctl = (): Ctl => ({ market: "dev", signal: AbortSignal.timeout(10_000) });
const page = {
  bytes: new Uint8Array([0x89, 0x50]),
  mimeType: "image/png",
} as const;

describe("memory search and OCR reach this machine only", () => {
  it("embeds, reranks and reads a page on the loopback address alone", async () => {
    const { stack, hosts } = composition({
      MEMORY_EMBED_URL: loopback,
      MEMORY_RERANK_URL: loopback,
      OCR_LOCAL_URL: loopback,
    });
    const models = await stack.memorySearch.models(ctl());
    expect(models?.embedder.model).toMatch(/embedding/u);
    await models?.embedder.embed(
      ["Lives in Pune", "Sister is Kavya"],
      "document"
    );
    await models?.reranker?.rerank("where do I live", ["Lives in Pune"]);
    const reader = await stack.ocr.reader(ctl());
    const reading = await reader?.read(page, "text");
    expect(reading?.text).toContain("4,838.00");
    expect(hosts.length).toBe(3);
    expect(new Set(hosts)).toEqual(new Set(["127.0.0.1:47391"]));
  });

  it("sends nothing when an address is not on this machine", async () => {
    const { stack, hosts } = composition({
      MEMORY_EMBED_URL: "https://embeddings.example.com",
      MEMORY_RERANK_URL: "https://embeddings.example.com",
      OCR_LOCAL_URL: "https://ocr.example.com",
    });
    const models = await stack.memorySearch.models(ctl());
    await expect(
      models?.embedder.embed(["Lives in Pune"], "document")
    ).rejects.toThrow(
      "The local model address is missing or not on this machine."
    );
    const reader = await stack.ocr.reader(ctl());
    await expect(reader?.read(page, "text")).rejects.toThrow(
      "The local OCR address is missing or not on this machine."
    );
    expect(hosts).toEqual([]);
  });

  it("sends nothing to a bare name, which DNS can answer with a public address (R3BY3)", async () => {
    // A one-word host is not proof of a private network: `uz` is a country's domain, and it
    // resolves to an address on the internet. Only loopback and private addresses are this machine's.
    for (const name of ["http://uz", "http://embedder:8080", "http://ocr"]) {
      const { stack, hosts } = composition({
        MEMORY_EMBED_URL: name,
        MEMORY_RERANK_URL: name,
        OCR_LOCAL_URL: name,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each name on its own composition.
      const models = await stack.memorySearch.models(ctl());
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each name on its own composition.
      await expect(
        models?.embedder.embed(["Lives in Pune"], "document")
      ).rejects.toThrow(
        "The local model address is missing or not on this machine."
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each name on its own composition.
      await expect(
        models?.reranker?.rerank("where do I live", ["Lives in Pune"])
      ).rejects.toThrow(
        "The local model address is missing or not on this machine."
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each name on its own composition.
      const reader = await stack.ocr.reader(ctl());
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each name on its own composition.
      await expect(reader?.read(page, "text")).rejects.toThrow(
        "The local OCR address is missing or not on this machine."
      );
      expect(hosts).toEqual([]);
    }
  });

  it("has no models at all where the market lists no adapter, or none is configured", async () => {
    const { stack, hosts } = composition({});
    expect(await stack.memorySearch.models(ctl())).toBeUndefined();
    expect(await stack.ocr.reader(ctl())).toBeUndefined();
    expect(hosts).toEqual([]);
  });
});
