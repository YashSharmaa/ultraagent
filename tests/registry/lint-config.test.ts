/**
 * Exactly one lint configuration (decision PRG93). oxlint loads a nested `.oxlintrc.json` for the
 * folder it sits in in place of the root one, so a folder's own config, an ignore file, or a root
 * config whose registry rules are not errors (or are switched off for some files in `overrides`)
 * would let model-facing words in code lint clean: the third cold check of the merge found a
 * folder-level `.oxlintrc.json` turning the mint rule off. This fails on any oxlint config or
 * ignore file in the repository besides the two known ones, on any of the registry's rules that
 * either config does not hold at `error`, and on a lint script that reads another config or skips
 * files. Since registry batch 7b (PRG247 and PRG248) it also holds the reviewed lists of the type
 * escapes and the model's sinks to what still stands, and the config's and `tsconfig.json`'s own
 * type-safety switches on: a rule's level or an override is a road round a type as a disable is.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/** The root config `pnpm lint:app` reads, and the registry's own `pnpm lint:registry` reads. */
const rootConfig = ".oxlintrc.jsonc";
const registryConfig = "tools/oxlint/registry/oxlintrc.jsonc";
const knownConfigs = [rootConfig, registryConfig];

/** Every name oxlint reads as a config (`.oxlintrc.json`, `.jsonc`, `oxlint.config.ts` and kin) or an ignore file. */
const lintFile =
  /^(?:\.?oxlintrc(?:\..*)?|oxlint\.config\..*|\.eslintignore|\.oxlintignore)$/iu;

/** Never read by oxlint: dependencies and git's own store. */
const unread: ReadonlySet<string> = new Set(["node_modules", ".git"]);

/** Every lint config or ignore file under `root`, as a path from it. */
function lintFilesUnder(root: string, relative = ""): string[] {
  return readdirSync(path.join(root, relative), {
    withFileTypes: true,
  }).flatMap((entry) => {
    const inner = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      return unread.has(entry.name) ? [] : lintFilesUnder(root, inner);
    }
    return lintFile.test(entry.name) ? [inner] : [];
  });
}

/** A rule's setting: its level alone, or its level first and its options after. */
const ruleSetting = z.union([
  z.string(),
  z.number(),
  z.tuple([z.union([z.string(), z.number()])]).rest(z.unknown()),
]);
const ruleTable = z.record(z.string(), ruleSetting).optional();
const lintConfig = z.looseObject({
  rules: ruleTable,
  overrides: z.array(z.looseObject({ rules: ruleTable })).optional(),
  ignorePatterns: z.array(z.string()).optional(),
  jsPlugins: z.array(z.union([z.string(), z.looseObject({})])).optional(),
});

/** A config read as oxlint reads it, comments and all, by the compiler's own JSONC reader. */
function configAt(file: string) {
  const read = ts.parseConfigFileTextToJson(file, readFileSync(file, "utf8"));
  if (read.error !== undefined) throw new Error(`${file} does not read.`);
  return lintConfig.parse(read.config);
}

/** The level of each `local-registry/*` rule a table names, as written. */
function registryLevels(rules: z.infer<typeof ruleTable>) {
  return Object.entries(rules ?? {})
    .filter(([name]) => name.startsWith("local-registry/"))
    .map(([name, setting]) => ({
      name,
      level: Array.isArray(setting) ? setting[0] : setting,
    }));
}

/**
 * The registry's rules that are errors wherever `pnpm lint:app` runs (PRG46, PRG83, PRG85, PRG96,
 * words a model reads written in an adapter's, a port's or the composition's code, PRG200, and in
 * a message sent into a running session, PRG221).
 */
