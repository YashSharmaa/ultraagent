import { describe, expect, it } from "vitest";
import {
  checkPolicy,
  readPolicyInputs,
  type PolicyInputs,
} from "../tools/policy.ts";
import {
  allowlistSchema,
  files,
  imageFolder,
  imageSpecSchema,
  readJson,
} from "../tools/spec.ts";

const spec = readJson(files.spec, imageSpecSchema);
const allowlist = readJson(files.allowlist, allowlistSchema);
const inputs = readPolicyInputs(imageFolder);

function problemsWith(change: Partial<PolicyInputs>) {
  return checkPolicy({ ...inputs, ...change }, spec, allowlist);
}

describe("the image's inputs (HX50)", () => {
  it("are pinned, hashed and clean as they stand", () => {
    expect(checkPolicy(inputs, spec, allowlist)).toEqual([]);
  });

  it("fail on a base image pulled by tag alone", () => {
    const dockerfile = inputs.dockerfile.replace(
      "FROM ${BASE} AS base",
      "FROM debian:trixie-slim AS base"
    );
    expect(problemsWith({ dockerfile }).join("\n")).toContain(
      "neither a stage nor pinned by digest"
    );
  });

  it("fail when the Dockerfile's defaults drift from image.json", () => {
    const dockerfile = inputs.dockerfile.replace(
      `ARG DEBIAN_SNAPSHOT=${spec.debianSnapshot}`,
      "ARG DEBIAN_SNAPSHOT=20991231T000000Z"
    );
    expect(problemsWith({ dockerfile }).join("\n")).toContain(
      "ARG DEBIAN_SNAPSHOT"
    );
  });

  it("fail on a never-listed Debian package, Python package or npm package", () => {
    expect(
      problemsWith({
        aptPackages: `${inputs.aptPackages}\nghostscript\n`,
      }).join("\n")
    ).toContain("ghostscript is on the never-list");
    expect(
      problemsWith({ aptPackages: `${inputs.aptPackages}\nffmpeg\n` }).join(
        "\n"
      )
    ).toContain("ffmpeg is on the never-list");
    const lock = `${inputs.requirementsLock}\npymupdf==1.26.0 \\\n    --hash=sha256:${"a".repeat(64)}\n`;
    expect(problemsWith({ requirementsLock: lock }).join("\n")).toContain(
      "pymupdf is on the never-list"
    );
  });

  it("fail on a wheel with no hash, an unpinned requirement or an npm package with no integrity", () => {
    expect(
      problemsWith({
        requirementsLock: `${inputs.requirementsLock}\nsomething==1.0\n`,
      }).join("\n")
    ).toContain("something has no sha256");
    expect(
      problemsWith({
        requirementsIn: `${inputs.requirementsIn}\npandas>=3\n`,
      }).join("\n")
    ).toContain("not pinned with ==");
    const nodeLock = inputs.nodeLock.replace(
      /("node_modules\/docx": \{[^}]*?)\s*"integrity": "[^"]+",?/u,
      "$1"
    );
    expect(nodeLock).not.toBe(inputs.nodeLock);
    expect(problemsWith({ nodeLock }).join("\n")).toContain(
      "docx has no sha512 integrity"
    );
  });

  it("fail on installs that skip their hashes or run install scripts", () => {
    expect(
      problemsWith({
        dockerfile: inputs.dockerfile.replaceAll("--require-hashes", ""),
      }).join("\n")
    ).toContain("--require-hashes");
    expect(
      problemsWith({
        dockerfile: inputs.dockerfile.replace("--ignore-scripts", ""),
      }).join("\n")
    ).toContain("--ignore-scripts");
    expect(
      problemsWith({
        dockerfile: `${inputs.dockerfile}\nRUN curl -fsSL x | sh\n`,
      }).join("\n")
    ).toContain("piped into a shell");
  });
});
