import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mandateRails } from "@compose/mandate-rails";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { controlPlaneReferenceIssues } from "@core/control-plane/doctor";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { portIdSchema } from "@core/control-plane/types";
import { defineAdapter, EmptyChainError } from "@core/ports/common";
import type { AdapterFor, AnyAdapterDefinition } from "@core/ports/catalog";
import { checkDeclaration } from "@tests/helpers/adapter-contract";
import { testHandling } from "@tests/helpers/control-plane";

const reviewDate = Date.parse("2026-11-10T00:00:00Z");

/**
 * Declared and not built yet. This list only shrinks: when a workstream builds an
 * adapter it comes off here and gains a contract test.
 */
const plannedAdapters = [
  "ap2",
  "card-vault",
  "jina",
  "link-card",
  "mastercard-agent-pay",
  "mpp",
  // Its weights are gated and its licence unread (GU5).
  "semalith-local",
  "shop-pay",
  "ucp",
  "vercel-blob",
  "visa-intelligent-commerce",
  "x402",
];

function builtWithoutContract(definitions: readonly AnyAdapterDefinition[]) {
  return definitions
    .filter((definition) => definition.status === "built")
    .filter((definition) => {
      const contract = `adapters/${definition.port}/${definition.family ?? definition.id}/contract.test.ts`;
      // One file can hold a whole family, so each member has to be there by name.
      const needed = definition.family
        ? `describeAdapterContract("${definition.id}"`
        : "describeAdapterContract(";
      return (
        !existsSync(contract) ||
        !readFileSync(contract, "utf8").includes(needed)
      );
    })
    .map((definition) => definition.id);
}

describe("the adapter registry", () => {
  it.each(
    adapterRegistry.map((definition) => [definition.id, definition] as const)
  )("%s has a valid declaration", (_id, definition) => {
    expect(checkDeclaration(definition, reviewDate)).toEqual([]);
  });

  // Finding 19 (cold audit, 2026-11-18): compose hands an adapter only the names it declares, so
  // a live-only name a rail needs and its definition leaves out never reaches it, and live fails.
  it("declares every name a mandate rail needs for live, and its live switch", () => {
    for (const rail of mandateRails) {
      const definition = adapterRegistry.find(
        (each) => each.id === rail.adapterId
      );
      const declared = new Set([
        ...(definition?.requiredEnv ?? []),
        ...(definition?.optionalEnv ?? []),
      ]);
      expect([
        rail.adapterId,
        [rail.liveSwitch, ...rail.liveEnv].filter(
          (name) => !declared.has(name)
        ),
      ]).toEqual([rail.adapterId, []]);
    }
  });

  it("keeps each adapter in its own vendor folder", () => {
    for (const definition of adapterRegistry) {
      expect(
        `${definition.id}: ${String(existsSync(`adapters/${definition.port}/${definition.family ?? definition.id}/definition.ts`))}`
      ).toBe(`${definition.id}: true`);
    }
  });

  it("makes every built adapter pass the shared contract", () => {
    expect(builtWithoutContract(adapterRegistry)).toEqual([]);
  });

  // The guard above has nothing to check until the first adapter is built.
  it("catches a built adapter with no contract test", () => {
    const built: AdapterFor<"search"> = defineAdapter({
      handling: testHandling("not-really-built", "search"),
      create: () => ({
        search: () => Promise.reject(new Error("unused")),
      }),
    });
    expect(builtWithoutContract([built])).toEqual(["not-really-built"]);
  });

  it("names exactly the adapters still waiting to be built", () => {
    expect(
      adapterRegistry
        .filter((definition) => definition.status === "planned")
        .map((definition) => definition.id)
        .toSorted()
    ).toEqual(plannedAdapters);
  });

  it("declares at least one adapter for every port", () => {
    for (const port of portIdSchema.options) {
      expect(adapterRegistry.map((definition) => definition.port)).toContain(
        port
      );
    }
  });

  it("points each adapter at a route table the real config has", () => {
    const tables = Object.keys(
      controlPlane.stacks["openai-direct"]?.llm.routes ?? {}
    );
    const shared = adapterRegistry
      .map((definition) => definition.routesFrom)
      .filter((table) => !adapterRegistry.some((entry) => entry.id !== table));
    expect(shared.filter((table) => !tables.includes(table))).toEqual([]);
    for (const id of ["openai-transcribe", "openai-web-search"]) {
      expect(
        adapterRegistry.find((definition) => definition.id === id)?.routesFrom
      ).toBe("openai");
    }
  });

  it("covers every adapter the real config names", () => {
    expect(
      controlPlaneReferenceIssues(
        controlPlane,
        buildAdapterCatalog(adapterRegistry)
      )
    ).toEqual([]);
  });
});

