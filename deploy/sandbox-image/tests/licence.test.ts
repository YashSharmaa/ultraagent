import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkSignature,
  counselSummary,
  expressionSeverity,
  gateLicences,
  type SignatureState,
} from "../tools/licence.ts";
import { formatLicence, licenceIds, parseLicence } from "../tools/spdx.ts";
import {
  allowlistSchema,
  files,
  imageSpecSchema,
  readJson,
  sbomSchema,
  type Allowlist,
  type Sbom,
} from "../tools/spec.ts";
import { fileSha256 } from "../tools/hashes.ts";
import { loadSignatureState } from "../tools/cli.ts";

const allowlist = readJson(files.allowlist, allowlistSchema);
const unsigned: SignatureState = { state: "unsigned", reason: "not yet" };
const signed: SignatureState = {
  state: "signed",
  signer: "Counsel",
  reason: "signed",
};

function component(
  kind: string,
  name: string,
  licence: string,
  extra: Record<string, string> = {}
): Sbom["components"][number] {
  return {
    "bom-ref": `pkg:${kind}/${name}`,
    name,
    version: "1.0",
    licenses: [{ expression: licence }],
    properties: [
      { name: "sandbox:kind", value: kind },
      ...Object.entries(extra).map(([key, value]) => ({ name: key, value })),
    ],
  };
}

function sbomOf(...components: Sbom["components"]): Sbom {
  return { bomFormat: "CycloneDX", specVersion: "1.6", components };
}

describe("SPDX expressions", () => {
  it("reads AND, OR, WITH and parentheses, in any case", () => {
    const parsed = parseLicence("(MIT or GPL-3.0-or-later) AND Zlib");
    expect(formatLicence(parsed)).toBe("(MIT OR GPL-3.0-or-later) AND Zlib");
    expect(
      licenceIds(parseLicence("GPL-3.0-or-later WITH GCC-exception-3.1"))
    ).toEqual(["GPL-3.0-or-later"]);
  });

  it("refuses what is not an expression", () => {
    expect(() => parseLicence("")).toThrow("empty");
    expect(() => parseLicence("MIT AND")).toThrow("Expected a licence id");
    expect(() => parseLicence("(MIT")).toThrow("Unclosed");
    expect(() => parseLicence("BSD License, see LICENSE.txt")).toThrow(
      "Not a licence id"
    );
  });

  it("takes the best branch an OR offers and the worst part of an AND", () => {
    expect(
      expressionSeverity(parseLicence("MIT OR GPL-3.0-or-later"), allowlist)
    ).toBe("allowed");
    expect(
      expressionSeverity(parseLicence("MIT AND GPL-3.0-or-later"), allowlist)
    ).toBe("copyleft");
    expect(
      expressionSeverity(parseLicence("MIT AND AGPL-3.0-only"), allowlist)
    ).toBe("never");
    expect(
      expressionSeverity(
        parseLicence("GPL-3.0-or-later WITH GCC-exception-3.1"),
        allowlist
      )
    ).toBe("copyleft");
  });
});

