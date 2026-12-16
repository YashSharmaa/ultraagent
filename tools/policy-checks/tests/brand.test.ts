import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { brandAllowlist } from "@tools/policy-checks/brand-allowlist.ts";
import {
  brandFailures,
  mitNoticeProblems,
  scanBrand,
} from "@tools/policy-checks/brand.ts";

const roots: string[] = [];
const notice = "licenses/template-MIT.txt";
const license = readFileSync(notice, "utf8");

/** The template's old name and its spellings, built here so this file does not carry them. */
const tail = ["inst", "inct"].join("");
const Tail = `I${tail.slice(1)}`;
const old = `Open${Tail}`;

function project(files: Readonly<Record<string, string>>) {
  const root = mkdtempSync(join(tmpdir(), "brand-"));
  roots.push(root);
  const withLicense = { [notice]: license, ...files };
  for (const [path, content] of Object.entries(withLicense)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function run(root: string) {
  return spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "scripts/check-brand.ts",
      "--root",
      root,
      "--no-allowlist",
    ],
    { encoding: "utf8" }
  );
}

function failuresIn(
  files: Readonly<Record<string, string>>,
  allowlist: Parameters<typeof scanBrand>[0]["allowlist"] = []
) {
  return brandFailures(scanBrand({ root: project(files), allowlist }));
}

