import { describe, expect, it } from "vitest";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import type { DataHandlingInput } from "@core/control-plane/types";
import { testHandling, testNow } from "./control-plane";
import {
  checkAdapterContract,
  checkDeclaration,
  describeAdapterContract,
  wireSentinels,
} from "./adapter-contract";

const requiresStore: Partial<DataHandlingInput> = {
  retention: {
    defaultContentDays: 30,
    zdr: {
      available: true,
      activeForUs: false,
      requiredParams: { store: false },
      carveOuts: [],
    },
    metadataDays: "unknown",
  },
};

/** A small fake vendor adapter, with one thing wrong per test. */
function searchAdapter(
  body: (query: string, ctl: Ctl) => object,
  options: {
    readonly edit?: Partial<DataHandlingInput>;
    readonly host?: string;
    readonly callOnCreate?: boolean;
  } = {}
): AdapterFor<"search"> {
  return defineAdapter({
    handling: testHandling("vendor-search", "search", {
      ...requiresStore,
      ...options.edit,
    }),
    requiredEnv: ["VENDOR_KEY"],
    create(deps) {
      const url = `https://${options.host ?? "api.vendor.example"}/search`;
      if (options.callOnCreate) void deps.fetch(url);
      return {
        async search(query, ctl) {
          await deps.fetch(url, {
            method: "POST",
            body: JSON.stringify(body(query.text, ctl)),
          });
          return { hits: [], latencyMs: 1 };
        },
      };
    },
  });
}

function contract(adapter: AdapterFor<"search">, expectedHost?: string) {
  return checkAdapterContract({
    definition: adapter,
    env: { VENDOR_KEY: "key" },
    now: testNow,
    respond: () => new Response("{}"),
    expectedHost,
    exercise: async (port, ctl) => {
      await port.search({ text: "harmless query" }, ctl);
    },
  });
}

describe("adapter contract", () => {
  it("passes a well-behaved adapter", async () => {
    const adapter = searchAdapter((query) => ({ query, store: false }));
    expect(await contract(adapter, "api.vendor.example")).toEqual([]);
  });

  describeAdapterContract("the helper's own well-behaved fixture", {
    definition: searchAdapter((query) => ({ query, store: false })),
    env: { VENDOR_KEY: "key" },
    now: testNow,
    respond: () => new Response("{}"),
    exercise: async (port, ctl) => {
      await port.search({ text: "harmless query" }, ctl);
    },
  });

  // Exploit first: each of these is a real way to break the data promise.
  it("catches an adapter that drops a required parameter", async () => {
    const adapter = searchAdapter((query) => ({ query }));
    expect((await contract(adapter)).join()).toContain(
      'missing required parameter "store"'
    );
  });

  it("catches a required parameter sent with the wrong value", async () => {
    const adapter = searchAdapter((query) => ({ query, store: true }));
    expect((await contract(adapter)).join()).toContain(
      'missing required parameter "store"'
    );
  });

  it("finds a required parameter sent as a header or query parameter", async () => {
    const definition: AdapterFor<"search"> = defineAdapter({
      handling: testHandling("vendor-search", "search", {
        retention: {
          defaultContentDays: 1,
          zdr: {
            available: true,
            activeForUs: false,
            requiredParams: { DNT: "1", opt_out: "yes" },
            carveOuts: [],
          },
          metadataDays: "unknown",
        },
      }),
      create: (deps) => ({
        async search() {
          await deps.fetch("https://api.vendor.example/s?opt_out=yes", {
            headers: { DNT: "1" },
          });
          return { hits: [], latencyMs: 1 };
        },
      }),
    });
    expect(
      await checkAdapterContract({
        definition,
        env: {},
        now: testNow,
        respond: () => new Response("{}"),
        exercise: async (port, ctl) => {
          await port.search({ text: "q" }, ctl);
        },
      })
    ).toEqual([]);
  });

  it("catches the correlation hash reaching the vendor", async () => {
    const adapter = searchAdapter((query, ctl) => ({
      query,
      store: false,
      trace: ctl.correlationHash,
    }));
    expect((await contract(adapter)).join()).toContain(
      wireSentinels.correlationHash
    );
  });

  it("catches a sentinel the exercise planted in the query", async () => {
    const adapter = searchAdapter((query) => ({ query, store: false }));
    const problems = await checkAdapterContract({
      definition: adapter,
      env: { VENDOR_KEY: "key" },
      now: testNow,
      respond: () => new Response("{}"),
      exercise: async (port, ctl) => {
        await port.search({ text: wireSentinels.phone }, ctl);
      },
    });
    expect(problems.join()).toContain(wireSentinels.phone);
  });

  it.each(["user", "safety_identifier", "user_id", "email", "phone_number"])(
    "catches the identity field %s at any depth",
    async (field) => {
      const adapter = searchAdapter((query) => ({
        query,
        store: false,
        meta: { [field]: "anything" },
      }));
      expect((await contract(adapter)).join()).toContain(
        `sends the identity field "${field}"`
      );
    }
  );

  it("catches a request to the wrong host", async () => {
    const adapter = searchAdapter((query) => ({ query, store: false }), {
      host: "global.vendor.example",
    });
    expect((await contract(adapter, "eu.vendor.example")).join()).toContain(
      "did not go to eu.vendor.example"
    );
  });

  it("catches an adapter that calls the network when created", async () => {
    const adapter = searchAdapter((query) => ({ query, store: false }), {
      callOnCreate: true,
    });
    expect((await contract(adapter)).join()).toContain(
      "Creating the adapter reached the network"
    );
  });

  // Anti-vacuity: a contract that checks nothing must not pass.
  it("fails when the exercise never reaches the vendor", async () => {
    const adapter = searchAdapter((query) => ({ query, store: false }));
    const problems = await checkAdapterContract({
      definition: adapter,
      env: { VENDOR_KEY: "key" },
      now: testNow,
      respond: () => new Response("{}"),
      exercise: () => Promise.resolve(),
    });
    expect(problems.join()).toContain("never reached the fake vendor");
  });

  it("refuses to call a planned adapter contract-tested", async () => {
    const problems = await checkAdapterContract({
      definition: plannedAdapter({
        handling: testHandling("vendor-search", "search"),
      }),
      env: {},
      now: testNow,
      respond: () => new Response("{}"),
      exercise: () => Promise.resolve(),
    });
    expect(problems.join()).toContain("is not built");
  });
});

function planned(
  edit: Partial<DataHandlingInput>,
  env: readonly string[] = ["KEY"]
): AdapterFor<"search"> {
  return plannedAdapter({
    handling: testHandling("vendor-search", "search", edit),
    requiredEnv: env,
  });
}

describe("checkDeclaration", () => {
  it("passes a good declaration", () => {
    expect(checkDeclaration(planned({}), testNow)).toEqual([]);
  });

  it("catches an expired declaration", () => {
    expect(
      checkDeclaration(planned({ reviewBy: "2026-01-01" }), testNow).join()
    ).toContain("expired");
  });

  it("catches a definition and declaration that disagree", () => {
    const definition = { ...planned({}), id: "other-id" };
    expect(checkDeclaration(definition, testNow).join()).toContain(
      'the definition says "other-id"'
    );
  });

  it("catches a badly named variable", () => {
    expect(
      checkDeclaration(planned({}, ["not-a-name"]), testNow).join()
    ).toContain("not an environment variable name");
  });
});
