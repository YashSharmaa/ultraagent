/**
 * Every adapter a definition in `adapters/` declares is in the registry, or named here as declared
 * outside it on purpose, with its reason (the fresh-eyes audit's adapters-stacks-7, decision
 * GDA3; class 2, "a list a new part was never added to"). Each `adapters/**\/definition.ts` is
 * imported, not read as text, so a definition built from a constant, a second one in a registered
 * adapter's own file, or one a family's factory returns is seen as the registry would see it
 * (decision GDV6). It lives under `tests/`, since the layer law gives `compose/` no computed import.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { computeRunnerDefinition } from "@adapters/compute/compute-runner/definition";
import { stripeSharedTokensDefinition } from "@adapters/mandate-payments/stripe-shared-tokens/definition";
import { upiReserveDefinition } from "@adapters/mandate-payments/upi-reserve/definition";
import { adapterRegistry } from "@compose/registry";
import type { AdapterFor } from "@core/ports/catalog";
import { checkDeclaration } from "@tests/helpers/adapter-contract";

/**
 * Definitions in `adapters/` kept out of the registry on purpose, each with its reason. Every other
 * adapter a definition declares is registered, so a definition written and never listed fails.
 */
const declaredOutsideTheRegistry = new Map([
  [
    "compute-runner",
    "The runners' own engine adapter: only a runner's service makes one, so its engine's socket never sits in an agent's process (SR12).",
  ],
  [
    "stripe-shared-tokens",
    "An agent-commerce scheme (PM9): a seam of the mandate port, an `AgentCommerceScheme`, not a `MandatePaymentsPort`.",
  ],
  [
    "upi-reserve",
    "An agent-commerce scheme (PM9): a seam of the mandate port, an `AgentCommerceScheme`, not a `MandatePaymentsPort`.",
  ],
]);

/** An adapter definition as the registry holds one: an id, a port and a status. */
const declaredAdapter = z.looseObject({
  id: z.string(),
  port: z.string(),
  status: z.string(),
});

/** The ids an exported value declares: a definition, a list of them, or nothing. */
const exportedIds = z.union([
  declaredAdapter.transform((definition) => [definition.id]),
  z
    .array(z.unknown())
    .transform((items) =>
      items.flatMap((item) => declaredAdapter.safeParse(item).data?.id ?? [])
    ),
  z.unknown().transform((): string[] => []),
]);

/** A definition module's exports, by name. */
const definitionModule = z.record(z.string(), z.unknown());

/** A factory such as `appointmentLinkDefinitions()`, which the registry calls with nothing. */
const factory = z.function({ input: [], output: z.unknown() });

/**
 * The adapter ids one module's exports declare: every definition it exports, in a list or from a
 * factory named `...Definition` or `...Definitions` called with nothing, as the registry calls it.
 * A factory that needs arguments yields nothing here.
 */
function idsIn(exported: z.infer<typeof definitionModule>) {
  return Object.entries(exported).flatMap(([name, value]) => {
    const made = factory.safeParse(value);
    if (!made.success || !/Definitions?$/u.test(name)) {
      return exportedIds.parse(value);
    }
    try {
      return exportedIds.parse(made.data());
    } catch {
      // It needs arguments: the registry gives them, and reads its own ids from there.
      return [];
    }
  });
}

/** Each `adapters/**\/definition.ts`, imported, with the adapter ids its exports declare. */
async function definitionFiles() {
  const files = readdirSync("adapters", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith("/definition.ts"))
    .map((file) => `adapters/${file}`)
    .toSorted();
  return Promise.all(
    files.map(async (file) => ({
      file,
      ids: [
        ...new Set(
          idsIn(definitionModule.parse(await import(path.resolve(file))))
        ),
      ],
    }))
  );
}

/**
 * What the registry leaves out without a reason: an adapter id a definition declares that is
 * neither registered nor a listed seam; a definition file whose exports yield no adapter at all;
 * and a seam that is registered after all, or that no definition declares any more.
 */