const rootErrors = [
  // Model-facing words defined outside the registry, an error since every batch landed (the
  // registry release, PRG197 and PRG211), and the turn note's and slot text's (PRG155, PRG113).
  "local-registry/no-unregistered-model-text",
  "local-registry/no-written-turn-note",
  "local-registry/no-written-slot-text",
  "local-registry/no-written-system-message",
  "local-registry/no-unregistered-question",
  "local-registry/no-registered-text-mint",
  "local-registry/no-written-trusted-slot",
  "local-registry/no-written-adapter-words",
  "local-registry/no-written-session-message",
  // Framed words made only where their kind of words comes in (batch 7b, PRG237), held here with
  // the rest since the integration (PRG250).
  "local-registry/framed-sources",
  // TypeScript's unsound features closed by name, and the sinks no type reaches yet (batch 7b,
  // PRG247 and PRG248), and the roads to a brand with no cast (its cold check, PRG257).
  "local-registry/no-type-escape",
  "local-registry/no-unlisted-model-sink",
  "local-registry/no-brand-forgery",
  // A table that keeps words a model reads, written only by its store (its fixes' cold check).
  "local-registry/table-writers",
];

describe("the lint's configuration", () => {
  it("is the root config and the registry's own, and no folder's or ignore file besides", () => {
    expect(lintFilesUnder(process.cwd()).toSorted()).toEqual(
      knownConfigs.toSorted()
    );
  });

  it("finds a folder's own config, whatever its name, and an ignore file", () => {
    const root = mkdtempSync(path.join(tmpdir(), "lint-config-"));
    try {
      const planted = [
        "agent/lib/.oxlintrc.json",
        "core/turn/.oxlintrc.jsonc",
        "compose/oxlint.config.ts",
        "app/.eslintignore",
        ".oxlintignore",
      ];
      for (const file of [...planted, "agent/lib/kept.ts"]) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), "{}");
      }
      expect(lintFilesUnder(root).toSorted()).toEqual(planted.toSorted());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("holds every registry rule it names at error, in its rules and in every override", () => {
    for (const file of knownConfigs) {
      const config = configAt(file);
      const named = [
        ...registryLevels(config.rules),
        ...(config.overrides ?? []).flatMap((override) =>
          registryLevels(override.rules)
        ),
      ];
      // Every reading an error in both, since every batch landed (the registry release, PRG197
      // and PRG211): no exemption is left.
      const loose = named.filter(({ level }) => level !== "error");
      expect({ file, loose }).toEqual({ file, loose: [] });
      const required = rootErrors.map((name) => ({
        file,
        name,
        level: config.rules?.[name],
      }));
      expect(required).toEqual(
        rootErrors.map((name) => ({ file, name, level: "error" }))
      );
    }
    // The root config loads the registry's plugin and skips nothing but its one known file: since
    // the fix round's cold check on batch 7b the vendored anti-slop plugin is linted by both
    // configs, which CI's type check already read (PRG268).
    const root = configAt(rootConfig);
    expect(root.jsPlugins).toContain("./tools/oxlint/registry/index.ts");
    expect(root.ignorePatterns).toEqual([
      "deploy/sandbox-image/office/scripts/apply_theme.js",
    ]);
    expect(configAt(registryConfig).ignorePatterns ?? []).toEqual([]);
    // There, every rule holds but the ones its code breaks as written upstream, none a type-safety
    // rule, and the list only shrinks.
    const antiSlop = (root.overrides ?? []).filter((override) =>
      JSON.stringify(override).includes("tools/oxlint/anti-slop/")
    );
    expect(
      antiSlop.map((override) => Object.entries(override.rules ?? {}))
    ).toEqual([
      [
        ["anti-slop/no-runtime-typeof", "off"],
        ["anti-slop/no-unknown-parameters", "off"],
        ["eslint/no-underscore-dangle", "off"],
        ["import/no-unassigned-import", "off"],
        ["typescript/consistent-type-definitions", "off"],
        ["typescript/no-unnecessary-boolean-literal-compare", "off"],
        ["typescript/no-unnecessary-condition", "off"],
        ["typescript/prefer-optional-chain", "off"],
      ],
    ]);
    expect(
      (root.overrides ?? []).flatMap((override) =>
        registryLevels(override.rules)
      )
    ).toEqual([]);
  });

  it("is read by the lint scripts as they stand, with no other config and nothing skipped", () => {
    const { scripts } = z
      .looseObject({ scripts: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync("package.json", "utf8")));
    expect(
      Object.entries(scripts).filter(([name]) => name.startsWith("lint:"))
    ).toEqual([
      ["lint:app", "oxlint . --deny-warnings"],
      ["lint:registry", `oxlint -c ${registryConfig} .`],
      ["lint:fix", "oxlint . --fix"],
    ]);
  });

  it("skips no file git tracks: oxlint reads the ignore files, so none may cover a tracked file", () => {
    const ignored = execFileSync(
      "git",
      ["ls-files", "--cached", "--ignored", "--exclude-standard"],
      { encoding: "utf8" }
    );
    expect(ignored.split("\n").filter((line) => line !== "")).toEqual([]);
  });
});

