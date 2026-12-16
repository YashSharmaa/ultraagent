/**
 * Layered env loading (round 3b, W6; decisions WCF3 to WCF5): the bot gets its runtime wiring
 * from its own file and everything else from the main checkout's shared file, with its lines
 * winning; nobody else gets the wiring; the bot's file holds nothing else; the retired names are
 * dropped; and the shell wins over both. On real folders laid out as git lays out a main checkout
 * and its worktrees, with made-up values built at run time.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BotEnvFileError,
  botWiringNames,
  layerEnv,
  mainCheckoutOf,
  readLayers,
  sharedWiringHeld,
} from "./layers";
import { applyLayeredEnv, processEnvironment } from "./process";

const fake = (...parts: string[]) => ["made", "up", ...parts].join("-");
const sharedKey = fake("model", "key");
const sharedPod = fake("shared", "pod");
const botPod = fake("bot", "pod");
const botSecret = fake("bot", "secret");

/** The shared file: keys, and wiring and retired names that must never reach anyone from it. */
const sharedText = [
  `OPENAI_API_KEY=${sharedKey}`,
  `BRAVE_API_KEY=${fake("search")}`,
  `COMPUTE_POD_URL=http://127.0.0.1:47601/${sharedPod}`,
  `COMPUTE_POD_SECRET=${fake("shared", "secret")}`,
  "INTERNAL_SUBJECTS=telegram:1",
  "LLM_PROVIDER=openai",
  `OPENAI_MODEL=${fake("model")}`,
].join("\n");

const botText = [
  `COMPUTE_POD_URL=http://127.0.0.1:47602/${botPod}`,
  `COMPUTE_POD_SECRET=${botSecret}`,
  "INTERNAL_SUBJECTS=telegram:2",
].join("\n");

const root = mkdtempSync(
  path.join(processEnvironment().LOCAL_STATE_DIR ?? tmpdir(), "env-layers-")
);
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A main checkout, a builder worktree linked to its file, and the bot's own worktree. */
function layout(label: string) {
  const main = path.join(root, label, "main-checkout");
  const worktrees = path.join(root, label, ".worktrees");
  mkdirSync(path.join(main, ".git", "worktrees", "builder"), {
    recursive: true,
  });
  mkdirSync(path.join(main, ".git", "worktrees", "phone"), { recursive: true });
  writeFileSync(path.join(main, ".env.local"), sharedText);
  const builder = path.join(worktrees, "builder");
  const bot = path.join(worktrees, "phone");
  mkdirSync(builder, { recursive: true });
  mkdirSync(bot, { recursive: true });
  writeFileSync(
    path.join(builder, ".git"),
    `gitdir: ${path.join(main, ".git", "worktrees", "builder")}\n`
  );
  writeFileSync(
    path.join(bot, ".git"),
    `gitdir: ${path.join(main, ".git", "worktrees", "phone")}\n`
  );
  symlinkSync(
    path.relative(builder, path.join(main, ".env.local")),
    path.join(builder, ".env.local")
  );
  writeFileSync(path.join(bot, ".env.local"), botText);
  return { main, builder, bot };
}

