import type { KnipConfig } from "knip";

export default {
  entry: [
    "agent/channels/**/*.ts",
    "agent/hooks/**/*.ts",
    "agent/instructions/**/*.ts",
    "agent/instrumentation/**/*.ts",
    "agent/memory/**/*.ts",
    "agent/subagents/**/*.ts",
    "agent/schedules/**/*.ts",
    "agent/tools/**/*.ts",
    // drizzle-kit's config, `db/drizzle.config.ts`, is an entry knip takes from the `db:*` scripts'
    // `--config` argument (knip 6.48, DEP9), with its Drizzle plugin off (below).
    // Drizzle consumes every table and relation exported by this schema barrel.
    "db/schema/index.ts",
    // Knip's eve plugin names `evals/evals.config.ts` itself (knip 6.48, decision DEP9).
    "evals/**/*.eval.ts",
    // Loaded with --import by the end-to-end script, into the server it starts.
    "scripts/simulator/net-log.mjs",
    // Loaded with `tsx --import` by e2e-workspace, into the research fixture maker it runs (SXR3I-88).
    "scripts/lib/workspace/tree-packages.ts",
    // Each real-stack lane, which package.json starts through the gate lock's wrapper
    // (`scripts/gate-lock.ts lane -- tsx <lane>`, decision B2T1); knip reads no command after `--`.
    "scripts/e2e-*.ts",
    // The speed lane's sentinel draw, run by hand once a round with a live allowance (HNB4).
    "scripts/speed-sentinel-draw.ts",
    // Run by `scripts/deploy.sh`, in a stock container, once.
    "scripts/deployment-keys.mjs",
    // Run by deploy/au-host/server.sh inside the release's image on the host (AH17).
    "deploy/au-host/derive.ts",
    "deploy/au-host/env-layer.ts",
    // Run by `host.sh code-proof` inside the release's image on the host (AH29).
    "deploy/au-host/code-proof.ts",
    // The browser service's process, started by compose.yaml (decision BW15).
    "scripts/browser-service.ts",
    // Run by e2e-documents' form scenario in a child process, with the server's database and keys.
    "scripts/lib/seed-vault-details.ts",
    // Run by e2e-portal in a child process with the server's keys, for a founder's team pass.
    "scripts/lib/portal-pass.ts",
    // Run by e2e-portal in a child process with the server's keys, for a lead's own link (WLA14).
    "scripts/lib/lead-invite.ts",
    // The files-and-media round's lanes, each run in a child process by `e2e-files-media`, and B5's
    // final gate, run by hand with the founders' go-ahead to spend (decision MFI7). Two of them,
    // `sound/run.ts` and `vendor-items/run.ts`, are hand-run lanes of their own (SNX4, DVC1).
    "scripts/lib/scenarios/*/run.ts",
    // The backtest's selector, loaded by `pnpm affected:backtest` through `--selector` (AFG34).
    "scripts/lib/affected/backtest-selector.ts",
    "scripts/lib/scenarios/b5/live.ts",
    // People messaging's made-GIF lane, run alone on an image tag of its own (PXG7).
    "scripts/lib/scenarios/people/gifs.ts",
    // The screen's unit-level replay of browser readings, run by hand with a live budget (the
    // browser plan's step 1; BW82).
    "scripts/browser-screen-pages.ts",
    // The landing page's script, loaded by site/src/index.html after the build strips its types (FCW11).
    "site/src/site.ts",
    // The mascot's studio page, served by `pnpm site:render` with its types stripped (LND3).
    "site/src/plush/studio.ts",
    "taze.config.ts",
    "tests/runtime/fixture/agent/**/*.ts",
    "tests/runtime/media-fixture/agent/**/*.ts",
    // Run by tests/fixtures/media/generate.sh, to rebuild the media tests' sample files.
    "tests/fixtures/media/generate-images.mjs",
    // Run by hand on macOS, to rebuild the video tests' sample files (decision AC3).
    "tests/fixtures/media/generate-video.mjs",
    "tests/runtime/fixture/evals/**/*.ts",
  ],
  // Knip's Drizzle plugin, since a release after 6.32.3 (6.48.0 here), follows
  // `drizzle-kit --config db/drizzle.config.ts` in the scripts and loads that file, which reads
  // `DATABASE_URL_UNPOOLED` through `db/env/migration.ts` and the env files: with none set, as in
  // CI's static part, the load fails and so does knip, and with one set knip would read the keys.
  // What the plugin would add, the schema barrel, is an entry above (DEP9).
  drizzle: false,
  // The oxlint jsPlugins in .oxlintrc.jsonc (eslint-plugin-react-hooks, eslint-plugin-turbo,
  // oxlint-tailwindcss) are read by knip itself since 6.33, so they are no longer listed (DEP9).
  ignoreDependencies: [
    // Imported through the owning Tailwind stylesheet rather than TypeScript.
    "shadcn",
    "tailwindcss",
    // A worker thread finds this by its path on disk, in adapters/media/local-media.
    "heic-convert",
  ],
  // What a host provides. See "What a host must have for media" in docs/architecture.md.
  // And the throwaway certificate `compose/tests/egress-socket.test.ts` makes, skipped with none.
  ignoreBinaries: [
    "ffmpeg",
    "ffprobe",
    "openssl",
    "podman",
    // OpenSSH's own `ssh-keygen`, which the second home's test makes a host key with (RBB2), is a
    // global binary knip 6.46 and later ignore by themselves (DEP9).
    // macOS's own text to speech, which the media lanes make their spoken fixtures with (MFI7).
    "say",
    // macOS's own picture converter, which the sound round's final gate makes its photos with (SNX4).
    "sips",
    // Our own models and the OCR baseline, on the machine that measures them (GU1, MX1, MX15).
    "llama-server",
    "tesseract",
    // The pinned Pillow the image skill's scripts are tested on (F94, CWS5), on the machine that
    // runs them.
    "uv",
  ],
  ignoreIssues: {
    // It spawns `pnpm telegram:poll` with the repository root as its cwd, and knip reads that
    // script's `--import ./shared/environment/load-env.ts` from this test's own folder (LEV1).
    // Its own imports are still checked by tsc, and a missing preload still fails from package.json.
    "scripts/telegram/tests/process.test.ts": ["unresolved"],
    // The same preload, handed to `tsx --import` in a child process that runs from the repository
    // root: knip 6.46.1 and 6.48.0 read that argument as an import of this script's own folder
    // (decision DEP9). Its own imports are still checked by tsc.
    "scripts/e2e-files-media.ts": ["unresolved"],
    // `#workflow-world`, the one subpath in `imports`: eve's `experimental.workflow.world` in
    // `agent/agent.ts` takes it as an import specifier in a string, which knip does not follow
    // (docs/architecture.md, "`#workflow-world` in `package.json`"), and `tests/agent/agent.test.ts`
    // holds that the agent names it. knip 6.46.1 and 6.48.0 report it unused (decision DEP9). Knip
    // checks no `exports` subpath here, since `includeSubpathExports` is off.
    "package.json": ["subpaths"],
    // The port contracts are the public boundary for adapters that later
    // workstreams build, so they are wider than today's callers. The composition
    // smoke test and `compose/tests/registry.test.ts` track what is still unbuilt.
    "core/ports/*.ts": ["exports", "types"],
    // The booking lifecycle's shapes are a boundary too: round 2b's market profiles and
    // appointments build on its site profiles, slots and helpers at these paths (R2X10).
    "core/bookings/**/*.ts": ["exports", "types"],
    // Shadcn registry primitives intentionally expose a reusable component
    // surface wider than these few pages consume.
    "web/components/ui/**/*.tsx": ["exports", "types"],
    // Market coverage (R2b, decision MKC4): built and tested, not yet wired. The registry, chains,
    // tools and doctor hooks that use these are integration requests that land after FR-1 and R2;
    // each entry goes as its request lands. The
    // R2 copies (core/bookings, core/pay-mandates) are swapped for R2's own files at merge.
    "core/{appointments,bookings,groceries,pay-mandates,rides,tickets}/**/*.ts":
      ["exports", "types"],
    "core/commerce/after-sale/**/*.ts": ["exports", "types"],
    "core/ports/booking/{appointments,groceries,on-demand,rides}.ts": [
      "exports",
      "types",
    ],
  },
  // Anthropic's apply_theme.js, byte for byte: it runs inside the code machine, on the image's own
  // Node packages (deploy/sandbox-image/node), and never in this app (SBX2).
  ignore: ["deploy/sandbox-image/office/scripts/apply_theme.js"],
  project: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
} satisfies KnipConfig;