describe("what the unregistered-text rule still excuses", () => {
  it("names only what still stands in its file, so the list only shrinks (PRG211)", async () => {
    const { unregisteredTextLeft, unregisteredTextLeftIn } =
      await import("@tools/oxlint/registry/owners.ts");
    const files = Object.keys(unregisteredTextLeft);
    const gone = files.flatMap((file) => {
      const left = unregisteredTextLeftIn(file);
      const source = readFileSync(file, "utf8");
      // Each definition by its name, and each of its calls by the words it holds (PRG214).
      const definitions = Object.entries(left?.definitions ?? {});
      const names = definitions.flatMap(([name]) =>
        new RegExp(`\\b${name}\\b`, "u").test(source) ? [] : [name]
      );
      const calls = definitions
        .flatMap(([, held]) => held.flat())
        .filter((part) => !source.includes(part));
      const describes = (left?.describes ?? []).filter(
        (words) => !source.includes(words)
      );
      return names.concat(calls, describes).map((what) => `${file}: ${what}`);
    });
    expect(gone).toEqual([]);
    // Each with its row: a decision of its own, or the release's.
    for (const file of files) {
      expect(unregisteredTextLeftIn(file)?.row).toMatch(/^PRG\d+$/u);
    }
  });
});

describe("what the adapter-words rule still excuses in the agent's and core's user parts", () => {
  it("names only words that still stand in their file, each with its row, so the list only shrinks (PRG214)", async () => {
    const { userWordsLeft, userWordsLeftIn } =
      await import("@tools/oxlint/registry/owners.ts");
    const files = Object.keys(userWordsLeft);
    expect(files.length).toBeGreaterThan(0);
    const gone = files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return (userWordsLeftIn(file)?.words ?? [])
        .filter((words) => !source.includes(words))
        .map((words) => `${file}: ${words.slice(0, 60)}`);
    });
    expect(gone).toEqual([]);
    for (const file of files) {
      expect(userWordsLeftIn(file)?.row).toMatch(/^PRG\d+$/u);
      // Only the agent's and core's own files, which the rule reads for their user parts alone.
      expect(file).toMatch(/^(?:agent\/|core\/(?!ports\/))/u);
    }
  });
});

describe("what the session-message rule still excuses", () => {
  it("names only messages that still stand in their file, each with its row, so the list only shrinks (PRG222)", async () => {
    const { sessionMessagesLeft, sessionMessagesLeftIn } =
      await import("@tools/oxlint/registry/owners.ts");
    const files = Object.keys(sessionMessagesLeft);
    expect(files.length).toBeGreaterThan(0);
    const gone = files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return (sessionMessagesLeftIn(file)?.words ?? [])
        .filter((words) => !source.includes(words))
        .map((words) => `${file}: ${words}`);
    });
    expect(gone).toEqual([]);
    for (const file of files) {
      expect(sessionMessagesLeftIn(file)?.row).toMatch(/^PRG\d+$/u);
      // Only the agent's own files: a session is sent its messages there and nowhere else.
      expect(file).toMatch(/^agent\//u);
    }
  });
});

/** Each value import of a file: the names it takes, and the module it takes them from. */
function valueImportsOf(source: string) {
  return [...source.matchAll(/^import \{([^}]*)\} from "([^"]+)";/gmu)].map(
    ([, names = "", module = ""]) => ({
      names: names.split(",").map((name) => name.trim()),
      module,
    })
  );
}

/** The door's two modules, however a file's import spells them (registry batch 7b, PRG231). */
const doorModule =
  /(?:^@agent\/lib\/registry|^\.\.?(?:\/\.\.)*\/registry|^\.)\/eve-(?:words|brands)$/u;

