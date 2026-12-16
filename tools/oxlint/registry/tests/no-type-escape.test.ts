/**
 * `local-registry/no-type-escape` (registry batch 7b, design 3.5, decision PRG247): TypeScript's
 * unsound features, closed by name in the code that ships. Each of its five checks fails in a
 * production file, and holds nothing against a test, or against what its reviewed list names in
 * the file that list names, as many times as it names it. A declaration the whole program reads
 * (`declare module`, `declare global`, a declaration file, a reference directive) fails in a test, a
 * script or an eval too, since one program checks them all; and a listed escape its file no longer
 * holds fails, so the list only shrinks.
 */
import { RuleTester } from "oxlint/plugins-dev";
import { describe, test } from "vitest";
import { noTypeEscapeRule } from "@tools/oxlint/registry/rules/no-type-escape.ts";

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

function at(filename: string, code: string) {
  return { code, cwd: "/repo", filename: `/repo/${filename}` };
}

type Escape =
  | "tsDirective"
  | "typeSafetyDisable"
  | "overload"
  | "ambientDeclare"
  | "dynamicCall"
  | "listedGone";

function refused(filename: string, code: string, ...messageIds: Escape[]) {
  return {
    ...at(filename, code),
    errors: messageIds.map((messageId) => ({ messageId })),
  };
}

/** The directive `agent/lib/mode.ts` keeps, word for word, on the reviewed list. */
const modeDisable =
  "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Indexing a generic record by a key union cannot narrow to V[keyof V].";

/** `registeredTool`'s overload, as `agent/lib/registry/define.ts` writes each of its two. */
const toolOverload =
  "export function registeredTool(id: string, definition: object): object;";

/**
 * `rawDefineTool`, the one overload and its body that `agent/lib/registry/define.ts` also holds
 * (PRG232), on the list beside `registeredTool`'s two since batch 7b's integration (PRG250): each
 * case written as that file reads it holds both, so it tests `registeredTool`'s count alone.
 */
const rawToolOverload =
  "export function rawDefineTool(definition: object): object;\nexport function rawDefineTool(definition: object) { return definition; }";

/** The content screen's two disables, word for word, as its list names them. */
const outsideDisables = [
  "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The mark exists only in the type; this is the one place it is put on.\nexport const put = (words: string) => words as never;",
  "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Every piece is ours or screened, by the holes' type.\nexport const pieces = (words: string) => words as never;",
].join("\n");

/** The content screen's two marks, as its list names them. */
const outsideMarks =
  "declare const screenedMark: unique symbol;\ndeclare const oursMark: unique symbol;";

/** The egress pool's disable and its one global, as its list names them. */
const egressDisable =
  "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Two lib types for one class.\nexport const pool = (agent: object) => agent as never;";

/** The one declaration file the program reads, as it stands: what a `*.md?raw` import gives. */
const rawAssets =
  'declare module "*.md?raw" {\n  const content: string;\n  export default content;\n}';

/** eve's session, given back a plain string's door by a module augmentation (the probe's road). */
const augmentedSession =
  'declare module "eve/channels" {\n  interface Session {\n    send(message: string): Promise<void>;\n  }\n}';

