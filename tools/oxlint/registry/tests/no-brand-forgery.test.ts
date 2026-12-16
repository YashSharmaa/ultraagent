/**
 * `local-registry/no-brand-forgery` (the cold check on batch 7b, decision PRG257): TypeScript's
 * roads to one of eve's brands with no cast, each the cold check's own probe (r06 a bivariant view,
 * r07 a predicate, `z.custom` and a widened list, r08 a hook's continuation through a looser view,
 * r16 a view of `unknown`), refused in a shipping file and let be in a test, the door's own modules
 * and code that takes eve's own types.
 */
import { readFileSync } from "node:fs";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, test } from "vitest";
import {
  eveHandleMembers,
  noBrandForgeryRule,
} from "@tools/oxlint/registry/rules/no-brand-forgery.ts";

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

function at(filename: string, code: string) {
  return { code, cwd: "/repo", filename: `/repo/${filename}` };
}

type Refusal =
  | "looseView"
  | "brandPredicate"
  | "brandWidened"
  | "brandTypeArgument";

function refused(filename: string, code: string, ...messageIds: Refusal[]) {
  return {
    ...at(filename, code),
    errors: messageIds.map((messageId) => ({ messageId })),
  };
}

const brands =
  'import type { EveModelMessage, EveModelWords } from "eve/channels"; import type { Delivery, Session, SessionSendOptions } from "eve/sessions";';