describe("where the door's minting names may be imported", () => {
  it("lists only files that still import each name from the door, so each list only shrinks (PRG231)", async () => {
    const { brandOwners } = await import("@tools/oxlint/registry/owners.ts");
    const gone = Object.entries(brandOwners).flatMap(([name, files]) =>
      files.flatMap((file) =>
        valueImportsOf(readFileSync(file, "utf8")).some(
          (taken) => doorModule.test(taken.module) && taken.names.includes(name)
        )
          ? []
          : [`${file}: ${name}`]
      )
    );
    expect(gone).toEqual([]);
    // Since the fix round's cold check (PRG265) a leftover's turn for a worker is `leftoverTurn`, and
    // a workflow tool sends through `askAgent`, which the three files that named `sessionSchema`
    // name now: the door calls `sessionSchema` itself, so its list is empty.
    expect(Object.keys(brandOwners).toSorted()).toEqual([
      "askAgent",
      "leftoverAnswer",
      "leftoverTurn",
      "listedLeftover",
      "personAnswer",
      "personTurnOf",
      "sessionSchema",
    ]);
    expect(brandOwners.sessionSchema).toEqual([]);
  });

  it("lists only reviewed uses of eve's unpatched modules whose files still import them (PRG267)", async () => {
    const { unpatchedEveUses } =
      await import("@tools/oxlint/registry/owners.ts");
    const gone = Object.entries(unpatchedEveUses).flatMap(([file, use]) =>
      use.modules.flatMap((module) =>
        valueImportsOf(readFileSync(file, "utf8")).some(
          (taken) => taken.module === module
        )
          ? []
          : [`${file}: ${module}`]
      )
    );
    expect(gone).toEqual([]);
    expect(unpatchedEveUses).toEqual({
      "agent/channels/eve.ts": { row: "PRG267", modules: ["eve/channels/eve"] },
      "agent/lib/workflow-world.ts": {
        row: "PRG281",
        modules: ["@workflow/world-postgres"],
      },
    });
  });

  it("holds the ledger's writers and reader each to the one file that still names it (PRG261)", async () => {
    const { ledgerOwners } = await import("@tools/oxlint/registry/owners.ts");
    expect(ledgerOwners).toEqual({
      recordSessionWords: ["agent/lib/registry/eve-words.ts"],
      recordSessionDigests: ["agent/lib/registry/session-ledger-port.ts"],
      knownSessionDigests: ["compose/production.ts"],
      // The ledger's key and the port's keyed digests (the convergence cold check, H5; PRG283).
      sessionLedgerKey: [
        "agent/lib/registry/session-ledger-port.ts",
        "compose/stack.ts",
      ],
      sessionParagraphDigests: [
        "agent/lib/registry/eve-words.ts",
        "agent/lib/registry/session-ledger-port.ts",
      ],
    });
    // A name imported under another (`sessionParagraphDigests as paragraphDigestsUnder`) is still it.
    const gone = Object.entries(ledgerOwners).flatMap(([name, files]) =>
      files.flatMap((file) =>
        valueImportsOf(readFileSync(file, "utf8")).some((taken) =>
          taken.names.some((each) => each.split(/\s+as\s+/u)[0] === name)
        )
          ? []
          : [`${file}: ${name}`]
      )
    );
    expect(gone).toEqual([]);
  });

  it("holds the inbound store and the hand-overs to a worker each to the files that still call it (H4, PRG284)", async () => {
    const { heldCallers } = await import("@tools/oxlint/registry/owners.ts");
    expect(heldCallers).toEqual({
      storeInboundMessage: ["agent/lib/messaging/inbound.ts"],
      sendHandoffToWorker: ["agent/lib/live/offer.ts"],
      answerTaskFromWords: ["agent/tools/tasks.ts"],
    });
    const gone = Object.entries(heldCallers).flatMap(([name, files]) =>
      files.flatMap((file) =>
        valueImportsOf(readFileSync(file, "utf8")).some((taken) =>
          taken.names.includes(name)
        )
          ? []
          : [`${file}: ${name}`]
      )
    );
    expect(gone).toEqual([]);
  });

  it("holds a plan's and a chain's words writers each to the one file that still names it (R1, R2)", async () => {
    const { wordsWriterOwners } =
      await import("@tools/oxlint/registry/owners.ts");
    expect(wordsWriterOwners).toEqual({
      createJobErrandIn: ["db/services/tasks.ts"],
      restartErrandIn: ["db/services/tasks.ts"],
      createChain: ["agent/lib/errands/conductor.ts"],
      replaceChainPlan: ["agent/lib/errands/conductor.ts"],
    });
    const gone = Object.entries(wordsWriterOwners).flatMap(([name, files]) =>
      files.flatMap((file) =>
        valueImportsOf(readFileSync(file, "utf8")).some((taken) =>
          taken.names.includes(name)
        )
          ? []
          : [`${file}: ${name}`]
      )
    );
    expect(gone).toEqual([]);
  });

  it("lists only files that still write each table that keeps a model's words, so each list only shrinks (Finding B)", async () => {
    const { tableWriters } = await import("@tools/oxlint/registry/owners.ts");
    const held: readonly (readonly [
      string,
      { readonly module: string; readonly writers: readonly string[] },
    ])[] = Object.entries(tableWriters);
    expect(held.map(([name]) => name).toSorted()).toEqual([
      "backgroundTasks",
      "chainSteps",
      "chains",
      "conversationMessages",
      "errands",
      "scheduledAgentJobs",
      "sessionWords",
    ]);
    const undefinedHere = held.flatMap(([name, { module }]) =>
      readFileSync(`${module}.ts`, "utf8").includes(
        `export const ${name} = pgTable(`
      )
        ? []
        : [`${module}: no longer defines ${name}`]
    );
    // A writer writes the table by its object, or names it in SQL, which the rule holds the same.
    const notWriting = held.flatMap(([name, { writers }]) =>
      writers.flatMap((file) => {
        const source = readFileSync(file, "utf8");
        const table = Object.entries(tableWriters).find(
          ([each]) => each === name
        )?.[1].table;
        return new RegExp(
          `\\.(?:insert|update|delete)\\(\\s*${name}\\s*\\)`,
          "u"
        ).test(source) ||
          (table !== undefined && source.includes(table))
          ? []
          : [`${file}: no longer writes ${name}`];
      })
    );
    expect({ undefinedHere, notWriting }).toEqual({
      undefinedHere: [],
      notWriting: [],
    });
  });
});

