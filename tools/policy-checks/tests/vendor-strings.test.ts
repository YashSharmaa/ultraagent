import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { vendorStringAllowlist } from "@tools/policy-checks/vendor-strings-allowlist.ts";
import {
  scanVendorStrings,
  vendorStringFailures,
} from "@tools/policy-checks/vendor-strings.ts";

const roots: string[] = [];

function project(files: Readonly<Record<string, string>>) {
  const root = mkdtempSync(join(tmpdir(), "vendor-strings-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function failuresIn(
  files: Readonly<Record<string, string>>,
  allowlist: Parameters<typeof scanVendorStrings>[0]["allowlist"] = []
) {
  return vendorStringFailures(
    scanVendorStrings({
      root: project(files),
      roots: ["core", "agent"],
      allowlist,
    })
  );
}

function runCli(root: string) {
  return spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "scripts/check-vendor-strings.ts",
      "--root",
      root,
      "--no-allowlist",
    ],
    { encoding: "utf8" }
  );
}

describe("the vendor string check", () => {
  it.each([
    ["an OpenAI model", 'const model = "gpt-6.1-terra";', "gpt-6.1-terra"],
    ["a transcription model", 'route("gpt-transcribe")', "gpt-transcribe"],
    ["an Anthropic model", 'model: "claude-opus-5-5",', "claude-opus-5-5"],
    [
      "a Bedrock id",
      '"anthropic.claude-opus-5-5"',
      "anthropic.claude-opus-5-5",
    ],
    ["a Gemini model", '"gemini-3.5-flash"', "gemini-3.5-flash"],
    ["the OpenAI host", 'fetch("https://api.openai.com/v1")', "api.openai.com"],
    ["a regional OpenAI host", '"eu.api.openai.com"', "eu.api.openai.com"],
    ["Azure OpenAI", '"my.openai.azure.com"', "my.openai.azure.com"],
    ["the Telegram host", '"api.telegram.org"', "api.telegram.org"],
    ["Linq", '"https://api.linqapp.com"', "api.linqapp.com"],
    ["Kernel", '"https://api.onkernel.com"', "api.onkernel.com"],
    ["Brave", '"api.search.brave.com"', "api.search.brave.com"],
    ["Jina", '"r.jina.ai"', "r.jina.ai"],
    ["Google APIs", '"gmail.googleapis.com"', "gmail.googleapis.com"],
    ["Vercel", '"my-app.vercel.app"', "my-app.vercel.app"],
    [
      "any web address",
      '"https://somewhere.example/x"',
      "https://somewhere.example",
    ],
  ])("catches %s", (_name, line, expected) => {
    const failures = failuresIn({
      "core/a.ts": line,
      "agent/b.ts": "export const clean = 1;",
    });
    expect(failures.join("\n")).toContain(expected);
  });

  it("scans every text file kind, not only code", () => {
    const failures = failuresIn({
      "core/a.ts": "export const clean = 1;",
      "agent/instructions.md": "Use gpt-6-luna for this.",
    });
    expect(failures.join("\n")).toContain("agent/instructions.md:1");
  });

  it("does not trip on ordinary words", () => {
    expect(
      failuresIn({
        "core/a.ts": 'export const note = "the agent replies; gpt is a word";',
        "agent/b.md": "Kernel of truth. Claude Monet. Gemini is a sign.",
      })
    ).toEqual([]);
  });

  it("ignores test files, which may name vendors", () => {
    expect(
      failuresIn({
        "core/a.ts": "export const clean = 1;",
        "core/a.test.ts": '"gpt-6-luna"',
        "agent/b.ts": "export const clean = 1;",
        "agent/lib/tests/c.test.ts": '"api.openai.com"',
      })
    ).toEqual([]);
  });

  // Anti-vacuity: a check that looked at nothing must not pass.
  it("fails when a whole root scans zero files", () => {
    expect(failuresIn({ "agent/b.ts": "export const clean = 1;" })).toEqual([
      "Scanned zero files under core/. The check is blind.",
    ]);
  });

  it("does not count test files towards the scan", () => {
    expect(
      failuresIn({
        "core/a.test.ts": "x",
        "agent/b.ts": "export const clean = 1;",
      })
    ).toEqual(["Scanned zero files under core/. The check is blind."]);
  });

  it("allows only the exact string in the exact file", () => {
    const allowlist = [
      { file: "agent/b.ts", match: "gpt-6-luna", reason: "Going away." },
    ];
    expect(
      failuresIn(
        {
          "core/a.ts": "export const clean = 1;",
          "agent/b.ts": '"gpt-6-luna"',
        },
        allowlist
      )
    ).toEqual([]);
    expect(
      failuresIn(
        {
          "core/a.ts": '"gpt-6-luna"',
          "agent/b.ts": '"gpt-6-luna"',
        },
        allowlist
      ).join("\n")
    ).toContain("core/a.ts:1");
    expect(
      failuresIn(
        {
          "core/a.ts": "export const clean = 1;",
          "agent/b.ts": '"gpt-6-luna" and "gpt-6.1-sol"',
        },
        allowlist
      ).join("\n")
    ).toContain("gpt-6.1-sol");
  });

  it("fails on an allowlist entry that no longer matches, so the list shrinks", () => {
    expect(
      failuresIn(
        {
          "core/a.ts": "export const clean = 1;",
          "agent/b.ts": "export const clean = 1;",
        },
        [{ file: "agent/b.ts", match: "gpt-6-luna", reason: "Stale." }]
      )
    ).toEqual([
      'Allowlist entry for "gpt-6-luna" in agent/b.ts matched nothing. Delete it.',
    ]);
  });

  // The whole of core, agent and db is read, about 24 MB in 1,300 files with every migration's
  // snapshot, which takes 2.5 s alone. In the full check's parallel run it went past the 5 s
  // default in three of four runs, so it has the time its reading needs (decision B2Y2).
  it("passes on this repository", () => {
    const report = scanVendorStrings({
      root: process.cwd(),
      roots: ["core", "agent", "db", "config/prompts"],
      allowlist: vendorStringAllowlist,
    });
    expect(vendorStringFailures(report)).toEqual([]);
    expect(report.filesByRoot["config/prompts"]).toBeGreaterThan(0);
    expect(report.filesByRoot.core).toBeGreaterThan(5);
    expect(report.filesByRoot.agent).toBeGreaterThan(50);
    expect(report.filesByRoot.db).toBeGreaterThan(5);
  }, 30_000);

  it("exits non-zero from the command line on a finding and on zero files", () => {
    // The command line also reads the prompt registry's seeds, so a fixture has one (batch 0).
    const seed = { "config/prompts/question/a.md": "Is it so?" };
    const clean = project({
      "core/a.ts": "export const clean = 1;",
      "agent/b.ts": "export const clean = 1;",
      "db/c.ts": "export const clean = 1;",
      ...seed,
    });
    expect(runCli(clean).status).toBe(0);

    // A vendor's model named in a prompt's words is as much a finding as one in code.
    const inAPrompt = runCli(
      project({
        "core/a.ts": "export const clean = 1;",
        "agent/b.ts": "export const clean = 1;",
        "db/c.ts": "export const clean = 1;",
        "config/prompts/question/a.md": 'You run on "gpt-6-luna".',
      })
    );
    expect(inAPrompt.status).toBe(1);
    expect(inAPrompt.stderr).toContain("config/prompts/question/a.md");

    // A vendor reached from the database layer hides from every import rule.
    const fromTheDatabase = runCli(
      project({
        "core/a.ts": "export const clean = 1;",
        "agent/b.ts": "export const clean = 1;",
        "db/c.ts": '"https://api.linqapp.com/api/partner/v3/messages"',
        ...seed,
      })
    );
    expect(fromTheDatabase.status).toBe(1);
    expect(fromTheDatabase.stderr).toContain("linqapp.com");

    const dirty = project({
      "core/a.ts": '"gpt-6-luna"',
      "agent/b.ts": "export const clean = 1;",
      "db/c.ts": "export const clean = 1;",
      ...seed,
    });
    const dirtyRun = runCli(dirty);
    expect(dirtyRun.status).toBe(1);
    expect(dirtyRun.stderr).toContain("gpt-6-luna");

    const empty = project({ "other/a.ts": "x" });
    const emptyRun = runCli(empty);
    expect(emptyRun.status).toBe(1);
    expect(emptyRun.stderr).toContain("Scanned zero files");
  });
});