describe("the loader gives the bot its runtime wiring and nobody else (WCF3)", () => {
  const places = layout("a");

  it("the bot: everything from the shared file, and its own wiring winning", () => {
    const layers = readLayers(places.bot);
    expect(layers.role).toBe("bot");
    const out = layerEnv(layers);
    expect(out.values.OPENAI_API_KEY).toBe(sharedKey);
    expect(out.values.COMPUTE_POD_URL).toContain(botPod);
    expect(out.values.COMPUTE_POD_SECRET).toBe(botSecret);
    expect(out.values.INTERNAL_SUBJECTS).toBe("telegram:2");
    expect(out.dropped.wiring).toEqual([]);
  });

  it("a builder's worktree: the shared keys, and none of the wiring", () => {
    const layers = readLayers(places.builder);
    expect(layers.role).toBe("builder");
    const out = layerEnv(layers);
    expect(out.values.OPENAI_API_KEY).toBe(sharedKey);
    for (const name of botWiringNames)
      expect(out.values).not.toHaveProperty(name);
    expect(out.dropped.wiring).toEqual([
      "COMPUTE_POD_SECRET",
      "COMPUTE_POD_URL",
      "INTERNAL_SUBJECTS",
    ]);
  });

  it("a builder's worktree whose file is a plain copy of the shared one, as .worktreeinclude makes it (cold audit 166)", () => {
    const copied = path.join(root, "a", ".worktrees", "copied");
    mkdirSync(path.join(places.main, ".git", "worktrees", "copied"), {
      recursive: true,
    });
    mkdirSync(copied, { recursive: true });
    writeFileSync(
      path.join(copied, ".git"),
      `gitdir: ${path.join(places.main, ".git", "worktrees", "copied")}\n`
    );
    writeFileSync(path.join(copied, ".env.local"), sharedText);
    const layers = readLayers(copied);
    expect(layers.role).toBe("builder");
    expect(layerEnv(layers).values.OPENAI_API_KEY).toBe(sharedKey);
  });

  it("the main checkout: the shared keys, and none of the wiring", () => {
    const layers = readLayers(places.main);
    expect(layers.role).toBe("main");
    const out = layerEnv(layers);
    expect(out.values.BRAVE_API_KEY).toBeDefined();
    for (const name of botWiringNames)
      expect(out.values).not.toHaveProperty(name);
  });

  it("a worktree with no file of its own reads the shared one, and no wiring", () => {
    const bare = path.join(root, "a", ".worktrees", "bare");
    mkdirSync(path.join(places.main, ".git", "worktrees", "bare"), {
      recursive: true,
    });
    mkdirSync(bare, { recursive: true });
    writeFileSync(
      path.join(bare, ".git"),
      `gitdir: ${path.join(places.main, ".git", "worktrees", "bare")}\n`
    );
    const out = layerEnv(readLayers(bare));
    expect(out.role).toBe("builder");
    expect(out.values.OPENAI_API_KEY).toBe(sharedKey);
    expect(out.values).not.toHaveProperty("COMPUTE_POD_URL");
  });

  it("finds the main checkout from a worktree's .git file", () => {
    expect(mainCheckoutOf(places.builder)).toBe(places.main);
    expect(mainCheckoutOf(places.main)).toBe(places.main);
  });
});

describe("the bot's file holds its wiring alone, and the retired names go (WCF4, WCF5)", () => {
  it("refuses a key beside the wiring, by name and never by value", () => {
    const secret = fake("stray", "key");
    let thrown: unknown;
    try {
      layerEnv({
        role: "bot",
        shared: sharedText,
        own: `${botText}\nOPENAI_API_KEY=${secret}\n`,
      });
    } catch (cause) {
      thrown = cause;
    }
    expect(thrown).toBeInstanceOf(BotEnvFileError);
    expect(String(thrown)).toContain("OPENAI_API_KEY");
    expect(String(thrown)).not.toContain(secret);
  });

  it("drops LLM_PROVIDER and OPENAI_MODEL wherever they stand", () => {
    const shared = layerEnv({ role: "builder", shared: sharedText });
    expect(shared.values).not.toHaveProperty("LLM_PROVIDER");
    expect(shared.values).not.toHaveProperty("OPENAI_MODEL");
    expect(shared.dropped.retired).toEqual(["LLM_PROVIDER", "OPENAI_MODEL"]);
    const bot = layerEnv({
      role: "bot",
      shared: sharedText,
      own: `${botText}\nOPENAI_MODEL=${fake("model")}\n`,
    });
    expect(bot.values).not.toHaveProperty("OPENAI_MODEL");
  });

  // A lane's own start sets OPERATOR_LINES_OFF; a file never does. In the shared file it would reach
  // a developer's own bot, which is not production, and no operator line would reach them (DY1).
  it("drops OPERATOR_LINES_OFF from a file wherever it stands, so no file can silence an operator", () => {
    const withSwitch = `${sharedText}\nOPERATOR_LINES_OFF=1\n`;
    for (const role of ["main", "builder", "bot"] as const) {
      const out = layerEnv({ role, shared: withSwitch, own: botText });
      expect(out.values).not.toHaveProperty("OPERATOR_LINES_OFF");
      expect(out.dropped.laneOnly).toEqual(["OPERATOR_LINES_OFF"]);
    }
    expect(() =>
      layerEnv({
        role: "bot",
        shared: sharedText,
        own: `${botText}\nOPERATOR_LINES_OFF=1\n`,
      })
    ).toThrow(BotEnvFileError);
  });

  it("what the shell set wins over both files", () => {
    const target: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      COMPUTE_POD_URL: "from-the-shell",
    };
    applyLayeredEnv(
      { COMPUTE_POD_URL: "from-a-file", OPENAI_API_KEY: sharedKey },
      target
    );
    expect(target).toEqual({
      NODE_ENV: "test",
      COMPUTE_POD_URL: "from-the-shell",
      OPENAI_API_KEY: sharedKey,
    });
  });
});