/** How many times `words` stand in `source`. */
const count = (source: string, words: string) => source.split(words).length - 1;

describe("where framed words' sources and relays may be reached (the cold check on batch 7b)", () => {
  it("lists only stores that still read a row's pieces back (PRG255)", async () => {
    const { keptWordsOwners } =
      await import("@tools/oxlint/registry/owners.ts");
    const gone = keptWordsOwners.piecesOfStored.filter(
      (file) =>
        !valueImportsOf(readFileSync(file, "utf8")).some((taken) =>
          taken.names.includes("piecesOfStored")
        )
    );
    expect(gone).toEqual([]);
  });

  it("lets only the columns that keep a job's words be typed as them, each where it still is (PRG255)", async () => {
    const { keptColumns } = await import("@tools/oxlint/registry/owners.ts");
    // A chain's words by their pieces since 0104 (the cold check on batch 7b's fixes, R2).
    expect(keptColumns).toEqual([
      "db/schema/chains.ts",
      "db/schema/schedules.ts",
      "db/schema/tasks.ts",
    ]);
    const gone = keptColumns.filter(
      (file) => !readFileSync(file, "utf8").includes(".$type<KeptWords>()")
    );
    expect(gone).toEqual([]);
  });

  it("lists only relays their file still declares, each imported by the files it names (PRG258)", async () => {
    const { framedRelays } = await import("@tools/oxlint/registry/owners.ts");
    const relayed: readonly (readonly [
      string,
      Readonly<Record<string, readonly string[]>>,
    ])[] = Object.entries(framedRelays);
    expect(relayed.length).toBeGreaterThan(10);
    const gone: string[] = [];
    for (const [file, relays] of relayed) {
      const source = readFileSync(file, "utf8");
      for (const [name, owners] of Object.entries(relays)) {
        const declared = new RegExp(
          `(?:function\\s+${name}\\b|\\b${name}\\s*(?:=|:|\\())`,
          "u"
        ).test(source);
        if (!declared) gone.push(`${file}: ${name} is no longer declared`);
        for (const owner of owners) {
          const imported = valueImportsOf(readFileSync(owner, "utf8")).some(
            (taken) =>
              // By the name it is exported as, whatever this file calls it.
              taken.names.some((each) => each.split(/\s+as\s+/u)[0] === name)
          );
          if (!imported) gone.push(`${owner}: no longer imports ${name}`);
        }
      }
    }
    expect(gone).toEqual([]);
  });

  it("names only code's words that still stand where a source frames them, each with its row (PRG258)", async () => {
    const { framedWordsLeft } =
      await import("@tools/oxlint/registry/owners.ts");
    const gone = Object.entries(framedWordsLeft).flatMap(([file, left]) => {
      const source = readFileSync(file, "utf8");
      expect(left.row).toMatch(/^PRG\d+$/u);
      return [...new Set(left.words)].filter(
        (words) =>
          count(source, words) <
          left.words.filter((each) => each === words).length
      );
    });
    expect(gone).toEqual([]);
  });

  it("names the paths of only relays framedRelays lists, and of every relay another file calls (the second cold check on batch 7b)", async () => {
    const { framedRelayPaths, framedRelays } =
      await import("@tools/oxlint/registry/owners.ts");
    const relays: Readonly<
      Record<string, Readonly<Record<string, readonly string[]>>>
    > = framedRelays;
    const paths: Readonly<
      Record<string, Readonly<Record<string, readonly string[]>>>
    > = framedRelayPaths;
    // A path is an argument's place and the members read of it, `*` for any one.
    const pathForm = /^\d+(?:\.(?:[\w$]+|\*))*$/u;
    const wrong = Object.entries(paths).flatMap(([file, named]) =>
      Object.entries(named).flatMap(([relay, each]) =>
        (relays[file]?.[relay] === undefined
          ? [`${file}: ${relay} is no relay framedRelays lists`]
          : []
        ).concat(
          each.flatMap((one) =>
            pathForm.test(one) ? [] : [`${file}: ${relay} names "${one}"`]
          )
        )
      )
    );
    expect(wrong).toEqual([]);
    // The lint reads a relay's callers in another file on these paths alone, and on every argument
    // whole where they are missing, so each relay another file calls has its own.
    const missing = Object.entries(relays).flatMap(([file, named]) =>
      Object.entries(named).flatMap(([relay, callers]) =>
        callers.length > 0 && paths[file]?.[relay] === undefined
          ? [`${file}: ${relay}`]
          : []
      )
    );
    expect(missing).toEqual([]);
  });

  it("names only reads and shapers their module still exports (the second cold check on batch 7b)", async () => {
    const { framedSourceReads } =
      await import("@tools/oxlint/registry/owners.ts");
    const gone = Object.entries(framedSourceReads).flatMap(
      ([module, reads]) => {
        const source = readFileSync(`${module}.ts`, "utf8");
        return Object.keys(reads).flatMap((read) => {
          // A path of members is read from the export it starts at.
          const [name = read] = read.split(".");
          return new RegExp(
            `^export (?:async )?(?:function|const) ${name}\\b`,
            "mu"
          ).test(source)
            ? []
            : [`${module}: ${read}`];
        });
      }
    );
    expect(gone).toEqual([]);
  });
});

