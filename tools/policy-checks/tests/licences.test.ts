/**
 * The licence scan (decision CI7): never GPL, AGPL or SSPL, weaker copyleft only where it is
 * named for counsel, nothing unread or unclassed, and a scan that read nothing fails.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { licencePolicy } from "@tools/policy-checks/licence-policy.ts";
import {
  declaredLicence,
  installedPackages,
  judgeLicences,
  licenceFailures,
  type InstalledPackage,
  type LicencePolicy,
} from "@tools/policy-checks/licences.ts";

const mitText =
  "MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n";
const mitSum = createHash("sha256").update(mitText).digest("hex");

function installed(
  name: string,
  declared: string | undefined,
  licenceFiles: Record<string, string> = {}
): InstalledPackage {
  return { name, version: "1.0.0", declared, licenceFiles };
}

const policy: LicencePolicy = {
  ...licencePolicy,
  readings: [
    {
      kind: "copyleft",
      package: "libvips-*",
      licence: "LGPL-3.0-or-later",
      why: "a shared library, unmodified",
    },
    {
      kind: "read",
      package: "quiet",
      licence: "MIT",
      evidence: "LICENSE is the MIT text",
      licenceFiles: { LICENSE: mitSum },
    },
  ],
};

/** The failures for some packages, beside the two the readings above need. */
function failuresFor(...packages: readonly InstalledPackage[]) {
  return licenceFailures(
    judgeLicences(
      [
        installed("libvips-linux-x64", "LGPL-3.0-or-later"),
        installed("quiet", undefined, { LICENSE: mitSum }),
        ...packages,
      ],
      policy
    )
  );
}

describe("the licence scan", () => {
  it.each([
    ["MIT"],
    ["Apache-2.0"],
    ["BSD-3-Clause"],
    ["ISC"],
    ["0BSD"],
    ["(MIT AND Zlib)"],
    ["Apache-2.0 WITH LLVM-exception"],
  ])("passes %s", (licence) => {
    expect(failuresFor(installed("fine", licence))).toEqual([]);
  });

  it.each([
    ["GPL-3.0-only"],
    ["GPL-2.0-or-later"],
    ["GPL-2.0+"],
    ["AGPL-3.0-only"],
    ["SSPL-1.0"],
    ["BUSL-1.1"],
    ["CC-BY-NC-4.0"],
    ["GPL-2.0-only WITH Classpath-exception-2.0"],
    ["MIT AND GPL-3.0-only"],
  ])("blocks %s, which we never take", (licence) => {
    expect(failuresFor(installed("bad", licence))).toEqual([
      `bad@1.0.0 (${licence}): a licence we never take (GPL, AGPL, SSPL or a source-available one): find another package.`,
    ]);
  });

  it("takes the best branch of an OR, as jszip offers MIT or GPL", () => {
    expect(
      failuresFor(installed("jszip", "(MIT OR GPL-3.0-or-later)"))
    ).toEqual([]);
  });

  it("blocks copyleft that the policy does not name", () => {
    expect(failuresFor(installed("weak", "MPL-2.0"))).toEqual([
      "weak@1.0.0 (MPL-2.0): copyleft: name the package and this licence in tools/policy-checks/licence-policy.ts with why it is acceptable, for counsel.",
    ]);
  });

  it("passes named copyleft, every platform's package of it, and lists it for counsel", () => {
    const report = judgeLicences(
      [
        installed("libvips-linux-x64", "LGPL-3.0-or-later"),
        installed("libvips-darwin-arm64", "LGPL-3.0-or-later"),
        installed("quiet", undefined, { LICENSE: mitSum }),
      ],
      policy
    );
    expect(licenceFailures(report)).toEqual([]);
    expect(report.accepted.map(({ name }) => name)).toEqual([
      "libvips-linux-x64",
      "libvips-darwin-arm64",
    ]);
  });

  it("blocks a named copyleft package once it states another licence", () => {
    expect(
      licenceFailures(
        judgeLicences(
          [
            installed("libvips-linux-x64", "GPL-3.0-or-later"),
            installed("quiet", undefined, { LICENSE: mitSum }),
          ],
          policy
        )
      )
    ).toEqual([
      "libvips-linux-x64@1.0.0 (GPL-3.0-or-later): a licence we never take (GPL, AGPL, SSPL or a source-available one): find another package.",
    ]);
  });

  it("blocks a package that states no licence, unless its licence file was read", () => {
    expect(failuresFor(installed("silent", undefined))).toEqual([
      "silent@1.0.0 (none): it states no licence: read its licence file and add a reading to tools/policy-checks/licence-policy.ts.",
    ]);
  });

  it("blocks a read package whose licence file is no longer the one that was read", () => {
    expect(
      licenceFailures(
        judgeLicences(
          [
            installed("libvips-linux-x64", "LGPL-3.0-or-later"),
            installed("quiet", undefined, { LICENSE: "0".repeat(64) }),
          ],
          policy
        )
      )
    ).toEqual([
      "quiet@1.0.0 (MIT): its licence file LICENSE is not the one that was read: read it again.",
    ]);
  });

  it.each([
    ["WTFPL", "a licence the policy does not class"],
    ["SEE LICENSE IN LICENSE.md", "the licence does not parse as SPDX"],
    ["UNLICENSED", "a licence the policy does not class"],
  ])("blocks %s, which nobody has classed", (licence, reason) => {
    expect(failuresFor(installed("odd", licence)).join("\n")).toContain(
      `odd@1.0.0 (${licence}): ${reason}`
    );
  });

  it("fails a reading that no installed package matches, so the policy only shrinks", () => {
    expect(
      licenceFailures(
        judgeLicences(
          [installed("libvips-linux-x64", "LGPL-3.0-or-later")],
          policy
        )
      )
    ).toEqual([
      "The reading for quiet matches no installed package: take it out of tools/policy-checks/licence-policy.ts.",
    ]);
  });

  // Anti-vacuity: a scan that read nothing must not pass.
  it("fails when nothing is installed", () => {
    expect(
      licenceFailures(judgeLicences([], { ...licencePolicy, readings: [] }))
    ).toEqual([
      "No installed package was found: run pnpm install first, or the scan is blind.",
    ]);
  });

  it("reads every way package.json states a licence", () => {
    expect(declaredLicence({ license: "MIT" })).toBe("MIT");
    expect(declaredLicence({ license: { type: "ISC" } })).toBe("ISC");
    expect(declaredLicence({ license: "Apache 2.0" })).toBe("Apache-2.0");
    expect(
      declaredLicence({ licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] })
    ).toBe("MIT OR Apache-2.0");
    expect(declaredLicence({ license: " " })).toBeUndefined();
    expect(declaredLicence({})).toBeUndefined();
  });
});

