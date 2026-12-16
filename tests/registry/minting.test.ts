/**
 * Only the prompt registry mints registered text (design 5.1). `RegisteredText`'s constructor is
 * private and `mint` refuses any key but `registryMintKey`, so the one way round is to import that
 * key. This fails on any file outside `core/control-plane/registry/` that names it, or that calls
 * `RegisteredText.mint` itself, tests included but this one and the registry's own. The lint that
 * refuses the rest (`local-registry/no-registered-text-mint`) is switched off by no comment in the
 * code that ships, and no type-safety rule is switched off beside a name that mints (PRG92).
 */
import { describe, expect, it } from "vitest";
import { isTestFile } from "@tools/oxlint/architecture/layers.ts";
import { forgingLines } from "@tools/oxlint/registry/rules/no-registered-text-mint.ts";
import { shippingLayers } from "@tools/oxlint/registry/written.ts";
import { readSource, textFilesUnder } from "@tools/policy-checks/source-files";

const owners = [
  "core/control-plane/registry/",
  "core/ports/registered-text.ts",
];
const allowedTests: ReadonlySet<string> = new Set([
  "tests/registry/minting.test.ts",
  // The registry's lint names the key and the call in order to refuse them (design 5.2 item 3,
  // decisions PRG17 and PRG85), and its cases plant both; neither mints.
  "tools/oxlint/registry/rules/no-registered-text-mint.ts",
  "tools/oxlint/registry/tests/oxlint-registry-plugin.test.ts",
]);
const layers = [
  "adapters",
  "agent",
  "app",
  "compose",
  "config",
  "core",
  "db",
  "evals",
  "scripts",
  "shared",
  "tests",
  "tools",
  "web",
];

function sources() {
  return layers
    .flatMap((layer) => textFilesUnder(process.cwd(), layer))
    .filter((file) => /\.[cm]?[jt]sx?$/u.test(file));
}

/**
 * The code that ships, as the registry's lint reads it: a disable comment there could switch the
 * lint off, so this reads every line of it instead, and no comment can switch a test off (the
 * merge's cold check, decision PRG92).
 */
function shipping() {
  return sources().filter(
    (file) => shippingLayers.has(file.split("/")[0] ?? "") && !isTestFile(file)
  );
}

describe("registered text", () => {
  it("is guarded by a lint no comment in code that ships switches off", () => {
    const files = shipping();
    expect(files.length).toBeGreaterThan(1000);
    const forging = files.flatMap((file) =>
      forgingLines(readSource(process.cwd(), file)).map(
        (found) => `${file}:${String(found.line)} ${found.reading}`
      )
    );
    expect(forging).toEqual([]);
  });

  it("reads a disable comment on any line, whatever writes it", () => {
    const planted = [
      // The cold check's two probes.
      '// oxlint-disable-next-line local-registry/no-registered-text-mint\nimport { seedSnapshot } from "@core/control-plane/registry/snapshot";',
      "// SAFETY: probe.\n// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- probe.\nconst View = deployedPrompts.constructor as typeof RegistryView;",
      // The forms the lint's own report could not survive: on the line it covers, and a range.
      'import { seedSnapshot } from "@core/control-plane/registry/snapshot"; // oxlint-disable-line local-registry/no-registered-text-mint',
      "/* eslint-disable local-registry/no-registered-text-mint */\nconst a = 1;",
      // After a string that opens what reads as a block comment, and one left open.
      'const glob = "**/*.ts"; // oxlint-disable-next-line local-registry/no-registered-text-mint',
      "/* oxlint-disable-next-line typescript/no-unsafe-assignment\n   -- probe. */\nconst view = Reflect.construct(ctor, [[made]]);",
      "// @ts-expect-error -- not constructable.\nconst view = new deployedPrompts.constructor([made]);",
    ];
    expect(planted.filter((text) => forgingLines(text).length === 0)).toEqual(
      []
    );
    expect(
      forgingLines(
        "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps it opaque.\nconst mode = value as Mode;"
      )
    ).toEqual([]);
  });

  it("is minted by the registry alone", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(1000);
    const minting = files.filter(
      (file) =>
        !owners.some((owner) => file.startsWith(owner)) &&
        !allowedTests.has(file) &&
        /registryMintKey|RegisteredText\.mint\b/u.test(
          readSource(process.cwd(), file)
        )
    );
    expect(minting).toEqual([]);
  });
});