describe("what the type-escape rule still excuses", () => {
  it("names only escapes that still stand in their file, each with its row, so the list only shrinks (PRG247)", async () => {
    const { typeEscapesLeft, typeEscapesLeftIn } =
      await import("@tools/oxlint/registry/owners.ts");
    const files = Object.keys(typeEscapesLeft);
    expect(files.length).toBeGreaterThan(0);
    const gone = files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      const left = typeEscapesLeftIn(file);
      // Each disable by its words, as many times as the list names them.
      const disables = [...new Set(left?.disables ?? [])].filter(
        (words) =>
          count(source, words) <
          (left?.disables ?? []).filter((each) => each === words).length
      );
      // Each overload by its name, as many signatures as the list names, and one body.
      const overloads = Object.entries(left?.overloads ?? {}).filter(
        ([name, signatures]) =>
          (source.match(new RegExp(`function ${name}\\b`, "gu"))?.length ?? 0) <
          signatures + 1
      );
      // Each ambient declaration by its name: a global a block declares, a module the program
      // reads, or a declared value or type.
      const declares = (left?.declares ?? []).filter((name) => {
        if (name.startsWith("global.")) {
          return (
            !/declare global \{/u.test(source) ||
            !new RegExp(`\\bvar ${name.slice("global.".length)}\\b`, "u").test(
              source
            )
          );
        }
        if (name.startsWith("module ")) {
          return !source.includes(`declare ${name} {`);
        }
        return !new RegExp(
          `declare (?:const|let|var|function|class|enum|interface|type|namespace) ${name}\\b`,
          "u"
        ).test(source);
      });
      // A declaration file, which the whole program reads, only where it still is one.
      const declarationFile =
        left?.declarationFile === true && !/\.d\.[cm]?ts$/u.test(file)
          ? ["a declaration file"]
          : [];
      return [
        ...disables,
        ...overloads.map(([name]) => `overload ${name}`),
        ...declares.map((name) => `declare ${name}`),
        ...declarationFile,
      ].map((what) => `${file}: ${what}`);
    });
    expect(gone).toEqual([]);
    for (const file of files) {
      expect(typeEscapesLeftIn(file)?.row).toMatch(/^PRG\d+$/u);
    }
  });
});

