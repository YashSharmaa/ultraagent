/**
 * The security scans (decisions CI6 to CI10) hold their shape: pinned and checked scanners, a
 * secret scan over every commit with findings redacted, a vulnerability gate whose exceptions all
 * lapse, the licence scan and the SBOM, Dependabot inside pnpm's release-age rule, and pnpm's
 * overrides each scoped to the parent that needs it (decision DU1).
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const workflow = read(".github/workflows/security.yml");
const trivy = read(".github/trivy.yaml");
const trivyIgnore = read(".github/trivyignore.yaml");
const gitleaks = read(".github/gitleaks.toml");
const gitleaksIgnore = read(".github/gitleaksignore");
const dependabot = read(".github/dependabot.yml");
const workspace = read("pnpm-workspace.yaml");
const lockfile = read("pnpm-lock.yaml");

/** The steps of one job, each from its `- name:` to the next. */
function steps(job: string) {
  const from = workflow.indexOf(`\n  ${job}:\n`);
  const next = workflow.slice(from + 1).search(/\n {2}[\w-]+:\n/u);
  const body = workflow.slice(from, next === -1 ? undefined : from + 1 + next);
  return body.split("\n      - name: ").slice(1);
}

describe("the security scans workflow", () => {
  it("runs on pull requests to main, pushes to main, every week, by hand and on a release", () => {
    const on = workflow.slice(
      workflow.indexOf("\non:"),
      workflow.indexOf("\nconcurrency:")
    );
    expect(on).toMatch(/pull_request:\n {4}branches:\n {6}- main/u);
    expect(on).toMatch(/push:\n {4}branches:\n {6}- main/u);
    expect(on).toContain("schedule:");
    expect(on).toContain("workflow_dispatch:");
    expect(on).toMatch(/release:\n {4}types:\n {6}- published/u);
    expect(on).not.toContain("pull_request_target");
  });

  it("reads and never writes, but for the one job that attaches an SBOM to a release", () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/mu);
    expect(workflow.match(/contents: write/gu)).toHaveLength(1);
    const release = workflow.slice(workflow.indexOf("\n  release-sbom:"));
    expect(release).toContain("contents: write");
    expect(release).toContain("if: ${{ github.event_name == 'release' }}");
    expect(workflow).not.toMatch(/secrets\./u);
    expect(workflow).toContain("persist-credentials: false");
  });

  it("runs pinned scanners, checked against their published SHA-256", () => {
    expect(workflow).toMatch(
      /GITLEAKS_VERSION: \d+\.\d+\.\d+\n {2}GITLEAKS_SHA256: [0-9a-f]{64}\n/u
    );
    expect(workflow).toMatch(
      /TRIVY_VERSION: \d+\.\d+\.\d+\n {2}TRIVY_SHA256: [0-9a-f]{64}\n/u
    );
    expect(workflow).toContain(
      'echo "$3  $RUNNER_TEMP/$1.tar.gz" | sha256sum -c -'
    );
    expect(workflow).not.toMatch(/uses: (?:gitleaks|aquasecurity)\//u);
  });

  it("scans every commit a change adds, and the tree it leaves, with findings redacted", () => {
    expect(workflow).toContain('pull_request) range="$BASE..$HEAD"');
    expect(workflow).toContain('else range="$BEFORE..$AFTER"; fi');
    expect(workflow).toContain('*) range="--all"');
    expect(workflow).toContain("fetch-depth: 0");
    // A command that goes on past a line's end is one command.
    const scans =
      workflow
        .replaceAll(/\\\n\s*/gu, " ")
        .match(/gitleaks (?:git|dir) \.[^\n]*/gu) ?? [];
    expect(scans).toHaveLength(2);
    for (const scan of scans) {
      expect(scan).toContain("--config .github/gitleaks.toml");
      expect(scan).toContain("--redact=100");
    }
    expect(scans[0]).toContain("--gitleaks-ignore-path .github/gitleaksignore");
  });

  it("runs every scan whatever the one before found", () => {
    const job = steps("scans");
    const install = job.findIndex((step) =>
      step.startsWith("Install gitleaks and Trivy")
    );
    expect(install).toBeGreaterThan(-1);
    for (const step of job.slice(install + 1)) {
      expect(step).toMatch(/if: \$\{\{ !cancelled\(\)/u);
    }
  });

  it("checks the licences of what is installed and keeps an SBOM of what ships", () => {
    expect(workflow).toContain("run: pnpm check:licences");
    expect(workflow).toContain(
      "pnpm sbom --sbom-format cyclonedx --sbom-type application"
    );
    expect(workflow).toContain("--prod --out");
    expect(workflow).toContain("trivy fs --config .github/trivy.yaml .");
  });
});

// Semgrep (decision EV12): the open-source engine by its image's digest, the rules at one commit,
// fetched at scan time and never kept here, no network while it reads, planted code caught first.
describe("the code scan", () => {
  const scan = read(".github/semgrep/scan.sh");
  it("runs the engine by digest and the rules at one commit, checked", () => {
    expect(workflow).toMatch(
      /^ {2}SEMGREP_IMAGE: semgrep\/semgrep:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/mu
    );
    expect(workflow).toMatch(/^ {2}SEMGREP_RULES_COMMIT: [0-9a-f]{40}$/mu);
    expect(workflow).toContain(
      'test "$(git -C "$rules" rev-parse HEAD)" = "$SEMGREP_RULES_COMMIT"'
    );
  });

  it("lets nothing it reads leave, and reports nothing about us", () => {
    expect(scan).toContain("docker run --rm --network none");
    expect(scan).toContain("--metrics=off");
    expect(scan).toContain("--disable-version-check");
    expect(scan).toContain(":ro");
  });

  it("must catch planted unsafe code before its silence on ours counts, and then judges every finding", () => {
    const job = steps("scans");
    const planted = job.findIndex((step) =>
      step.startsWith("Semgrep catches planted unsafe code")
    );
    const ours = job.findIndex((step) =>
      step.startsWith("Semgrep over our code")
    );
    expect(planted).toBeGreaterThan(-1);
    expect(ours).toBeGreaterThan(planted);
    expect(job[planted]).toContain("semgrep-gate.ts planted");
    expect(job[ours]).toContain("semgrep-gate.ts check");
  });

  it("keeps the rules out of this repository, and names only rule files", () => {
    const listed = read(".github/semgrep/rules.txt")
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(listed.length).toBeGreaterThan(50);
    for (const file of listed) {
      expect(file).toMatch(
        /^(?:javascript|typescript|yaml\/github-actions|dockerfile|bash|html)\/[\w/.-]+\.yaml$/u
      );
    }
  });

  it("runs the offline injection suite after the install, as one of the scans", () => {
    const job = steps("scans");
    const suite = job.find((step) =>
      step.startsWith("The injection suite, offline")
    );
    expect(suite).toContain(
      "pnpm exec vitest run evals/attacks evals/provenance"
    );
    expect(suite).toMatch(/steps\.install\.outcome == 'success'/u);
  });
});

describe("the scanners' own configuration", () => {
  it("fails Trivy on a high or critical finding with a fix, and nothing else switches it off", () => {
    expect(trivy).toMatch(/^exit-code: 1$/mu);
    expect(trivy).toMatch(/^severity:\n {2}- HIGH\n {2}- CRITICAL\n/mu);
    expect(trivy).toMatch(/^ {2}ignore-unfixed: true$/mu);
    expect(trivy).toMatch(/^ignorefile: \.github\/trivyignore\.yaml$/mu);
    expect(trivy).toMatch(/scanners:\n {4}- vuln\n {4}- misconfig\n/u);
    expect(trivy).toMatch(/^ {2}disable-telemetry: true$/mu);
  });

  // With none excepted the list is written empty, as `vulnerabilities: []`, and holds nothing (as
  // DU9 has the overrides test do): anything else in it must be entries in the shape below, so a
  // block this cannot read fails rather than passing as empty (decision FC12).
  it("lets every vulnerability exception lapse, and names its exact packages and why", () => {
    expect(trivyIgnore).toMatch(/^vulnerabilities:/mu);
    const [vulnerabilities, misconfigurations] = trivyIgnore
      .slice(trivyIgnore.indexOf("\nvulnerabilities:"))
      .split("\nmisconfigurations:");
    const entries = (vulnerabilities ?? "").split("\n  - id: ").slice(1);
    expect(
      entries.length > 0 ||
        (vulnerabilities ?? "").trim() === "vulnerabilities: []"
    ).toBe(true);
    for (const entry of entries) {
      expect(entry).toMatch(
        /^ {4}purls:\n(?: {6}- "pkg:npm\/[^"@]+@[^"]+"\n)+/mu
      );
      expect(entry).toMatch(/^ {4}statement: "[^"]{20,}"$/mu);
      expect(entry).toMatch(/^ {4}expired_at: \d{4}-\d{2}-\d{2}$/mu);
    }
    for (const entry of (misconfigurations ?? "")
      .split("\n  - id: ")
      .slice(1)) {
      expect(entry).toMatch(/^ {4}paths:\n/mu);
      expect(entry).toMatch(/^ {4}statement: "[^"]{20,}"$/mu);
    }
  });

  // gitleaks skips a file a top-level allowlist's paths name before it reads a line, whatever
  // condition that allowlist sets: a planted key in a test file showed it. So a path names one
  // file or one folder of public vectors, and never a kind of file.
  it("keeps gitleaks' own rules, and lets no path skip a test, a script or the code", () => {
    expect(gitleaks).toMatch(/^\[extend\]\nuseDefault = true$/mu);
    const allowlists = gitleaks.split("\n[[allowlists]]\n").slice(1);
    expect(allowlists.length).toBeGreaterThan(0);
    const paths: RegExp[] = [];
    for (const allowlist of allowlists) {
      expect(allowlist).toMatch(/^description = "[^"]{20,}"$/mu);
      expect(allowlist).not.toContain("condition");
      const listed = /^paths = \[([^\]]*)\]/mu.exec(allowlist)?.[1] ?? "";
      for (const [, pattern] of listed.matchAll(/'''([^']+)'''/gu)) {
        paths.push(new RegExp(pattern ?? "", "u"));
      }
    }
    expect(paths.length).toBeGreaterThan(0);
    for (const file of [
      "tests/planted/leak.test.ts",
      "core/safety/tests/key.test.ts",
      "adapters/channel/linq-imessage/contract.test.ts",
      "scripts/e2e-work.ts",
      "core/turn/triage.ts",
      ".env.local",
      "compose/tests/production.test.ts",
    ]) {
      expect(paths.filter((path) => path.test(file))).toEqual([]);
    }
  });

  it("ignores only findings in history, never the tree", () => {
    // The file the scan is pointed at is there, and its own words still keep today's tree out.
    expect(existsSync(new URL(".github/gitleaksignore", root))).toBe(true);
    const comment = gitleaksIgnore
      .split("\n")
      .filter((line) => line.startsWith("#"))
      .join(" ");
    expect(comment).toContain("Nothing in today's tree may be listed here");
    const fingerprints = gitleaksIgnore
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"));
    // None today: the history holds no finding. Any added is a fingerprint of a commit, never a path.
    for (const fingerprint of fingerprints) {
      expect(fingerprint).toMatch(/^[0-9a-f]{40}:[^:]+:[\w-]+:\d+$/u);
    }
  });
});