function unlistedAdapters(
  files: readonly { readonly file: string; readonly ids: readonly string[] }[],
  registered: ReadonlySet<string>
) {
  const declared = new Set(files.flatMap((each) => each.ids));
  return [
    ...files
      .filter((each) => each.ids.length === 0)
      .map(
        (each) =>
          `${each.file} declares no adapter this test can read: export its definition, or a factory named ...Definition that needs no arguments`
      ),
    ...files.flatMap((each) =>
      each.ids
        .filter(
          (id) => !registered.has(id) && !declaredOutsideTheRegistry.has(id)
        )
        .map(
          (id) =>
            `${id} (${each.file}) is in neither the registry nor its list of seams`
        )
    ),
    ...[...declaredOutsideTheRegistry.keys()]
      .filter((id) => registered.has(id) || !declared.has(id))
      .map(
        (id) =>
          `${id} is on the list of seams but ${registered.has(id) ? "registered" : "declared nowhere"}`
      ),
  ];
}

const registered = new Set(adapterRegistry.map((definition) => definition.id));

describe("every adapter definition in adapters/", () => {
  it(
    "is registered, or named as a seam with its reason",
    { timeout: 60_000 },
    async () => {
      const files = await definitionFiles();
      expect(files.length).toBeGreaterThan(200);
      expect(
        files.reduce((sum, each) => sum + each.ids.length, 0)
      ).toBeGreaterThan(220);
      expect(unlistedAdapters(files, registered)).toEqual([]);
    }
  );

  it("is read from its exports: a constant, a second definition, a factory", () => {
    const id = ["planted", "second"].join("-");
    const [first] = adapterRegistry;
    const second = { ...first, id };
    const ids = idsIn({
      firstDefinition: first,
      secondDefinition: second,
      plantedDefinitions: () => [second],
      needsArguments: (given: string) => given.length,
    });
    expect(ids).toEqual([first?.id, id, id]);
    expect(
      unlistedAdapters(
        [{ file: "adapters/llm/openai/definition.ts", ids: [...new Set(ids)] }],
        registered
      )
    ).toContain(
      `${id} (adapters/llm/openai/definition.ts) is in neither the registry nor its list of seams`
    );
  });

  it("catches a definition outside both lists, and a seam no definition declares", () => {
    const planted = [
      {
        file: "adapters/appointments/planted-links/definition.ts",
        ids: [],
      },
      {
        file: "adapters/mandate-payments/planted-scheme/definition.ts",
        ids: ["planted-scheme"],
      },
      {
        file: "adapters/mandate-payments/stripe-shared-tokens/definition.ts",
        ids: ["stripe-shared-tokens"],
      },
    ];
    expect(unlistedAdapters(planted, registered)).toEqual([
      "adapters/appointments/planted-links/definition.ts declares no adapter this test can read: export its definition, or a factory named ...Definition that needs no arguments",
      "planted-scheme (adapters/mandate-payments/planted-scheme/definition.ts) is in neither the registry nor its list of seams",
      "compute-runner is on the list of seams but declared nowhere",
      "upi-reserve is on the list of seams but declared nowhere",
    ]);
  });
});

/**
 * A seam outside the registry still declares how it handles data, and the registry's check never
 * reads it (cold audit 181): each listed seam's declaration is held to the same check here.
 */
/**
 * A scheme seam's declaration as a definition of its port: everything the check reads, which is
 * never what `create` makes. A scheme is an `AgentCommerceScheme`, not the port's own interface.
 */
function asDeclared(
  seam: Omit<AdapterFor<"mandate-payments">, "create">
): AdapterFor<"mandate-payments"> {
  return {
    ...seam,
    create: () => {
      throw new Error("A seam's declaration is checked here, never built.");
    },
  };
}

describe("every seam declared outside the registry", () => {
  const reviewDate = Date.parse("2026-11-10T00:00:00Z");
  const seams = [
    computeRunnerDefinition,
    stripeSharedTokensDefinition,
    upiReserveDefinition,
  ];

  it("is every seam on the list, and no other", () => {
    expect(seams.map((seam) => seam.id).toSorted()).toEqual(
      [...declaredOutsideTheRegistry.keys()].toSorted()
    );
  });

  // Each by itself: the three are of different ports, and the check is typed by its port.
  it.each([
    [
      computeRunnerDefinition.id,
      () => checkDeclaration(computeRunnerDefinition, reviewDate),
    ],
    [
      stripeSharedTokensDefinition.id,
      () =>
        checkDeclaration(asDeclared(stripeSharedTokensDefinition), reviewDate),
    ],
    [
      upiReserveDefinition.id,
      () => checkDeclaration(asDeclared(upiReserveDefinition), reviewDate),
    ],
  ] as const)("%s has a valid declaration", (_id, problems) => {
    expect(problems()).toEqual([]);
  });
});