describe("what the model-sink rule still excuses", () => {
  it("names only sinks that still stand in their file, each with its row, so the list only shrinks (PRG248)", async () => {
    const { modelSinksLeft, modelSinksLeftIn } =
      await import("@tools/oxlint/registry/owners.ts");
    const files = Object.keys(modelSinksLeft);
    expect(files.length).toBeGreaterThan(0);
    const gone = files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      const left = modelSinksLeftIn(file);
      // Each by its words, as many times as the list names them.
      const listed = [
        ...(left?.reasons ?? []),
        ...(left?.attachmentErrors ?? []),
      ];
      const words = [...new Set(listed)].filter(
        (each) =>
          count(source, each) < listed.filter((one) => one === each).length
      );
      const outputs = left?.modelOutputs ?? 0;
      // A definition, as a method or a property; a member read of another tool's is not one.
      const defined =
        source.match(/(?<![.\w`])toModelOutput\s*[(:]/gu)?.length ?? 0;
      return [
        ...words,
        ...(defined < outputs ? [`${String(outputs)} toModelOutput`] : []),
      ].map((what) => `${file}: ${what}`);
    });
    expect(gone).toEqual([]);
    for (const file of files) {
      expect(modelSinksLeftIn(file)?.row).toMatch(/^PRG\d+$/u);
      // Only the agent's own files: its tools and the channel's file reader.
      expect(file).toMatch(/^agent\//u);
    }
  });
});

/** The rules whose switching off lets a value come round a type, as `no-type-escape` reads them. */
const typeSafetyRule =
  /type-assertion|no-unsafe-|no-explicit-any|widen-then-assert|ban-ts-comment|no-non-null-assertion|known-value-widening/u;

/** A rule's level as a table sets it: alone, or first before its options. */
const ruleLevel = (setting: z.infer<typeof ruleSetting> | undefined) =>
  Array.isArray(setting) ? setting[0] : setting;

describe("the type-safety rules and the type checker's own switches (PRG247)", () => {
  it("holds every type-safety rule at error in the root config, with the type-aware reading on and no override switching one off", () => {
    const root = configAt(rootConfig);
    // A disable comment is read by `local-registry/no-type-escape`; these are the config's own
    // roads round a type: the reading that runs every type-aware rule, a rule's level, an override.
    expect(
      z
        .looseObject({
          options: z.looseObject({
            typeAware: z.boolean().optional(),
            denyWarnings: z.boolean().optional(),
            reportUnusedDisableDirectives: z.string().optional(),
          }),
          categories: z.record(z.string(), z.string()),
        })
        .parse(root)
    ).toMatchObject({
      options: {
        typeAware: true,
        denyWarnings: true,
        reportUnusedDisableDirectives: "error",
      },
      categories: { correctness: "error", suspicious: "error" },
    });
    const loose = Object.entries(root.rules ?? {}).filter(
      ([name, setting]) =>
        typeSafetyRule.test(name) && ruleLevel(setting) !== "error"
    );
    expect(loose).toEqual([]);
    const required = [
      "typescript/no-explicit-any",
      "typescript/no-unsafe-argument",
      "typescript/no-unsafe-assignment",
      "typescript/no-unsafe-call",
      "typescript/no-unsafe-function-type",
      "typescript/no-unsafe-member-access",
      "typescript/no-unsafe-return",
      "typescript/no-non-null-assertion",
      "typescript/ban-ts-comment",
      "anti-slop/no-chained-type-assertions",
      "anti-slop/no-widen-then-assert",
      "anti-slop/no-known-value-widening",
    ];
    expect(
      required.map((name) => [name, ruleLevel(root.rules?.[name])])
    ).toEqual(required.map((name) => [name, "error"]));
    // `typescript/no-unsafe-type-assertion` comes with the `suspicious` category, so no rule table
    // may name it at any other level.
    expect(
      ruleLevel(root.rules?.["typescript/no-unsafe-type-assertion"]) ?? "error"
    ).toBe("error");
    const overridden = (root.overrides ?? []).flatMap((override) =>
      Object.keys(override.rules ?? {}).filter((name) =>
        typeSafetyRule.test(name)
      )
    );
    expect(overridden).toEqual([]);
  });

  it("keeps the type checker strict over every file, the tests' own among them, in the one program the types check reads", () => {
    const read = ts.parseConfigFileTextToJson(
      "tsconfig.json",
      readFileSync("tsconfig.json", "utf8")
    );
    const config = z
      .looseObject({
        compilerOptions: z.record(z.string(), z.unknown()),
        include: z.array(z.string()),
      })
      .parse(read.config);
    const options = config.compilerOptions;
    expect(options.strict).toBe(true);
    expect(options.noUncheckedIndexedAccess).toBe(true);
    // Each of strict's own family, which a line of its own could switch off under `strict`.
    const family = [
      "alwaysStrict",
      "noImplicitAny",
      "noImplicitThis",
      "strictBindCallApply",
      "strictBuiltinIteratorReturn",
      "strictFunctionTypes",
      "strictNullChecks",
      "strictPropertyInitialization",
      "useUnknownInCatchVariables",
    ];
    expect(
      family.filter((name) => name in options && options[name] !== true)
    ).toEqual([]);
    expect(config.include).toContain("**/*.ts");
    const { scripts } = z
      .looseObject({ scripts: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync("package.json", "utf8")));
    // The one program, read whole; its heap is the whole-tree build's (SXR3I-23), 10 GB since
    // `eve build` outgrew 8 GB on the registry release beside v0.33.20 (PRG312, PRG315).
    expect(scripts["types:check:app"]).toBe(
      "NODE_OPTIONS=--max-old-space-size=10240 tsc --noEmit -p tsconfig.json"
    );
  });
});

describe("what the convergence cold check's lints still excuse (PRG281 to PRG285)", () => {
  it("lists only files that still stand for the loose calls and the values said to be any type", async () => {
    const { looseCallsLeft, asIsLeft } =
      await import("@tools/oxlint/registry/owners.ts");
    const gone = [
      ...Object.keys(looseCallsLeft),
      ...Object.keys(asIsLeft),
    ].flatMap((file) => (existsSync(file) ? [] : [file]));
    expect(gone).toEqual([]);
    // Each list's own counts are held by its rule, which fails on an entry its file no longer
    // holds (`listedGone`); every entry names its row.
    const rows = [
      ...Object.values(looseCallsLeft),
      ...Object.values(asIsLeft),
    ].map((entry) => entry.row);
    const listedRows = new Set(["PRG281", "PRG282"]);
    expect(rows.every((row) => listedRows.has(row))).toBe(true);
  });

  it("lists only definition modules that still re-export their definition from the module named (H3)", async () => {
    const { definitionReexports } =
      await import("@tools/oxlint/registry/owners.ts");
    const gone = Object.entries(definitionReexports).flatMap(
      ([file, modules]) =>
        modules.flatMap((module) =>
          readFileSync(file, "utf8").includes(`from "${module}";`)
            ? []
            : [`${file}: ${module}`]
        )
    );
    expect(gone).toEqual([]);
  });
});