describe("the bot's own sign-in secret, vault keys and way in are its wiring (FCV6)", () => {
  const ownNames = [
    "BETTER_AUTH_SECRET",
    "SECRET_ENCRYPTION_KEY",
    "SECRET_ENCRYPTION_KEY_PREVIOUS",
    "LIVE_TUNNEL",
    "LIVE_TUNNEL_BIN",
    "LIVE_TUNNEL_HOSTNAME",
  ] as const;
  const sharedValue = (name: string) => fake("shared", name.toLowerCase());
  const botValue = (name: string) => fake("bot", name.toLowerCase());
  const shared = [
    `OPENAI_API_KEY=${sharedKey}`,
    ...ownNames.map((name) => `${name}=${sharedValue(name)}`),
  ].join("\n");
  const own = ownNames.map((name) => `${name}=${botValue(name)}`).join("\n");

  it("are listed as the bot's wiring", () => {
    for (const name of ownNames) expect(botWiringNames).toContain(name);
  });

  it("the bot reads all six from its own file, which may hold them", () => {
    const out = layerEnv({ role: "bot", shared, own });
    for (const name of ownNames) expect(out.values[name]).toBe(botValue(name));
    expect(out.values.OPENAI_API_KEY).toBe(sharedKey);
    expect(out.dropped.wiring).toEqual([]);
  });

  it("a builder and the main checkout never get them from the shared file", () => {
    for (const role of ["builder", "main"] as const) {
      const out = layerEnv({ role, shared });
      for (const name of ownNames) expect(out.values).not.toHaveProperty(name);
      expect(out.dropped.wiring).toEqual([...ownNames].toSorted());
      expect(out.values.OPENAI_API_KEY).toBe(sharedKey);
    }
  });

  it("the bot without them in its own file does not take the shared file's", () => {
    const out = layerEnv({ role: "bot", shared, own: botText });
    for (const name of ownNames) expect(out.values).not.toHaveProperty(name);
  });
});

describe("the preload sets a script's environment from the layers (WCF4)", () => {
  const places = layout("b");
  const preload = path.resolve("shared/environment/load-env.ts");
  const probe = path.join(root, "b", "probe.mjs");
  writeFileSync(
    probe,
    `process.stdout.write(JSON.stringify({ pod: process.env.COMPUTE_POD_URL ?? null, key: process.env.OPENAI_API_KEY === ${JSON.stringify(sharedKey)} }));\n`
  );

  function run(cwd: string) {
    // A clean child environment: nothing of this test process's own reaches it.
    const out = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        "--import",
        preload,
        probe,
      ],
      {
        cwd,
        env: { PATH: processEnvironment().PATH ?? "", NODE_ENV: "test" },
        encoding: "utf8",
      }
    );
    expect({ status: out.status, stderr: out.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    return z
      .object({ pod: z.string().nullable(), key: z.boolean() })
      .parse(JSON.parse(out.stdout));
  }

  it("the bot's script sees its own wiring and the shared keys", () => {
    const seen = run(places.bot);
    expect(seen.pod).toContain(botPod);
    expect(seen.key).toBe(true);
  });

  it("a builder's script sees the shared keys and no wiring", () => {
    const seen = run(places.builder);
    expect(seen.pod).toBeNull();
    expect(seen.key).toBe(true);
  });
});