describe("the wider net", () => {
  it.each([
    ["an embedding model", '"text-embedding-3-small"'],
    ["an image model", '"dall-e-3"'],
    ["a video model", '"sora-2"'],
    ["a speech model", '"tts-1"'],
    ["a moderation model", '"omni-moderation-latest"'],
    ["a short reasoning model", '"o3"'],
    ["a coding model", '"codex-mini-latest"'],
    ["a model in capitals", '"GPT-6-LUNA"'],
    ["a host in capitals", '"HTTPS://API.OPENAI.COM/v1"'],
    ["a split model name", '"gpt-" + "6-luna"'],
    ["a bare vendor host", '"openai.com"'],
    ["a payments host", '"api.stripe.com"'],
    ["another model host", '"api.groq.com"'],
    ["another model host", '"api.mistral.ai"'],
    ["another model host", '"api.x.ai"'],
    ["a messaging host", '"api.twilio.com"'],
    ["a booking host", '"api.duffel.com"'],
    ["a websocket", '"wss://example.com/socket"'],
    ["an address with no scheme", '"//cdn.example.com/x"'],
    ["a vendor's name as a value", 'provider: "exa"'],
  ])("catches %s", (_name, text) => {
    expect(
      failuresIn({
        "core/a.ts": `export const value = ${text};\n`,
        "agent/a.ts": "export const ok = 1;\n",
      }).length
    ).toBeGreaterThan(0);
  });

  it.each([
    ["a build-looking folder inside a layer", "core/dist/a.ts"],
    ["a folder called .next inside a layer", "core/.next/a.ts"],
    ["a helper in a tests folder", "agent/lib/tests/helper.ts"],
  ])("does not skip %s", (_name, file) => {
    expect(
      failuresIn({
        [file]: 'export const model = "gpt-6-luna";\n',
        "core/ok.ts": "export const ok = 1;\n",
        "agent/ok.ts": "export const ok = 1;\n",
      }).length
    ).toBeGreaterThan(0);
  });

  it("still leaves real test files alone", () => {
    expect(
      failuresIn({
        "core/a.test.ts": 'export const model = "gpt-6-luna";\n',
        "core/ok.ts": "export const ok = 1;\n",
        "agent/ok.ts": "export const ok = 1;\n",
      })
    ).toEqual([]);
  });
});