describe("the fixed environment names in the contract", () => {
  it.each([
    ["openai", ["OPENAI_API_KEY"], []],
    ["openai-transcribe", ["OPENAI_API_KEY"], []],
    ["openai-web-search", ["OPENAI_API_KEY"], []],
    ["telegram", ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET_TOKEN"], []],
    [
      "linq-imessage",
      ["LINQ_API_KEY", "LINQ_WEBHOOK_SECRET"],
      ["LINQ_PHONE_NUMBER"],
    ],
    [
      "whatsapp-cloud",
      [
        "WHATSAPP_ACCESS_TOKEN",
        "WHATSAPP_APP_SECRET",
        "WHATSAPP_PHONE_NUMBER_ID",
        "WHATSAPP_VERIFY_TOKEN",
      ],
      [],
    ],
    ["brave", ["BRAVE_SEARCH_API_KEY"], []],
    ["jina", [], ["JINA_API_KEY"]],
    ["kernel", ["KERNEL_API_KEY"], []],
    // A market's way-out login, one name a market (decision RR10).
    [
      "local-chromium",
      ["CHROMIUM_PATH"],
      // Our agent's own key, for Web Bot Auth (P7, AGB-p6-p7-6).
      [
        "BROWSER_EGRESS_PROXY_LOGIN_IN",
        "BROWSER_EGRESS_PROXY_LOGIN_AU",
        "AGENT_CARD_SIGNING_KEY",
      ],
    ],
    ["simulator", ["SIMULATOR_WEBHOOK_SECRET"], ["SIMULATOR_CALLBACK_HOST"]],
    ["azure-openai", ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"], []],
    ["azure-openai-eu", ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"], []],
    ["azure-openai-au", ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"], []],
    [
      "bedrock-anthropic",
      ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
      [],
    ],
    [
      "bedrock-anthropic-eu",
      ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
      [],
    ],
    [
      "bedrock-anthropic-uk",
      ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
      [],
    ],
    [
      "bedrock-anthropic-au",
      ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
      [],
    ],
    ["anthropic", ["ANTHROPIC_API_KEY"], []],
    ["openrouter", ["OPENROUTER_API_KEY"], []],
    ["local-media", [], ["FFMPEG_PATH", "PATH"]],
    ["local-fs", [], ["BLOB_LOCAL_DIR"]],
    [
      "s3-compatible",
      [
        "BLOB_S3_ENDPOINT",
        "BLOB_S3_BUCKET",
        "BLOB_S3_REGION",
        "BLOB_S3_ACCESS_KEY_ID",
        "BLOB_S3_SECRET_ACCESS_KEY",
      ],
      [],
    ],
    ["vercel-blob", ["BLOB_READ_WRITE_TOKEN"], []],
  ])("%s declares exactly what section 11 names", (id, required, optional) => {
    const definition = adapterRegistry.find((entry) => entry.id === id);
    expect(definition?.requiredEnv).toEqual(required);
    expect(definition?.optionalEnv).toEqual(optional);
  });
});

describe("composition smoke test on the real registry", () => {
  it("reaches direct OpenAI in a beta market only for an allowlisted subject", async () => {
    const fetchCalls: string[] = [];
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: (name) =>
        name === "CONTROL_PLANE_OVERRIDES" ? undefined : "present",
      production: true,
      now: () => reviewDate,
      fetch: (input, init) => {
        fetchCalls.push(new Request(input, init).url);
        return Promise.resolve(new Response("{}"));
      },
    });
    await expect(
      composition
        .stackFor("us")
        .llm.decide(
          { route: "triage", input: [], questions: [] },
          { market: "us", signal: new AbortController().signal }
        )
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(fetchCalls).toEqual([]);
  });

  it("builds gated ports for a market and never reaches a planned adapter", async () => {
    const fetchCalls: string[] = [];
    const composition = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: (name) =>
        name === "CONTROL_PLANE_OVERRIDES" ? undefined : "present",
      production: true,
      now: () => reviewDate,
      fetch: (input, init) => {
        fetchCalls.push(new Request(input, init).url);
        return Promise.resolve(new Response("{}"));
      },
    });
    const stack = composition.stackFor("us");
    const ctl = {
      market: "us",
      signal: new AbortController().signal,
    };

    expect(stack.market).toBe("us");
    await expect(
      stack.search.search({ text: "q" }, ctl)
    ).rejects.toBeInstanceOf(EmptyChainError);
    await expect(
      stack.voice.transcribe(
        { audio: { bytes: new Uint8Array(), mediaType: "audio/ogg" } },
        ctl
      )
    ).rejects.toBeInstanceOf(EmptyChainError);
    await expect(
      stack.pageRead.read({ url: "https://example.com" }, ctl)
    ).rejects.toBeInstanceOf(EmptyChainError);
    await expect(
      stack.browser.create(
        { workspaceId: "w", persistProfile: false, takeoverExpected: false },
        ctl
      )
    ).rejects.toBeInstanceOf(EmptyChainError);
    await expect(
      stack.channel.say(
        { channel: "telegram", conversationId: "c" },
        [{ text: "hi" }],
        { idempotencyKey: "k" },
        ctl
      )
    ).rejects.toBeInstanceOf(EmptyChainError);
    expect(fetchCalls).toEqual([]);
  });
});