describe("Next.js's own read of .env.local gives a builder no wiring either (F3Y8)", () => {
  const places = layout("n");
  const preload = path.resolve("shared/environment/load-env.ts");
  const layers = path.resolve("shared/environment/layers.ts");
  const nextEnv = createRequire(
    createRequire(import.meta.url).resolve("next/package.json")
  ).resolve("@next/env");
  const probe = path.join(root, "n", "probe.mjs");
  writeFileSync(
    probe,
    [
      `import { createRequire } from "node:module";`,
      `const { loadEnvConfig } = createRequire(import.meta.url)(${JSON.stringify(nextEnv)});`,
      // What `next dev`, `next build` and `next start` do first, past the preload.
      `loadEnvConfig(process.cwd(), true, { info() {}, error() {} });`,
      `const loaded = process.env.COMPUTE_POD_URL ?? null;`,
      `if (process.argv.includes("--drop")) {`,
      `  const { dropSharedWiring } = await import(${JSON.stringify(layers)});`,
      `  dropSharedWiring(process.cwd(), process.env);`,
      `}`,
      `process.stdout.write(JSON.stringify({ loaded, pod: process.env.COMPUTE_POD_URL ?? null, key: process.env.OPENAI_API_KEY === ${JSON.stringify(sharedKey)} }));`,
    ].join("\n")
  );

  function run(cwd: string, drop: boolean) {
    const out = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        "--import",
        preload,
        probe,
        ...(drop ? ["--drop"] : []),
      ],
      {
        cwd,
        // As `next dev` runs: Next reads no .env.local under NODE_ENV=test.
        env: { PATH: processEnvironment().PATH ?? "", NODE_ENV: "development" },
        encoding: "utf8",
      }
    );
    expect({ status: out.status, stderr: out.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    return z
      .object({
        loaded: z.string().nullable(),
        pod: z.string().nullable(),
        key: z.boolean(),
      })
      .parse(JSON.parse(out.stdout));
  }

  it("Next's loader alone puts the shared file's wiring into a builder's process", () => {
    expect(run(places.builder, false).loaded).toContain(sharedPod);
  });

  it("next.config.ts takes it back out, and keeps the shared keys", () => {
    const seen = run(places.builder, true);
    expect(seen.pod).toBeNull();
    expect(seen.key).toBe(true);
  });

  it("the bot keeps its own wiring", () => {
    expect(run(places.bot, true).pod).toContain(botPod);
  });

  it("next.config.ts runs the drop before the agent server starts", () => {
    const config = readFileSync(path.resolve("next.config.ts"), "utf8");
    const drop = config.indexOf("dropSharedWiring(process.cwd()");
    expect(drop).toBeGreaterThan(-1);
    expect(drop).toBeLessThan(config.indexOf("withEve(nextConfig)"));
  });

  it("keeps a value the shell gave that differs from the shared file's", () => {
    const held = sharedWiringHeld(
      { role: "builder", shared: sharedText },
      {
        COMPUTE_POD_URL: "http://127.0.0.1:1/shell",
        COMPUTE_POD_SECRET: fake("shared", "secret"),
      }
    );
    expect(held).toEqual(["COMPUTE_POD_SECRET"]);
    expect(
      sharedWiringHeld(
        { role: "bot", shared: sharedText, own: botText },
        { COMPUTE_POD_SECRET: fake("shared", "secret") }
      )
    ).toEqual([]);
  });
});