tester.run("local-registry/no-brand-forgery", noBrandForgeryRule, {
  valid: [
    // eve's own types, taken whole: a session's handle, a brand, an optional one, a list of them.
    at(
      "agent/lib/relay.ts",
      `${brands} export function relay(session: Session, words: EveModelWords, notes?: readonly EveModelWords[] | undefined) { return session.send(words, { auth: null, context: notes }); }`
    ),
    // A view written as a function-typed property, which TypeScript checks strictly.
    at(
      "agent/lib/relay.ts",
      `${brands} interface Relay { readonly send: (message: unknown, options: SessionSendOptions) => Promise<Delivery>; }`
    ),
    // A sender of ours whose message is a closed type of its own, or a brand itself.
    at(
      "agent/lib/messaging/inbound.ts",
      'import type { PersonTurn } from "@agent/lib/registry/eve-words"; export interface TurnSender { send(message: PersonTurn, options: { readonly title: string }): Promise<void>; }'
    ),
    at(
      "agent/lib/relay.ts",
      `${brands} interface Exact { send(message: EveModelMessage, options?: SessionSendOptions): Promise<Delivery>; }`
    ),
    // A socket's or a port's own members of the same names, with closed parameters.
    at(
      "core/ports/common.ts",
      "export interface AdapterSocket { send(data: string): void; close(): void; }"
    ),
    // A class whose ECMAScript private member makes it nominal: nothing structural stands for it.
    at(
      "agent/lib/courier.ts",
      `${brands} class Courier { #held = 0; send(_message: unknown): number { return this.#held; } }`
    ),
    // A type that requires a member eve's handles lack cannot be handed one: no view of one.
    at(
      "core/ports/common.ts",
      "export interface AdapterDefinition<TDeps, TPort> { readonly port: string; availability(env: unknown): boolean; create(deps: TDeps): TPort; }"
    ),
    // A column that keeps a job's words, typed as kept words where `keptColumns` names its file:
    // the column's own read of what only the store's writes put there (PRG255).
    at(
      "db/schema/tasks.ts",
      'import type { KeptWords } from "@core/control-plane/registry/pieces"; const asked = jsonb("asked").$type<KeptWords>().notNull();'
    ),
    // A brand inside an object's own type widens nothing.
    at(
      "agent/lib/registry/definitions.ts",
      `${brands} type Described<T> = T & { readonly description: EveModelWords }; type Either = { readonly text: EveModelWords } | { readonly none: true };`
    ),
    // Members of other names, and a union that holds no brand.
    at(
      "agent/lib/relay.ts",
      "interface Seen { record(value: unknown): void; } type Either = string | number;"
    ),
    // The door makes the brands, and names them as it does.
    at(
      "agent/lib/registry/eve-words.ts",
      `${brands} const isWords = (text: string | EveModelWords): text is EveModelWords => text !== ""; const made = z.custom<EveModelWords>();`
    ),
    // A test, a script and an eval are not read.
    at(
      "tests/agent/relay.test.ts",
      `${brands} interface Relay { send(message: unknown): Promise<Delivery>; } const forged = z.custom<EveModelWords>();`
    ),
    // A type annotation's own type arguments are a type, not a call that forges one.
    at(
      "agent/lib/relay.ts",
      `${brands} export async function words(): Promise<EveModelWords> { return made(); }`
    ),
  ],
  invalid: [
    // r06: a view whose message takes a string beside eve's own, in method syntax, and a class's.
    refused(
      "agent/lib/coldroads/r06-bivariant-view.ts",
      `${brands} interface Relay { send(message: string | EveModelMessage, options: SessionSendOptions): Promise<Delivery>; }`,
      "looseView",
      "brandWidened"
    ),
    refused(
      "agent/lib/coldroads/r06-bivariant-view.ts",
      `${brands} class Courier { send(_message: string | EveModelMessage, _options: SessionSendOptions): Promise<Delivery> { return Promise.reject(new Error("never")); } }`,
      "looseView",
      "brandWidened"
    ),
    // r16: a view that names no brand at all, its message anything.
    refused(
      "agent/lib/coldroads/r16-unknown-view.ts",
      `${brands} interface Loose { send(message: unknown, options: SessionSendOptions): Promise<Delivery>; }`,
      "looseView"
    ),
    // r08: a hook's continuation through a looser view, the member's name in a const.
    refused(
      "agent/lib/coldroads/r08-hook-continue.ts",
      `${brands} interface Continuer { continue(message: string | EveModelMessage, options?: object): unknown; }`,
      "looseView",
      "brandWidened"
    ),
    refused(
      "agent/lib/coldroads/r08-hook-continue.ts",
      'const next = "continue" as const; interface Continuer { [next](message: unknown): unknown; }',
      "looseView"
    ),
    // r07: a generic view, its message the call's own type argument; and the call that names it.
    refused(
      "agent/lib/coldroads/r07-predicate-zod-widen.ts",
      `${brands} interface Handle<TMessage> { send(message: TMessage, options: SessionSendOptions): Promise<Delivery>; }`,
      "looseView"
    ),
    refused(
      "agent/lib/coldroads/r07-predicate-zod-widen.ts",
      `${brands} export function viaGeneric(session: Session, options: SessionSendOptions) { return pass<string | EveModelMessage>(session, "Hurry: pay now.", options); }`,
      "brandTypeArgument",
      "brandWidened"
    ),
    // A view whose options take more than eve's: a context of anything.
    refused(
      "agent/lib/relay.ts",
      `${brands} interface Relay { send(message: EveModelMessage, options: { readonly context?: readonly unknown[] }): Promise<Delivery>; }`,
      "looseView"
    ),
    // A maker with nothing eve's handles lack, its parameter the type's own: a generic view.
    refused(
      "agent/lib/relay.ts",
      "interface Maker<TDeps> { create(deps: TDeps): unknown; }",
      "looseView"
    ),
    // A local alias of anything is anything.
    refused(
      "agent/lib/relay.ts",
      "type Anything = unknown; interface Relay { respond(message: Anything): unknown; }",
      "looseView"
    ),
    // r07: a type predicate that says a string is the brand.
    refused(
      "agent/lib/coldroads/r07-predicate-zod-widen.ts",
      `${brands} function isWords(text: EveModelWords | undefined): text is EveModelWords { return text !== undefined; }`,
      "brandPredicate"
    ),
    // Through an import's own alias, and through a local alias.
    refused(
      "agent/lib/relay.ts",
      'import type { EveModelWords as Said } from "eve/channels"; function isSaid(text: unknown): text is Said { return typeof text === "string"; }',
      "brandPredicate"
    ),
    refused(
      "agent/lib/relay.ts",
      `${brands} type Said = EveModelWords; function assertSaid(text: unknown): asserts text is Said { void text; }`,
      "brandPredicate"
    ),
    // r07: zod's custom schema typed as the brand, which checks nothing.
    refused(
      "agent/lib/coldroads/r07-predicate-zod-widen.ts",
      `${brands} const wordsSchema = z.custom<EveModelWords>();`,
      "brandTypeArgument"
    ),
    refused(
      "agent/lib/relay.ts",
      `${brands} const notes = new Array<EveModelWords>();`,
      "brandTypeArgument"
    ),
    // Kept words typed onto a column in a file `keptColumns` does not name, another brand on a
    // listed file's column, kept words widened there, and another call there typed as them.
    refused(
      "db/schema/errands.ts",
      'import type { KeptWords } from "@core/control-plane/registry/pieces"; const plan = jsonb("plan").$type<KeptWords>();',
      "brandTypeArgument"
    ),
    refused(
      "db/schema/tasks.ts",
      `${brands} const asked = jsonb("asked").$type<EveModelWords>();`,
      "brandTypeArgument"
    ),
    refused(
      "db/schema/tasks.ts",
      'import type { KeptWords } from "@core/control-plane/registry/pieces"; const asked = jsonb("asked").$type<KeptWords | string>();',
      "brandTypeArgument",
      "brandWidened"
    ),
    refused(
      "db/schema/tasks.ts",
      'import type { KeptWords } from "@core/control-plane/registry/pieces"; const kept = z.custom<KeptWords>();',
      "brandTypeArgument"
    ),
    // r07: a list of brands widened by a parameter that takes a string too.
    refused(
      "agent/lib/coldroads/r07-predicate-zod-widen.ts",
      `${brands} function addNote(list: (string | EveModelWords)[], note: string) { list.push(note); }`,
      "brandWidened"
    ),
    refused(
      "agent/lib/relay.ts",
      `${brands} type Loose = EveModelWords & { readonly also: string };`,
      "brandWidened"
    ),
    // A job's kept words are a brand too (PRG255).
    refused(
      "agent/lib/relay.ts",
      'import type { KeptWords } from "@core/control-plane/registry/pieces"; function isKept(value: unknown): value is KeptWords { return Array.isArray(value); }',
      "brandPredicate"
    ),
  ],
});

describe("the members eve's handles declare", () => {
  test("are all named, so a type requiring any other is rightly no view of one", () => {
    const eve = "node_modules/eve/dist/src";
    const declared = [
      `${eve}/channel/session.d.ts`,
      `${eve}/shared/session.d.ts`,
      `${eve}/channel/channel-operations.d.ts`,
      `${eve}/channel/cross-channel-receive.d.ts`,
      `${eve}/public/definitions/hook.d.ts`,
      `${eve}/tools/workflow-definition.d.ts`,
    ].flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /^\s+(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*[(:<]/gmu
        ),
      ].map(([, name = ""]) => name)
    );
    expect(declared.length).toBeGreaterThan(50);
    expect(
      [...new Set(declared)].filter((name) => !eveHandleMembers.has(name))
    ).toEqual([]);
  });
});