function runCli(root: string) {
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/check-licences.ts", "--root", root],
    { encoding: "utf8" }
  );
}

describe("pnpm check:licences", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /**
   * A tree laid out as pnpm installs one: each package in `.pnpm/<id>/node_modules/<name>`, with
   * a link beside the first one to the second, as pnpm links a dependency.
   */
  function tree(packages: Readonly<Record<string, string | undefined>>) {
    const root = mkdtempSync(join(tmpdir(), "licences-"));
    roots.push(root);
    const folders = Object.entries(packages).map(([name, license]) => {
      const id = `${name.replace("/", "+")}@1.0.0`;
      const modules = join(root, "node_modules", ".pnpm", id, "node_modules");
      const folder = join(modules, name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "package.json"),
        JSON.stringify({ name, version: "1.0.0", license })
      );
      writeFileSync(join(folder, "LICENSE"), mitText);
      return { name, modules, folder };
    });
    const [first, second] = folders;
    if (first && second && !second.name.startsWith("@")) {
      symlinkSync(second.folder, join(first.modules, second.name));
    }
    return root;
  }

  /** What the real policy's readings need, so a fixture tree leaves none of them stale. */
  const readings = {
    "@img/sharp-libvips-linux-x64": "LGPL-3.0-or-later",
    "libheif-js": "LGPL-3.0",
    lightningcss: "MPL-2.0",
    "@edge-runtime/vm": "MPL-2.0",
  };

  it("reads each installed package once, and never the links beside it", () => {
    const root = tree({
      "left-pad": "MIT",
      "right-pad": "MIT",
      "@scope/thing": "ISC",
    });
    expect(
      installedPackages(root).map(({ name, declared }) => [name, declared])
    ).toEqual([
      ["@scope/thing", "ISC"],
      ["left-pad", "MIT"],
      ["right-pad", "MIT"],
    ]);
  });

  it("fails on a planted GPL dependency and names it", () => {
    const root = tree({
      ...readings,
      "left-pad": "MIT",
      "gpl-thing": "GPL-3.0-or-later",
    });
    const run = runCli(root);
    expect(run.status).toBe(1);
    // A read licence pins the real package's own file, which a made-up tree cannot hold.
    const unread = licencePolicy.readings
      .filter(({ kind }) => kind === "read")
      .map(
        ({ package: name }) =>
          `The reading for ${name} matches no installed package: take it out of tools/policy-checks/licence-policy.ts.`
      );
    expect(run.stderr.trim().split("\n")).toEqual([
      "gpl-thing@1.0.0 (GPL-3.0-or-later): a licence we never take (GPL, AGPL, SSPL or a source-available one): find another package.",
      ...unread,
    ]);
  });

  it("fails on a tree with nothing installed", () => {
    const run = runCli(mkdtempSync(join(tmpdir(), "licences-empty-")));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("the scan is blind");
  });
});