describe("the licence gate (QA on our own allow-list, HX11)", () => {
  it("fails a planted AGPL dependency at every status, signed or not", () => {
    const planted = sbomOf(
      component("python-package", "some-pdf-lib", "AGPL-3.0-only")
    );
    for (const stage of ["internal", "beta", "live"] as const) {
      for (const signature of [unsigned, signed]) {
        const report = gateLicences({
          sbom: planted,
          allowlist,
          stage,
          signature,
        });
        expect(report.passed).toBe(false);
        expect(report.failures[0]).toContain("never-list");
      }
    }
  });

  it.each([
    ["debian-package", "ghostscript"],
    ["debian-package", "libgs10"],
    ["debian-package", "poppler-utils"],
    ["debian-package", "libreoffice-calc"],
    ["python-package", "pymupdf"],
    ["python-package", "pdf2image"],
    ["npm-package", "hyperformula"],
  ])(
    "fails the never-listed %s %s whatever licence it claims",
    (kind, name) => {
      const report = gateLicences({
        sbom: sbomOf(component(kind, name, "MIT")),
        allowlist,
        stage: "internal",
        signature: signed,
      });
      expect(report.passed).toBe(false);
      expect(report.failures[0]).toContain("never in the image");
    }
  );

  it("does not mistake Kerberos's libgssapi for Ghostscript", () => {
    const report = gateLicences({
      sbom: sbomOf(
        component("debian-package", "libgssapi-krb5-2", "NOASSERTION")
      ),
      allowlist,
      stage: "internal",
      signature: unsigned,
    });
    expect(report.passed).toBe(true);
  });

  it.each([
    "LicenseRef-something-new",
    "NOASSERTION",
    "BSD License, see LICENSE",
  ])(
    "blocks %s: a licence nobody classified, or nobody could read",
    (licence) => {
      const report = gateLicences({
        sbom: sbomOf(component("python-package", "mystery", licence)),
        allowlist,
        stage: "internal",
        signature: signed,
      });
      expect(report.passed).toBe(false);
    }
  );

  it("lets copyleft in only as aggregation, or when the list names the package for counsel", () => {
    const debian = gateLicences({
      sbom: sbomOf(component("debian-package", "bash", "GPL-3.0-or-later")),
      allowlist,
      stage: "internal",
      signature: unsigned,
    });
    expect(debian.passed).toBe(true);
    const library = gateLicences({
      sbom: sbomOf(component("python-package", "some-gpl-lib", "GPL-2.0-only")),
      allowlist,
      stage: "internal",
      signature: unsigned,
    });
    expect(library.passed).toBe(false);
    expect(library.failures[0]).toContain("name it in licence/allowlist.json");
    const pins = Object.entries(
      allowlist.components["python-package:enum-tools"]?.licenceFiles ?? {}
    )
      .map(([file, sum]) => `${file}=${sum}`)
      .join(";");
    const enumTools = component(
      "python-package",
      "enum-tools",
      "LGPL-3.0-or-later",
      { "sandbox:licence-files": pins }
    );
    const named = gateLicences({
      sbom: sbomOf(enumTools),
      allowlist,
      stage: "internal",
      signature: unsigned,
    });
    expect(named.passed).toBe(true);
    expect(named.awaitingCounsel.map(({ name }) => name)).toEqual([
      "enum-tools",
    ]);
  });

  it("holds everything not on AGENTS.md's own list above internal until counsel signs", () => {
    const sbom = sbomOf(
      component("python-package", "pillow", "MIT-CMU"),
      component("python-package", "pandas", "BSD-3-Clause")
    );
    expect(
      gateLicences({ sbom, allowlist, stage: "internal", signature: unsigned })
        .passed
    ).toBe(true);
    expect(
      gateLicences({ sbom, allowlist, stage: "beta", signature: unsigned })
        .passed
    ).toBe(false);
    expect(
      gateLicences({ sbom, allowlist, stage: "beta", signature: signed }).passed
    ).toBe(true);
    const invalid: SignatureState = {
      state: "invalid",
      reason: "the list changed after it was signed",
    };
    expect(
      gateLicences({ sbom, allowlist, stage: "internal", signature: invalid })
        .passed
    ).toBe(false);
  });

  it("reads a reviewed licence again when the licence file it was read from changes", () => {
    const reviewed: Allowlist = {
      ...allowlist,
      components: {
        ...allowlist.components,
        "python-package:kiwisolver": {
          licence: "BSD-3-Clause",
          evidence: "read",
          licenceFiles: { "licenses/LICENSE": "a".repeat(64) },
        },
      },
    };
    const same = component("python-package", "kiwisolver", "NOASSERTION", {
      "sandbox:licence-files": `licenses/LICENSE=${"a".repeat(64)}`,
    });
    const changed = component("python-package", "kiwisolver", "NOASSERTION", {
      "sandbox:licence-files": `licenses/LICENSE=${"b".repeat(64)}`,
    });
    expect(
      gateLicences({
        sbom: sbomOf(same),
        allowlist: reviewed,
        stage: "internal",
        signature: unsigned,
      }).passed
    ).toBe(true);
    const report = gateLicences({
      sbom: sbomOf(changed),
      allowlist: reviewed,
      stage: "internal",
      signature: unsigned,
    });
    expect(report.passed).toBe(false);
    expect(report.failures[0]).toContain("read it again");
  });
});