tester.run("local-registry/no-type-escape", noTypeEscapeRule, {
  valid: [
    // 1. The type checker's own switches, in a test or a script, which never ship.
    at(
      "agent/lib/tests/probe.test.ts",
      '// @ts-expect-error -- A string where a number goes.\nconst x: number = "a";'
    ),
    at("tests/registry/probe.test.ts", "// @ts-ignore\nconst y = 1;"),
    at("scripts/probe.ts", "// @ts-nocheck\nexport const z = 1;"),
    // A comment that only says the checker's name, with no directive's at-sign, is words.
    at(
      "agent/lib/probe.ts",
      "// ts-expect-error is how a test holds a type error.\nexport const a = 1;"
    ),
    // 2. A type-safety rule switched off as its list names it, in the file it names.
    at(
      "agent/lib/mode.ts",
      `${modeDisable}\nexport const b = (record: Record<string, unknown>) => record.x as string;`
    ),
    // Another rule switched off is no escape from the types.
    at(
      "agent/lib/probe.ts",
      "// oxlint-disable-next-line eslint/no-await-in-loop -- In order.\nexport const c = 1;"
    ),
    at(
      "agent/lib/tests/probe.test.ts",
      "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A fixture.\nconst d = x as string;"
    ),
    // 3. Overloads where the list names them, as many as it names.
    at(
      "agent/lib/registry/define.ts",
      `${toolOverload}\n${toolOverload}\nexport function registeredTool(...registered: unknown[]) { return registered; }\n${rawToolOverload}`
    ),
    at(
      "agent/lib/registry/definitions.ts",
      "export function registeredMemory(id: string, definition: object): object;\nexport function registeredMemory(id: string, definition: object) { return definition; }"
    ),
    at(
      "agent/lib/tests/probe.test.ts",
      "function e(a: string): string;\nfunction e(a: unknown) { return String(a); }"
    ),
    // A type's own signatures are checked against whatever implements them, so they are no escape.
    at(
      "agent/lib/probe.ts",
      "export interface Reader { read(a: string): string; read(a: number): number; }"
    ),
    // 4. Ambient declarations where the list names them, with everything else the list names
    // for that file, which must still stand.
    at("core/content-screen/outside.ts", `${outsideMarks}\n${outsideDisables}`),
    at(
      "compose/egress.ts",
      `import type { Agent } from "undici";\ndeclare global {\n  var egressConnections: Agent | undefined;\n}\n${egressDisable}`
    ),
    // A test's own brand is its module's alone, so it reaches no other file.
    at(
      "tests/registry/probe.test.ts",
      "declare const brand: unique symbol;\nexport type Branded = { readonly [brand]: true };"
    ),
    at(
      "agent/lib/tests/probe.test.ts",
      "declare function speak(words: string): string;\nexport const said = speak;"
    ),
    // The one declaration file the program reads, as its list names it.
    at("types/raw-assets.d.ts", rawAssets),
    // 5. Another object's `apply`, Reflect's other methods, and `Function` as a type test.
    at(
      "agent/lib/probe.ts",
      "export const f = (list: { apply(x: number): void }) => list.apply(1);"
    ),
    at(
      "agent/lib/probe.ts",
      "export const g = (value: object) => Reflect.getPrototypeOf(value);"
    ),
    at(
      "agent/lib/probe.ts",
      "export const h = (value: unknown) => value instanceof Function;"
    ),
    at(
      "core/probe.ts",
      'import { z } from "zod";\nexport const callable = z.object({ run: z.instanceof(Function) });'
    ),
    at("agent/lib/probe.ts", "export const i = { eval: 1, apply: 2 };"),
    at("agent/lib/tests/probe.test.ts", 'const j = eval("1");'),
    // Reflect's other methods, taken apart by name, call nothing unchecked.
    at(
      "agent/lib/probe.ts",
      "const { getPrototypeOf } = Reflect;\nexport const k = getPrototypeOf;"
    ),
  ],
  invalid: [
    // 1. No `@ts-expect-error`, `@ts-ignore` or `@ts-nocheck` in code that ships, however written.
    refused(
      "agent/lib/probe.ts",
      '// @ts-expect-error -- A string where a number goes.\nexport const x: number = "a";',
      "tsDirective"
    ),
    refused(
      "core/probe.ts",
      "/* @ts-ignore */\nexport const y: number = 1;",
      "tsDirective"
    ),
    refused(
      "compose/probe.ts",
      "// @ts-nocheck\nexport const z = 1;",
      "tsDirective"
    ),
    refused(
      "app/probe.ts",
      "/**\n * @ts-ignore\n */\nexport const a = 1;",
      "tsDirective"
    ),
    // TypeScript reads a directive by its start alone, so words run on after it switch it on too.
    refused(
      "agent/lib/probe.ts",
      '// @ts-ignoreTHIS\nexport const n: number = "a";',
      "tsDirective"
    ),
    refused(
      "core/probe.ts",
      '// @ts-expect-errors-are-fine\nexport const m: number = "a";',
      "tsDirective"
    ),
    // 2. A type-safety rule switched off where the list does not name it.
    refused(
      "agent/lib/probe.ts",
      "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Ours.\nexport const b = (x: unknown) => x as string;",
      "typeSafetyDisable"
    ),
    refused(
      "core/probe.ts",
      "/* oxlint-disable typescript/no-explicit-any */\nexport const c = 1;",
      "typeSafetyDisable"
    ),
    refused(
      "db/probe.ts",
      "// eslint-disable-next-line typescript/no-unsafe-argument -- Ours.\nexport const d = 1;",
      "typeSafetyDisable"
    ),
    refused(
      "web/probe.ts",
      "export const e = 1; // oxlint-disable-line anti-slop/no-widen-then-assert",
      "typeSafetyDisable"
    ),
    // A disable that names no rule switches every rule off, the type-safety ones among them.
    refused(
      "shared/probe.ts",
      "// oxlint-disable-next-line\nexport const f = 1;",
      "typeSafetyDisable"
    ),
    // The listed directive once more than the list names it, and the file's own with new words.
    refused(
      "agent/lib/mode.ts",
      `${modeDisable}\nexport const g = 1;\n${modeDisable}\nexport const h = 2;`,
      "typeSafetyDisable"
    ),
    // The file's own with new words: refused, and the listed one no longer stands there.
    refused(
      "agent/lib/mode.ts",
      "// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Something else.\nexport const i = 1;",
      "typeSafetyDisable",
      "listedGone"
    ),
    // 3. An overload outside the list: its signature and the implementation are checked loosely.
    refused(
      "agent/lib/probe.ts",
      "export function j(a: string): string;\nexport function j(a: unknown) { return a; }",
      "overload"
    ),
    refused(
      "core/probe.ts",
      "export class K { read(a: string): string;\n read(a: unknown) { return a; } }",
      "overload"
    ),
    // One more of a listed overload than the list names.
    refused(
      "agent/lib/registry/define.ts",
      `${toolOverload}\n${toolOverload}\n${toolOverload}\nexport function registeredTool(...registered: unknown[]) { return registered; }\n${rawToolOverload}`,
      "overload"
    ),
    // And one more of `rawDefineTool`'s than its one (batch 7b's integration, PRG250).
    refused(
      "agent/lib/registry/define.ts",
      `${toolOverload}\n${toolOverload}\nexport function registeredTool(...registered: unknown[]) { return registered; }\nexport function rawDefineTool(definition: string): object;\n${rawToolOverload}`,
      "overload"
    ),
    // 4. An ambient declaration outside the list, in each of its forms.
    refused(
      "core/probe.ts",
      "declare const brand: unique symbol;",
      "ambientDeclare"
    ),
    refused(
      "compose/probe.ts",
      "declare global {\n  var probe: number | undefined;\n}",
      "ambientDeclare"
    ),
    refused(
      "agent/lib/probe.ts",
      'declare module "probe" {\n  export const words: string;\n}',
      "ambientDeclare"
    ),
    refused(
      "agent/lib/probe.ts",
      "declare function speak(words: string): string;",
      "ambientDeclare"
    ),
    refused("agent/lib/probe.ts", "declare class Probe {}", "ambientDeclare"),
    refused(
      "agent/lib/probe.ts",
      "export class Probe { declare readonly words: string; }",
      "ambientDeclare"
    ),
    // One more mark in the listed file, and another global in a listed file's own block.
    refused(
      "core/content-screen/outside.ts",
      `${outsideMarks}\ndeclare const forgedMark: unique symbol;\n${outsideDisables}`,
      "ambientDeclare"
    ),
    refused(
      "compose/egress.ts",
      `import type { Agent } from "undici";\ndeclare global {\n  var egressConnections: Agent | undefined;\n  var forged: string;\n}\n${egressDisable}`,
      "ambientDeclare"
    ),
    // A declaration the whole program reads, in a test, a script or an eval: one program checks
    // them all, so a test's augmentation would give eve's session a plain string's door everywhere.
    refused(
      "tests/registry/probe.test.ts",
      `export {};\n${augmentedSession}`,
      "ambientDeclare"
    ),
    refused(
      "agent/lib/tests/probe.test.ts",
      "export {};\ndeclare global {\n  var forged: string;\n}",
      "ambientDeclare"
    ),
    refused(
      "scripts/probe.ts",
      'declare module "*.txt?raw" {\n  const words: string;\n  export default words;\n}',
      "ambientDeclare"
    ),
    refused(
      "evals/probe.eval.ts",
      "export {};\ndeclare global {\n  interface String {\n    forged(): string;\n  }\n}",
      "ambientDeclare"
    ),
    // A declaration file the list does not name, anywhere, and what it declares.
    refused(
      "tests/types/forged.d.ts",
      augmentedSession,
      "ambientDeclare",
      "ambientDeclare"
    ),
    // The listed declaration file with one more declaration, written or by its file's own reading.
    refused(
      "types/raw-assets.d.ts",
      `${rawAssets}\n${augmentedSession}`,
      "ambientDeclare"
    ),
    refused(
      "types/raw-assets.d.ts",
      `${rawAssets}\ninterface Forged {\n  words: string;\n}`,
      "ambientDeclare"
    ),
    // A reference directive pulls more declarations into the whole program.
    refused(
      "tests/registry/probe.test.ts",
      '/// <reference types="forged" />\nexport const x = 1;',
      "ambientDeclare"
    ),
    refused(
      "agent/lib/probe.ts",
      '/// <reference path="../../types/forged.d.ts" />\nexport const y = 1;',
      "ambientDeclare"
    ),
    // 5. A call no type checks: Reflect's apply and construct, a function made from words, eval.
    refused(
      "agent/lib/probe.ts",
      'export const k = (f: (words: string) => void) => Reflect.apply(f, undefined, ["words"]);',
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      "export const l = (C: new () => object) => Reflect.construct(C, []);",
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      'export const m = (C: new () => object) => Reflect["construct"](C, []);',
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      "const { apply } = Reflect;\nexport const n = apply;",
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      'export const o = new Function("return 1");',
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      'export const p = Function("return 1");',
      "dynamicCall"
    ),
    refused("agent/lib/probe.ts", 'export const q = eval("1");', "dynamicCall"),
    refused(
      "agent/lib/probe.ts",
      'export const r = (0, eval)("1");',
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      'export const s = globalThis.eval("1");',
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      'export const t = globalThis["Function"];',
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      "const run = eval;\nexport const u = run;",
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      "const all = globalThis;\nexport const v = (words: string) => all.eval(words);",
      "dynamicCall"
    ),
    refused(
      "agent/lib/probe.ts",
      "const { eval: run } = globalThis;\nexport const w = run;",
      "dynamicCall"
    ),
    // `Function.prototype`'s own loose `call`, which a typed function's `.call` would not be.
    refused(
      "agent/lib/probe.ts",
      'export const y = (f: (words: number) => void) => Function.prototype.call.call(f, undefined, "not a number");',
      "dynamicCall"
    ),
    // Reflect taken whole, so `apply` or `construct` is reached off another name.
    refused(
      "agent/lib/probe.ts",
      'const R = Reflect;\nexport const x = (f: (words: string) => void) => R.apply(f, undefined, ["words"]);',
      "dynamicCall"
    ),
    // 6. A listed escape its file no longer holds: the list only shrinks.
    refused("agent/lib/mode.ts", "export const z = 1;", "listedGone"),
    refused(
      "agent/lib/registry/define.ts",
      `${toolOverload}\nexport function registeredTool(...registered: unknown[]) { return registered; }\n${rawToolOverload}`,
      "listedGone"
    ),
    refused(
      "core/content-screen/outside.ts",
      `declare const screenedMark: unique symbol;\n${outsideDisables}`,
      "listedGone"
    ),
    refused("types/raw-assets.d.ts", "export {};", "listedGone"),
  ],
});
