export default {
  ignorePatterns: [
    "tools/oxlint/anti-slop/**",
    // Anthropic's apply_theme.js (anthropics/skills 1780c5e), byte for byte, for the code machine (SBX2).
    "deploy/sandbox-image/office/scripts/apply_theme.js",
    // The apps catalogue's snapshot, written whole by `pnpm apps:catalogue` (the apps plan 3.2;
    // DCAT2). catalogue/files.ts is generated already formatted and needs no ignore.
    "adapters/apps/composio/catalogue/*.json",
    // The answer golden's records, written whole by `ANSWER_GOLDEN_RECORD=1 pnpm test:answer-golden`
    // and compared byte for byte (plan A, M0; decision AGL1).
    "tests/agent/orchestration/answer-golden/golden/*.json",
    // The prompt registry's seeds: model-facing words byte for byte, under a JSON front matter a
    // Markdown formatter reads as YAML and rewrites into something JSON is not (decision PRG4).
    "config/prompts/**/*.md",
  ],
  printWidth: 80,
  semi: true,
  singleQuote: false,
  sortPackageJson: false,
  sortTailwindcss: { stylesheet: "./app/globals.css" },
  tabWidth: 2,
  trailingComma: "es5",
  overrides: [
    {
      files: ["*.jsonc"],
      options: { trailingComma: "none" },
    },
  ],
};