describe("counsel's signature on the allow-list", () => {
  const bytes = readFileSync(files.allowlist);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signers = {
    schema: 1 as const,
    description: "test",
    signers: [
      {
        id: "counsel-test",
        name: "Test Counsel",
        role: "counsel" as const,
        publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
      },
    ],
  };
  const signature = {
    schema: 1 as const,
    signer: "counsel-test",
    allowlistSha256: fileSha256(files.allowlist),
    signature: sign(null, bytes, privateKey).toString("base64"),
    signedAt: "2026-11-10T00:00:00Z",
  };

  it("verifies a signature over the file's exact bytes", () => {
    expect(checkSignature(bytes, signers, signature).state).toBe("signed");
  });

  it("is invalid once the file changes, or from a signer the list does not name", () => {
    const edited = Buffer.concat([bytes, Buffer.from(" ")]);
    expect(checkSignature(edited, signers, signature).state).toBe("invalid");
    expect(
      checkSignature(bytes, signers, { ...signature, signer: "someone-else" })
        .state
    ).toBe("invalid");
    expect(
      checkSignature(edited, signers, {
        ...signature,
        allowlistSha256: fileSha256(files.allowlist).replace(/^./u, "0"),
      }).state
    ).toBe("invalid");
  });

  it("is unsigned with no signature file", () => {
    expect(checkSignature(bytes, signers, undefined).state).toBe("unsigned");
  });
});

describe("the image as built", () => {
  const spec = readJson(files.spec, imageSpecSchema);
  const state = loadSignatureState();
  const recorded = spec.platforms.flatMap((platform) => {
    try {
      return [
        [
          platform,
          sbomSchema.parse(
            JSON.parse(readFileSync(files.sbomFor(platform), "utf8"))
          ),
        ] as const,
      ];
    } catch {
      return []; // not built yet: image.test.ts says whether that is allowed
    }
  });

  it.each(recorded)(
    "%s's recorded SBOM passes at internal, under today's allow-list",
    (_platform, sbom) => {
      const report = gateLicences({
        sbom,
        allowlist,
        stage: "internal",
        signature: state,
      });
      expect(report.failures).toEqual([]);
      expect(sbom.components.length).toBeGreaterThan(300);
    }
  );

  // The Office helpers stay LibreOffice-free and Chromium-free at 1780c5e (SBX1): no office suite,
  // no browser and no AGPL or SSPL licence anywhere in what the image carries.
  it.each(recorded)(
    "%s's recorded SBOM has no LibreOffice, Chromium or AGPL package",
    (_platform, sbom) => {
      const named = sbom.components.filter(({ name }) =>
        /libreoffice|soffice|chromium|chrome|playwright|puppeteer/iu.test(name)
      );
      const agpl = sbom.components.filter(({ licenses }) =>
        licenses.some(({ expression }) => /\b(AGPL|SSPL)/u.test(expression))
      );
      expect(named.map(({ name }) => name)).toEqual([]);
      expect(agpl.map(({ name }) => name)).toEqual([]);
      expect(sbom.components.length).toBeGreaterThan(300);
    }
  );

  it.runIf(state.state !== "signed").each(recorded)(
    "%s's recorded SBOM is held above internal until counsel signs",
    (_platform, sbom) => {
      const report = gateLicences({
        sbom,
        allowlist,
        stage: "beta",
        signature: state,
      });
      expect(report.passed).toBe(false);
      expect(
        report.failures.every((line) =>
          line.includes("waits on counsel's signature")
        )
      ).toBe(true);
      expect(
        counselSummary(
          gateLicences({ sbom, allowlist, stage: "internal", signature: state })
        ).length
      ).toBeGreaterThan(0);
    }
  );
});