describe("the brand check", () => {
  it.each([
    [old, `title: "${old}"`],
    [`open-${tail}`, `issuer: "open-${tail}"`],
    [`open_${tail}`, `POSTGRES_DB: open_${tail}`],
    [`open${tail}`, `/contacts/open${tail}.vcf`],
    ["spaced", `Open ${Tail} is great`],
    ["upper case", `OPEN${tail.toUpperCase()}_KEY`],
  ])("catches %s", (_name, line) => {
    const failures = failuresIn({ "app/layout.tsx": line });
    expect(failures.join("\n")).toContain("app/layout.tsx:1");
  });

  it("catches the old name in a file or folder name", () => {
    const failures = failuresIn({
      [`app/contacts/open${tail}.vcf/route.ts`]: "export const clean = 1;",
    });
    expect(failures.join("\n")).toContain("the file's own name");
  });

  it("scans every kind of text file", () => {
    for (const path of [
      "README.md",
      "public/manifest.json",
      "agent/instructions.md",
      ".env.example",
    ]) {
      expect(failuresIn({ [path]: old }).join("\n")).toContain(path);
    }
  });

  // PQ4: a test that holds the old name keeps it alive, so test code is checked too.
  it("catches the old name in tests too", () => {
    const failures = failuresIn({
      "tests/a.ts": `const service = "open-${tail}-test";`,
      "app/a.test.ts": old,
      "app/_tests/b.ts": old,
      "scripts/lib/tests/c.test.ts": `join(root, "${old}")`,
    }).join("\n");
    for (const file of [
      "tests/a.ts",
      "app/a.test.ts",
      "app/_tests/b.ts",
      "scripts/lib/tests/c.test.ts",
    ]) {
      expect(failures).toContain(`${file}:1 hard-codes the old product name`);
    }
  });

  it("leaves the lockfile, generated files, legal text and its own fixtures alone", () => {
    expect(
      failuresIn({
        "pnpm-lock.yaml": old,
        "next-env.d.ts": old,
        "THIRD_PARTY_NOTICES.md": old,
        "tools/policy-checks/tests/fixture.test.ts": old,
        "app/ok.ts": "export const clean = 1;",
      })
    ).toEqual([]);
  });

  // Exploit: a finding prints its line, and an env file line can hold a password.
  it("never reads a real env file, and does read the example", () => {
    const secret = `postgres://user:hunter2@host/open_${tail}`;
    const failures = failuresIn({
      ".env.local": `DATABASE_URL=${secret}`,
      ".env.production": `DATABASE_URL=${secret}`,
      "app/.env": `DATABASE_URL=${secret}`,
      "app/ok.ts": "export const clean = 1;",
    });
    expect(failures).toEqual([]);
    expect(
      failuresIn({ ".env.example": `DATABASE_URL=open_${tail}` }).join("\n")
    ).toContain(".env.example:1");
  });

  it("allows only the listed line, not the whole file", () => {
    const allowlist = [
      {
        file: "compose.yaml",
        lines: [`POSTGRES_DB: open_${tail}`],
        reason: "Later.",
      },
    ];
    expect(
      failuresIn({ "compose.yaml": `POSTGRES_DB: open_${tail}` }, allowlist)
    ).toEqual([]);
    expect(
      failuresIn(
        { "compose.yaml": `POSTGRES_DB: open_${tail}\nname: ${old}` },
        allowlist
      ).join("\n")
    ).toContain("compose.yaml:2");
  });

  it("fails on an allowance that matches nothing, so the list shrinks", () => {
    expect(
      failuresIn({ "compose.yaml": "POSTGRES_DB: agent" }, [
        { file: "compose.yaml", lines: [`open_${tail}`], reason: "Later." },
      ])
    ).toEqual([
      `Allowlist entry matched nothing, delete it: compose.yaml: "open_${tail}"`,
    ]);
  });

  it.each([
    "MIT License",
    "Copyright (c) 2026 Merit Systems, Inc.",
    "Permission is hereby granted, free of charge",
    'THE SOFTWARE IS PROVIDED "AS IS"',
  ])("fails if the template notice loses %j", (text) => {
    const failures = failuresIn({ [notice]: license.replace(text, "") });
    expect(failures.join("\n")).toContain(`${notice} no longer contains`);
  });

  it("fails if the template notice disappears", () => {
    const root = project({ "app/ok.ts": "export const clean = 1;" });
    rmSync(join(root, notice));
    expect(brandFailures(scanBrand({ root, allowlist: [] }))).toEqual([
      `${notice} is missing.`,
    ]);
  });

  // Decision VS3: the name on every visual comes from product.name, so a rename reaches them all.
  describe("today's name, spelled in code", () => {
    const config =
      'export default { product: { name: "Zephyr", agentHandle: "zephyr" } };';

    it.each([
      ["a string", 'const mark = "Zephyr";'],
      ["a template", "const mark = `Zephyr`;"],
      ["a page's text", "<footer>Zephyr</footer>"],
      ["a made-by mark", 'const line = "Made by Zephyr, an AI agent";'],
      ["a made-with-AI mark", "caption: `made with AI by Zephyr`,"],
      ["the saved name", 'const saved = "Zephyr (AI)";'],
      [
        "a copy default that opens with the name",
        'chip: copyTextSchema.default("Zephyr paused · only you see what you type"),',
      ],
      [
        "a notice that opens with it",
        'const daily = "Zephyr here, your AI agent.";',
      ],
      [
        "the name in a sentence",
        'gone: "This page has gone. Ask Zephyr for a new one.",',
      ],
    ])("catches %s", (_name, line) => {
      const failures = failuresIn({
        "config/control-plane.ts": config,
        "core/cards/mark.ts": line,
      });
      expect(failures.join("\n")).toContain(
        "core/cards/mark.ts:1 spells the product name instead of reading product.name from config"
      );
    });

    it("leaves config itself, a read of it, the plain word and prose alone", () => {
      expect(
        failuresIn({
          "config/control-plane.ts": config,
          "core/cards/mark.ts": "const mark = plane.product.name;",
          "agent/a.ts": 'const role = "zephyr";',
          "agent/b.ts":
            'const line = "{{name}} paused · only you see what you type";',
          "agent/c.ts":
            'const note = "the Zephyr Registry and Link\'s Zephyr payments";',
          "README.md": "Zephyr is the product.",
        })
      ).toEqual([]);
    });

    // A prompt seed is words a model reads: the name in it is {{product.name}}, filled from config.
    it("catches the name anywhere in a prompt seed, and leaves its slot alone", () => {
      const failures = failuresIn({
        "config/control-plane.ts": config,
        "config/prompts/note/hello.md":
          "---\n{}\n---\nYou are Zephyr, an assistant.",
        "config/prompts/note/slot.md":
          "---\n{}\n---\nYou are {{product.name}}.",
      });
      expect(failures).toEqual([
        "config/prompts/note/hello.md:4 spells the product name instead of reading product.name from config: You are Zephyr, an assistant.",
      ]);
    });

    it("lets a test pin the words a person sees, with today's name filled in", () => {
      expect(
        failuresIn({
          "config/control-plane.ts": config,
          "tests/mark.test.ts": 'expect(saved).toBe("Zephyr (AI)");',
          "agent/_tests/notice.ts":
            'const daily = "Zephyr here, your AI agent.";',
        })
      ).toEqual([]);
    });

    // The whole repository is read, as the vendor-string scan reads its three folders (B2Y2):
    // under a second alone, past the 5 s default with four files at once on four cores (the
    // Linux run of BG-3, decision EV16), so it has the time its reading needs.
    it("passes on this repository", () => {
      expect(
        brandFailures(scanBrand({ root: process.cwd(), allowlist: [] }))
      ).toEqual([]);
    }, 30_000);
  });

  it("allows nothing beyond the licence and the third-party notices, which are legal text", () => {
    expect(brandAllowlist).toEqual([]);
  });

  it("still keeps what the licence has to say", () => {
    expect(mitNoticeProblems(process.cwd())).toEqual([]);
    expect(readFileSync("THIRD_PARTY_NOTICES.md", "utf8")).toContain(
      "MIT License"
    );
  });

  it("passes on this repository", () => {
    const report = scanBrand({
      root: process.cwd(),
      allowlist: brandAllowlist,
    });
    expect(brandFailures(report)).toEqual([]);
    expect(report.filesScanned).toBeGreaterThan(100);
  });

  it("exits non-zero from the command line", () => {
    expect(
      run(project({ "app/ok.ts": "export const clean = 1;" })).status
    ).toBe(0);
    const dirty = run(project({ "app/bad.ts": old }));
    expect(dirty.status).toBe(1);
    expect(dirty.stderr).toContain("app/bad.ts:1");
  });
});