describe("Dependabot", () => {
  it("updates npm and the actions once a month, grouped, and leaves eve's pin alone", () => {
    for (const ecosystem of ["npm", "github-actions"]) {
      expect(dependabot).toContain(
        `- package-ecosystem: ${ecosystem}\n    directory: /`
      );
    }
    expect(dependabot.match(/interval: monthly/gu)).toHaveLength(2);
    expect(dependabot.match(/groups:/gu)).toHaveLength(2);
    expect(dependabot).toMatch(/- dependency-name: eve\n/u);
  });

  it("never offers a release younger than pnpm accepts", () => {
    const minutes = Number(/^minimumReleaseAge: (\d+)$/mu.exec(workspace)?.[1]);
    expect(minutes).toBeGreaterThan(0);
    const days = [...dependabot.matchAll(/default-days: (\d+)/gu)].map(
      ([, value]) => Number(value)
    );
    expect(days).toHaveLength(2);
    for (const value of days) expect(value * 24 * 60).toBeGreaterThan(minutes);
  });
});

/**
 * The lines of one top-level YAML mapping, blank ones left out: from its key to the next top-level
 * key, so a comment at the left edge inside it stays in it, and comments that open the next key do
 * not. None when the file has no such key.
 */
function topLevel(text: string, key: string) {
  const heading = `\n${key}:\n`;
  const from = text.indexOf(heading);
  if (from === -1) return [];
  const rest = text.slice(from + heading.length).split("\n");
  const end = rest.findIndex((line) => /^[^\s#]/u.test(line));
  const lines = end === -1 ? rest : rest.slice(0, end);
  const last = lines.findLastIndex((line) => !/^(?:#.*)?$/u.test(line));
  return lines.slice(0, last + 1).filter((line) => line.trim() !== "");
}

describe("pnpm's overrides", () => {
  // An override forces a release its parent's own range refuses, so it says why just above, names
  // that parent's exact release, and comes out once the lockfile holds another (decision DU1). The
  // lockfile lists every override in effect, wherever it was set, so that is the list held to the
  // rule: one set anywhere but pnpm-workspace.yaml fails, and with none left there is nothing to hold.
  it("each say why and name a parent's exact release the lockfile still holds", () => {
    const locked = /^ {2}(['"]?)([^'"\s]+)\1: (['"]?)([^'"\s]+)\3$/u;
    const inEffect = topLevel(lockfile, "overrides").map((line) => {
      expect(line).toMatch(locked);
      const entry = locked.exec(line);
      return `${entry?.[2] ?? ""} ${entry?.[4] ?? ""}`;
    });
    const block = topLevel(workspace, "overrides");
    for (const line of block) expect(line).toMatch(/^ {2}(?:# \S|")/u);
    const entries = block.flatMap((line, at) => {
      const entry = /^ {2}"([^"]+)": "([^"]+)"$/u.exec(line);
      return entry
        ? [{ at, selector: entry[1] ?? "", version: entry[2] ?? "" }]
        : [];
    });
    expect(
      entries
        .map(({ selector, version }) => `${selector} ${version}`)
        .toSorted()
    ).toEqual(inEffect.toSorted());
    for (const { at, selector, version } of entries) {
      expect(block[at - 1]).toMatch(/^ {2}# \S/u);
      expect(version).toMatch(/^\d+\.\d+\.\d+$/u);
      // An exact release, a prerelease's too (eve's `1.0.0-rc.8`, decision CI17), never a range.
      const parent =
        /^(@?[^@>]+@\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)>@?[^@>]+$/u.exec(
          selector
        )?.[1] ?? "";
      expect(parent).not.toBe("");
      const key = parent.startsWith("@") ? `'${parent}'` : parent;
      expect(lockfile).toContain(`\n  ${key}:\n`);
    }
  });
});

describe("Next.js", () => {
  const manifest = read("package.json");
  /** What `package.json` pins one package to. */
  const pinned = (name: string) =>
    new RegExp(`^ {4}"${name}": "([^"]+)",?$`, "mu").exec(manifest)?.[1] ?? "";
  /** The releases of one package the lockfile resolves, each once. */
  const resolved = (name: string) => {
    const key = name.startsWith("@") ? `'${name}` : name;
    const releases = [
      ...lockfile.matchAll(
        new RegExp(
          `^ {2}${key.replaceAll("/", "\\/")}@(\\d+\\.\\d+\\.\\d+)'?:$`,
          "gmu"
        )
      ),
    ].map(([, release]) => release ?? "");
    return [...new Set(releases)];
  };

  // Next.js announced a security release for 2026-12-15 fixed on 16.5.x alone, so the app stands
  // on 16.5 ahead of it (decision NXU1); `@next/env` is pinned beside it and moves with it.
  it("is pinned exactly, on 16.5 or later, with `@next/env` at the same release", () => {
    const next = pinned("next");
    expect(next).toMatch(/^\d+\.\d+\.\d+$/u);
    const [major = 0, minor = 0] = next.split(".").map(Number);
    expect(major * 1000 + minor).toBeGreaterThanOrEqual(16_005);
    expect(pinned("@next/env")).toBe(next);
    expect(resolved("next")).toEqual([next]);
    expect(resolved("@next/env")).toEqual([next]);
  });

  // Next's optional `sharp` and the app's own pin resolve to one copy, not two sets of native
  // binaries (NXU2).
  it("shares the app's one `sharp`", () => {
    const sharp = pinned("sharp");
    expect(sharp).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(resolved("sharp")).toEqual([sharp]);
  });
});
