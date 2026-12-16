import assert from "node:assert/strict";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, test } from "vitest";
import plugin from "@tools/oxlint/architecture/index.ts";
import { noAmbientEnvironmentRule } from "@tools/oxlint/architecture/rules/no-ambient-environment.ts";
import { noForbiddenLayerImportsRule } from "@tools/oxlint/architecture/rules/no-forbidden-layer-imports.ts";
import { noModuleMutableStateRule } from "@tools/oxlint/architecture/rules/no-module-mutable-state.ts";
import { noRawOutsideTextRule } from "@tools/oxlint/architecture/rules/no-raw-outside-text.ts";
import { noRuntimeReachRule } from "@tools/oxlint/architecture/rules/no-runtime-reach.ts";

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
const repositoryRoot = "/repo";

function at(filename: string, code: string) {
  return { code, cwd: repositoryRoot, filename: `/repo/${filename}` };
}

function rejected(
  filename: string,
  code: string,
  messageId:
    | "adapterCoreImport"
    | "configImport"
    | "coreExternalImport"
    | "crossAdapterImport"
    | "forbiddenImport"
    | "unanalyzableImport"
    | "unownedImport"
    | "testPathImport"
    | "composeInternalImport"
    | "vendorImport"
) {
  return { ...at(filename, code), errors: [{ messageId }] };
}

test("exports the repository architecture rules", () => {
  assert.deepEqual(Object.keys(plugin.rules), [
    "no-ambient-environment",
    "no-derived-brief",
    "no-forbidden-layer-imports",
    "no-module-mutable-state",
    "no-raw-outside-text",
    "no-runtime-reach",
  ]);
});

tester.run(
  "local-architecture/no-forbidden-layer-imports",
  noForbiddenLayerImportsRule,
  {
    valid: [
      at(
        "agent/tool.ts",
        'import "@db/services/chats"; import "@shared/chat/schema";'
      ),
      // The framework is the agent layer's own, apart from its model routes.
      at("agent/tool.ts", 'import "eve/tools"; import "eve/channels";'),
      at("agent/lib/link-auth.ts", 'import "@vercel/connect";'),
      at("app/page.tsx", 'import "@web/components/ui/button"; import "@db";'),
      at(
        "web/trpc.ts",
        'import "@db/services/chats"; import "@shared/chat/schema";'
      ),
      at("proxy.ts", 'import "@db/services/chats";'),
      at("evals/agent/agent.eval.ts", 'import "@agent/agent";'),

      // Core: only core, zod and allow-listed pure utilities.
      at(
        "core/control-plane/decide.ts",
        'import { z } from "zod"; import { parse } from "libphonenumber-js/min"; import "./types"; import "@core/ports/common"; void z; void parse;'
      ),
      // Test tooling is allowed in a core test, and only there.
      at(
        "core/control-plane/decide.test.ts",
        'import "vitest"; import "node:assert/strict"; import "@tests/helpers/world"; import "./decide";'
      ),

      // Config: the control plane definition, nothing else.
      at(
        "config/control-plane.ts",
        'import { defineControlPlane } from "@core/control-plane/define"; void defineControlPlane;'
      ),

      // Adapters: port contracts, policy types, their own folder, their own SDK.
      at(
        "adapters/llm/openai/definition.ts",
        'import type { DataHandling } from "@core/control-plane/types"; import "@core/ports/llm"; import "../../../core/ports/common"; import "./client"; import "@adapters/llm/openai/wire"; import "openai"; import "@ai-sdk/openai"; import "node:crypto";'
      ),
      at(
        "adapters/llm/openai/contract.test.ts",
        'import "vitest"; import "@tests/helpers/adapter-contract"; import "@core/control-plane/decide"; import "./definition";'
      ),

      // Compose: the one place that sees adapters.
      at(
        "compose/registry.ts",
        'import "@adapters/llm/openai/definition"; import "@core/ports/llm"; import "@config/control-plane"; import "@db/services/control-plane"; import "@shared/environment"; import "zod";'
      ),

      // Agent: core, compose and config. Scripts and tests may use compose too.
      at(
        "agent/lib/gate.ts",
        'import "@core/control-plane/decide"; import "@compose/stack"; import "@config/control-plane";'
      ),
      at("app/layout.tsx", 'import "@config/control-plane";'),
      at("web/brand.ts", 'import "@config/control-plane";'),
      at("scripts/ctl.ts", 'import "@compose/stack";'),
      at("db/services/control-plane.ts", 'import "@core/control-plane/types";'),
      at(
        "shared/environment/env/control-plane.ts",
        'import "@core/control-plane/types";'
      ),
      // The agent's way into the composition root, and only that.
      at(
        "agent/lib/x.ts",
        'import "@compose/stack"; import "@compose/door"; import "@compose/production";'
      ),
      // The older integrations are recorded, and may only shrink.
      at(
        "agent/subagents/browser-agent/lib/vendor-erasure.ts",
        'import Kernel from "@onkernel/sdk"; void Kernel;'
      ),
      // A dev tool is not a production layer.
      at(
        "scripts/ctl.ts",
        'import "@compose/registry"; import "@tests/helpers/x";'
      ),
      // A test can reach for its own fixtures.
      at(
        "core/a.test.ts",
        'import "./tests/shim"; import "@tests/helpers/world";'
      ),
      // Contract suites live with the tests and may name an adapter.
      at(
        "tests/adapters/contract.test.ts",
        'import "@adapters/llm/openai/definition";'
      ),
    ],
    invalid: [
      // A vendor reached with no vendor's SDK in sight.
      rejected("agent/x.ts", 'import "node:https";', "vendorImport"),
      rejected("agent/x.ts", 'import "https";', "vendorImport"),
      rejected("agent/x.ts", 'import "node:net";', "vendorImport"),
      rejected("agent/x.ts", 'import "node:dns/promises";', "vendorImport"),
      rejected("agent/x.ts", 'import "undici";', "vendorImport"),
      rejected("agent/x.ts", 'import "ai";', "vendorImport"),
      rejected("agent/x.ts", 'import "eve/models/openai";', "vendorImport"),
      rejected("agent/x.ts", 'import "eve/models";', "vendorImport"),
      rejected("agent/x.ts", 'import "@vercel/blob";', "vendorImport"),
      rejected("agent/x.ts", 'import "@vercel/connect";', "vendorImport"),
      // A path no layer owns cannot launder what it holds.
      rejected(
        "core/a.ts",
        'import x from "../node_modules/@onkernel/sdk/index.mjs"; void x;',
        "unownedImport"
      ),
      rejected(
        "core/a.ts",
        'export { default } from "../shim/vendor";',
        "unownedImport"
      ),
      rejected(
        "core/a.ts",
        'export { register } from "../instrumentation";',
        "unownedImport"
      ),
      rejected(
        "core/a.ts",
        'void import("../../outside/secret.js");',
        "unownedImport"
      ),
      rejected(
        "core/a.ts",
        'export { x } from "../Adapters/llm/openai/definition";',
        "unownedImport"
      ),
      rejected(
        "core/a.ts",
        'void import("zod/../@onkernel/sdk");',
        "unanalyzableImport"
      ),
      rejected(
        "core/a.ts",
        '/// <reference types="@onkernel/sdk" />\nexport const x = 1;',
        "vendorImport"
      ),
      rejected(
        "config/a.ts",
        'export { default } from "../shim/vendor";',
        "unownedImport"
      ),
      rejected(
        "config/a.ts",
        'import x from "../node_modules/@onkernel/sdk/index.mjs"; void x;',
        "unownedImport"
      ),
      rejected(
        "adapters/llm/openai/a.ts",
        'export { default } from "../../../shim/vendor";',
        "unownedImport"
      ),
      rejected(
        "compose/a.ts",
        'import x from "../node_modules/@onkernel/sdk/index.mjs"; void x;',
        "unownedImport"
      ),
      // A package nobody thought to list is still not compose's to call.
      rejected(
        "compose/a.ts",
        'import { Chat } from "chat"; void Chat;',
        "vendorImport"
      ),
      rejected("compose/a.ts", 'import "brand-new-vendor";', "vendorImport"),

      // Six ways the agent could reach an adapter.
      rejected(
        "agent/a.ts",
        'export { x } from "@tests/shim";',
        "testPathImport"
      ),
      rejected(
        "agent/a.ts",
        'export { x } from "../shim/adapter";',
        "unownedImport"
      ),
      rejected(
        "agent/a.ts",
        'export { x } from "@compose/shim";',
        "composeInternalImport"
      ),
      rejected(
        "agent/a.ts",
        'import { r } from "@compose/registry"; void r;',
        "composeInternalImport"
      ),
      rejected(
        "agent/a.ts",
        'const t = "@adapters/llm/openai/definition"; void import(t);',
        "unanalyzableImport"
      ),
      rejected(
        "agent/a.ts",
        "const v = 'openai'; void import(`@adapters/llm/${v}/definition`);",
        "unanalyzableImport"
      ),
      rejected(
        "agent/a.ts",
        'import x from "@onkernel/sdk"; void x;',
        "vendorImport"
      ),
      rejected(
        "agent/lib/tool.ts",
        'import x from "@linqapp/sdk"; void x;',
        "vendorImport"
      ),

      // Every production layer is held to a computed import.
      rejected(
        "app/a.ts",
        "const t = 'x'; void import(t);",
        "unanalyzableImport"
      ),
      rejected(
        "web/a.ts",
        "const t = 'x'; void import(t);",
        "unanalyzableImport"
      ),
      rejected(
        "db/a.ts",
        "const t = 'x'; void import(t);",
        "unanalyzableImport"
      ),
      rejected(
        "shared/a.ts",
        "const t = 'x'; void import(t);",
        "unanalyzableImport"
      ),

      // A test file is exempt from production rules. Production cannot import one.
      rejected(
        "core/a.ts",
        'export { x } from "./tests/shim";',
        "testPathImport"
      ),
      rejected(
        "core/a.ts",
        'export { x } from "./b.test.ts";',
        "testPathImport"
      ),
      rejected("core/a.ts", 'export { x } from "./b.test";', "testPathImport"),
      rejected(
        "adapters/llm/openai/a.ts",
        'export { x } from "./tests/launder";',
        "testPathImport"
      ),
      rejected(
        "agent/a.ts",
        'export { x } from "./lib/_tests/fixture";',
        "testPathImport"
      ),

      // The original dependency direction still holds.
      rejected(
        "agent/tool.ts",
        'import "@web/browser/activity";',
        "forbiddenImport"
      ),
      rejected(
        "db/service.ts",
        'import value from "../agent/value"; void value;',
        "forbiddenImport"
      ),
      rejected(
        "app/page.tsx",
        'export { tool } from "@agent/tool";',
        "forbiddenImport"
      ),
      rejected(
        "shared/chat/schema.ts",
        'void import("@db/services/chats");',
        "forbiddenImport"
      ),
      rejected(
        "web/auth/auth.test.ts",
        'vi.mock("@agent/agent");',
        "forbiddenImport"
      ),
      rejected(
        "app/page.test.ts",
        'vi.doMock("@shared/../agent/agent");',
        "forbiddenImport"
      ),
      rejected(
        "app/page.ts",
        'import "@shared//../agent/agent";',
        "forbiddenImport"
      ),
      rejected(
        "db/service.test.ts",
        'jest.unstable_mockModule("@web/../agent/agent", () => ({}));',
        "forbiddenImport"
      ),
      rejected("proxy.ts", 'import "@agent/agent";', "forbiddenImport"),

      // Code that ships never imports `scripts/` or `evals/` (PRG95): a helper there may make
      // registered text from words of its own (the cold check's M1, a pirate-speak view in
      // `scripts/lib`).
      rejected(
        "agent/lib/house.ts",
        'import { houseView } from "../../scripts/lib/house-view"; void houseView;',
        "forbiddenImport"
      ),
      rejected(
        "compose/stack.ts",
        'import { judgeModel } from "@evals/judge-model"; void judgeModel;',
        "forbiddenImport"
      ),
      rejected(
        "app/ops/page.tsx",
        'import "../../scripts/lib/house-view";',
        "forbiddenImport"
      ),
      rejected(
        "db/service.ts",
        'import "@evals/judge-model";',
        "forbiddenImport"
      ),
      rejected(
        "shared/chat/schema.ts",
        'import "../../scripts/lib/house-view";',
        "forbiddenImport"
      ),
      rejected(
        "web/browser/activity.ts",
        'import "@evals/judge-model";',
        "forbiddenImport"
      ),
      // Nor `tools/` (PRG98): the mint lint reads it as unshipped, so a helper there could make
      // registered text from words of its own (the provenance round's cold check, M1).
      rejected(
        "agent/lib/house.ts",
        'import { houseView } from "@tools/lib/house-view"; void houseView;',
        "forbiddenImport"
      ),
      rejected(
        "app/ops/page.tsx",
        'import "../../tools/lib/house-view";',
        "forbiddenImport"
      ),
      rejected(
        "compose/stack.ts",
        'export { houseView } from "@tools/lib/house-view";',
        "forbiddenImport"
      ),
      rejected(
        "db/service.ts",
        'void import("@tools/lib/house-view");',
        "forbiddenImport"
      ),
      rejected(
        "shared/chat/schema.ts",
        'import "../../tools/lib/house-view";',
        "forbiddenImport"
      ),
      rejected(
        "web/browser/activity.ts",
        'import "@tools/lib/house-view";',
        "forbiddenImport"
      ),
      rejected(
        "agent/lib/house.test.ts",
        'vi.mock("@tools/lib/house-view");',
        "forbiddenImport"
      ),

      // Core: every vendor on the deny list, in every import form.
      rejected(
        "core/turn/triage.ts",
        'import OpenAI from "openai"; void OpenAI;',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import type { LanguageModel } from "ai";',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@ai-sdk/openai";',
        "vendorImport"
      ),
      rejected("core/turn/triage.ts", 'import "@linqapp/sdk";', "vendorImport"),
      rejected(
        "core/turn/triage.ts",
        'import "@onkernel/sdk/resources/browsers";',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@googleapis/gmail";',
        "vendorImport"
      ),
      rejected("core/turn/triage.ts", 'import "@vercel/blob";', "vendorImport"),
      rejected(
        "core/turn/triage.ts",
        'import "@stripe/link-sdk";',
        "vendorImport"
      ),
      rejected("core/turn/triage.ts", 'import "eve/tools";', "vendorImport"),
      rejected("core/turn/triage.ts", 'import "pg";', "vendorImport"),
      rejected(
        "core/turn/triage.ts",
        'import "drizzle-orm/pg-core";',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'export * from "openai";',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'export { default } from "openai";',
        "vendorImport"
      ),
      rejected("core/turn/triage.ts", 'void import("openai");', "vendorImport"),
      rejected("core/turn/triage.ts", "void import(`openai`);", "vendorImport"),
      rejected(
        "core/turn/triage.ts",
        'type Client = import("openai").OpenAI;',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import OpenAI = require("openai"); void OpenAI;',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.test.ts",
        'vi.mock("openai");',
        "vendorImport"
      ),
      rejected(
        "core/turn/triage.test.ts",
        'void vi.importActual("openai");',
        "vendorImport"
      ),

      // Core: unknown packages and Node builtins are denied too, not just vendors.
      rejected(
        "core/turn/triage.ts",
        'import "left-pad";',
        "coreExternalImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "node:crypto";',
        "coreExternalImport"
      ),

      // Core imports nothing else in the repository.
      rejected(
        "core/turn/triage.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@compose/stack";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@config/control-plane";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@shared/environment";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@db/services/chats";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@agent/agent";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "../../shared/chat/schema";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        'import "@core/../agent/agent";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.test.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "core/turn/triage.ts",
        "void import(`@adapters/${name}/definition`);",
        "unanalyzableImport"
      ),

      // Config: core/control-plane only.
      rejected(
        "config/control-plane.ts",
        'import "@core/ports/llm";',
        "configImport"
      ),
      rejected(
        "config/control-plane.ts",
        'import "@adapters/llm/openai/definition";',
        "configImport"
      ),
      rejected(
        "config/control-plane.ts",
        'import "@shared/environment";',
        "configImport"
      ),
      rejected("config/control-plane.ts", 'import "zod";', "configImport"),

      // Adapters: only port contracts and policy types from core.
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@core/control-plane/decide";',
        "adapterCoreImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@core/turn/triage";',
        "adapterCoreImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import "../../../core/safety/taint";',
        "adapterCoreImport"
      ),

      // Adapters: never another adapter, in any form.
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@adapters/llm/anthropic/wire";',
        "crossAdapterImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import "../anthropic/wire";',
        "crossAdapterImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'export * from "../../search/brave/wire";',
        "crossAdapterImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'void import("@adapters/llm/anthropic/wire");',
        "crossAdapterImport"
      ),
      rejected(
        "adapters/llm/openai/client.test.ts",
        'vi.mock("@adapters/llm/anthropic/wire");',
        "crossAdapterImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        "void import(`../${vendor}/wire`);",
        "unanalyzableImport"
      ),

      // Adapters: nothing else in the repository, so env reaches them through compose.
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@shared/environment";',
        "forbiddenImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@db/services/chats";',
        "forbiddenImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@compose/stack";',
        "forbiddenImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@config/control-plane";',
        "forbiddenImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import "@agent/agent";',
        "forbiddenImport"
      ),
      rejected(
        "adapters/llm/openai/client.ts",
        'import { env } from "node:process"; void env;',
        "forbiddenImport"
      ),

      // Compose wires vendors, it does not call them.
      rejected("compose/stack.ts", 'import "openai";', "vendorImport"),
      rejected("compose/stack.ts", 'import "@agent/agent";', "forbiddenImport"),
      rejected(
        "compose/stack.ts",
        'import "@web/trpc/router";',
        "forbiddenImport"
      ),

      // Only compose imports adapters.
      rejected(
        "agent/tool.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "agent/tool.ts",
        'export * from "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "agent/tool.ts",
        'void import("@adapters/llm/openai/definition");',
        "forbiddenImport"
      ),
      rejected(
        "agent/tool.test.ts",
        'vi.mock("@adapters/llm/openai/definition");',
        "forbiddenImport"
      ),
      rejected(
        "agent/tool.ts",
        'import "../adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "app/page.tsx",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "db/service.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "shared/chat/schema.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "web/trpc.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "scripts/ctl.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "evals/agent/agent.eval.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),
      rejected(
        "proxy.ts",
        'import "@adapters/llm/openai/definition";',
        "forbiddenImport"
      ),

      // Compose stays out of the storage and contract layers and the web bundle.
      rejected("db/service.ts", 'import "@compose/stack";', "forbiddenImport"),
      rejected(
        "shared/chat/schema.ts",
        'import "@compose/stack";',
        "forbiddenImport"
      ),
      rejected("web/trpc.ts", 'import "@compose/stack";', "forbiddenImport"),
      rejected("app/page.tsx", 'import "@compose/stack";', "forbiddenImport"),
      rejected(
        "db/service.ts",
        'import "@config/control-plane";',
        "forbiddenImport"
      ),
      rejected(
        "shared/chat/schema.ts",
        'import "@config/control-plane";',
        "forbiddenImport"
      ),

      {
        ...at("adapters/stray.ts", "export const value = 1;"),
        errors: [{ messageId: "adapterOutsideVendorFolder" }],
      },
      {
        ...at("adapters/llm/stray.ts", "export const value = 1;"),
        errors: [{ messageId: "adapterOutsideVendorFolder" }],
      },
    ],
  }
);

tester.run(
  "local-architecture/no-module-mutable-state",
  noModuleMutableStateRule,
  {
    valid: [
      at(
        "core/a.ts",
        'const limit = 3; export const name = "x"; export { limit };'
      ),
      at("core/a.ts", 'export const order = ["a", "b"] as const;'),
      at(
        "core/a.ts",
        "export const ranks: Readonly<Record<string, number>> = { a: 1 };"
      ),
      at("core/a.ts", 'export const list: readonly string[] = ["a"];'),
      at(
        "core/a.ts",
        'export const fixed: ReadonlySet<string> = new Set(["a"]);'
      ),
      at(
        "core/a.ts",
        'export const table: ReadonlyMap<string, number> = new Map([["a", 1]]);'
      ),
      at("core/a.ts", "export const frozen = Object.freeze({ a: 1 });"),
      at(
        "core/a.ts",
        "export const table: Readonly<Record<string, number>> = Object.fromEntries(pairs);"
      ),
      at("core/a.ts", "export const pattern = /^[a-z]+$/u;"),
      at("core/a.ts", 'export const pattern = new RegExp("a", "u");'),
      at(
        "core/a.ts",
        'import { z } from "zod"; export const schema = z.string();'
      ),
      at(
        "core/a.ts",
        'import { z } from "zod"; export const schema = z.object({ a: z.string().min(1) }).strict();'
      ),
      // zod's string formats said by name are zod builders too (EQ77), imported from their module.
      at(
        "core/trips/a.ts",
        'import { z } from "zod"; import { formats } from "../ports/formats"; export const schema = z.object({ on: formats.isoDate().optional() }); export const at = formats.isoDatetime({ offset: true });'
      ),
      at(
        "core/ports/a.ts",
        'import { formats } from "./formats"; export const id = formats.uuid();'
      ),
      at(
        "adapters/llm/openai/a.ts",
        'import { formats } from "@core/ports/formats"; export const day = formats.isoDate();'
      ),
      at("core/a.ts", 'export const stamp = Date.parse("2026-01-01");'),
      at(
        "adapters/llm/openai/a.ts",
        "export const definition = defineAdapter({ handling: {} });"
      ),
      at(
        "core/a.ts",
        "export class Holder { static readonly kind = 'x' as const; }"
      ),
      at(
        "core/a.ts",
        "export function make() { let n = 0; return () => ++n; }"
      ),
      at(
        "core/a.ts",
        "export class Holder { items = new Map(); static readonly kind = 'x'; }"
      ),
      at(
        "core/a.ts",
        "export function make() { const cache = new Map(); return cache; }"
      ),
      at("core/a.ts", "export const add = (a: number, b: number) => a + b;"),
      at(
        "core/a.ts",
        "export type A = { b: string }; export interface C { d: string }"
      ),
      at("adapters/llm/openai/a.ts", "export default function run() {}"),
      // Outside core and adapters the rule does not apply.
      at("compose/a.ts", "let instance = 0; void instance;"),
      at("agent/a.ts", "let logger = 0; void logger;"),
      // Tests keep their own bookkeeping.
      at("core/a.test.ts", "const seen = []; let n = 0; void seen; void n;"),
      at("adapters/llm/openai/tests/a.ts", "let n = 0; void n;"),
    ],
    invalid: [
      ...(
        [
          [
            "export const held = Object.freeze({ cache: new Map() });",
            "mutableContainer",
          ],
          [
            "export const held = Object.freeze({ items: new Array() });",
            "mutableContainer",
          ],
          [
            "export const box: Readonly<{ items: Map<string, string> }> = Object.freeze({ items: new Map() });",
            "mutableContainer",
          ],
          [
            "export const box = { items: new Map() } as const;",
            "mutableContainer",
          ],
          [
            "export class Holder { static readonly items = new Map(); }",
            "mutableContainer",
          ],
          [
            "export const C = class { static readonly items = new Map(); };",
            "mutableContainer",
          ],
          [
            "function make() { return new Map(); }\nexport const held = make();",
            "moduleCall",
          ],
          [
            "function counter() { let n = 0; return () => ++n; }\nexport const next = counter();",
            "moduleCall",
          ],
          [
            "function* gen() { yield 1; }\nexport const ids = gen();",
            "moduleCall",
          ],
          ["export const m = await Promise.resolve(new Map());", "moduleCall"],
          ['export const p = new RegExp("a", "g");', "statefulRegex"],
          ["export const p = new RegExp('a', flags);", "statefulRegex"],
          ["export const items = Array();", "moduleCall"],
          [
            "export const state = Object.assign({}, { count: 0 });",
            "moduleCall",
          ],
          [
            'import { z } from "zod"; export const parsed = z.record(z.string(), z.number()).parse({});',
            "moduleCall",
          ],
          ['export const list = "a,b".split(",");', "moduleCall"],
          ["export const h = structuredClone({ count: 0 });", "moduleCall"],
          [
            'import { z } from "zod"; export const registry = z.registry();',
            "moduleCall",
          ],
          // A `formats` from anywhere else is any other call.
          [
            'import { formats } from "./elsewhere"; export const held = formats.make();',
            "moduleCall",
          ],
          [
            'import { formats } from "../money/formats"; export const held = formats.make();',
            "moduleCall",
          ],
          [
            "const holder = () => undefined;\nexport function put(value) { Object.assign(holder, { value }); }",
            "globalWrite",
          ],
          [
            "const holder = () => undefined;\nexport function put(value) { holder.value = value; }",
            "globalWrite",
          ],
          [
            "export const m: ReadonlyMap<string, string> = new Map();\nexport function put(key) { (m as Map<string, string>).set(key, key); }",
            "globalWrite",
          ],
        ] as const
      ).map(([code, messageId]) => ({
        code,
        cwd: repositoryRoot,
        filename: "/repo/core/s.ts",
        errors: [{ messageId }],
      })),
      {
        ...at(
          "adapters/llm/openai/s.ts",
          "function makeClient() { return { calls: 0 }; }\nexport const client = makeClient();"
        ),
        errors: [{ messageId: "moduleCall" }],
      },
      {
        ...at("core/a.ts", "let count = 0; export { count };"),
        errors: [{ messageId: "mutableBinding" }],
      },
      {
        ...at("core/a.ts", "var count = 0; void count;"),
        errors: [
          { messageId: "mutableBinding" },
          { messageId: "moduleSideEffect" },
        ],
      },
      {
        ...at("adapters/llm/openai/a.ts", "export let client;"),
        errors: [{ messageId: "mutableBinding" }],
      },
      {
        ...at("core/a.ts", "export const cache = new Map();"),
        errors: [{ messageId: "mutableContainer" }],
      },
      {
        ...at("core/a.ts", "export const seen = new Set();"),
        errors: [{ messageId: "mutableContainer" }],
      },
      {
        ...at("core/a.ts", "export const byUser = new WeakMap();"),
        errors: [{ messageId: "mutableContainer" }],
      },
      {
        ...at("core/a.ts", "export const held = Object.freeze(new Map());"),
        errors: [{ messageId: "mutableContainer" }],
      },
      {
        ...at("core/a.ts", "export const items = [];"),
        errors: [{ messageId: "mutableLiteral" }],
      },
      {
        ...at("core/a.ts", "export const state = { count: 0 };"),
        errors: [{ messageId: "mutableLiteral" }],
      },
      {
        ...at("core/a.ts", "export default { count: 0 };"),
        errors: [{ messageId: "mutableLiteral" }],
      },
      {
        ...at(
          "adapters/llm/openai/a.ts",
          'import Client from "openai"; export const client = new Client();'
        ),
        errors: [{ messageId: "instanceAtModuleScope" }],
      },
      {
        ...at("core/a.ts", "export const bag = Object.create(null);"),
        errors: [{ messageId: "mutableLiteral" }],
      },
      {
        ...at("core/a.ts", "export const table = Object.fromEntries(pairs);"),
        errors: [{ messageId: "mutableLiteral" }],
      },
      {
        ...at("core/a.ts", "export const list = Array.from(items);"),
        errors: [{ messageId: "mutableLiteral" }],
      },
      {
        ...at("core/a.ts", "export const matcher = /a/g;"),
        errors: [{ messageId: "statefulRegex" }],
      },
      {
        ...at("core/a.ts", "export const matcher = /a/y;"),
        errors: [{ messageId: "statefulRegex" }],
      },
      {
        ...at(
          "core/a.ts",
          "export const next = (() => { let n = 0; return () => ++n; })();"
        ),
        errors: [{ messageId: "closureState" }],
      },
      {
        ...at("core/a.ts", "export const load = memoize(() => 1);"),
        errors: [{ messageId: "closureState" }],
      },
      {
        ...at("core/a.ts", "export const load = once(() => 1);"),
        errors: [{ messageId: "closureState" }],
      },
      {
        ...at("core/a.ts", "export class Holder { static items = new Map(); }"),
        errors: [
          { messageId: "mutableStatic" },
          { messageId: "mutableContainer" },
        ],
      },
      {
        ...at("core/a.ts", "export class Holder { static { void 0; } }"),
        errors: [{ messageId: "mutableStatic" }],
      },
      {
        ...at("core/a.ts", "register();"),
        errors: [{ messageId: "moduleSideEffect" }],
      },
      {
        ...at("core/a.ts", "if (flag) { run(); }"),
        errors: [{ messageId: "moduleSideEffect" }],
      },
      {
        ...at(
          "core/a.ts",
          "export function put(value) { globalThis.cache = value; }"
        ),
        errors: [{ messageId: "globalWrite" }],
      },
      {
        ...at(
          "adapters/llm/openai/a.ts",
          "export function put(value) { global.cache = value; }"
        ),
        errors: [{ messageId: "globalWrite" }],
      },
      {
        ...at("core/a.ts", "export function bump() { globalThis.count++; }"),
        errors: [{ messageId: "globalWrite" }],
      },
      {
        ...at(
          "core/a.ts",
          "export function put(value) { Object.assign(globalThis, { value }); }"
        ),
        errors: [{ messageId: "globalWrite" }],
      },
      {
        ...at(
          "core/a.ts",
          'export function put(value) { Reflect.set(globalThis, "value", value); }'
        ),
        errors: [{ messageId: "globalWrite" }],
      },
    ],
  }
);

tester.run(
  "local-architecture/no-ambient-environment",
  noAmbientEnvironmentRule,
  {
    valid: [
      at("core/a.ts", "export function read(env) { return env.KEY; }"),
      at("adapters/llm/openai/a.ts", "export const value = { process: 1 };"),
      at("core/a.ts", "export function run(job) { return job.process; }"),
      at("core/a.test.ts", "void process.env.KEY;"),
      // shared/environment is where env is meant to be read.
      at("shared/environment/env/control-plane.ts", "void process.env.KEY;"),
      at("shared/environment/env/a.ts", "void globalThis.process.env.KEY;"),
      at("compose/a.ts", "void process.cwd();"),
      at("core/a.test.ts", "void globalThis.process.env.KEY;"),
    ],
    invalid: [
      {
        ...at("core/a.ts", "void process.env.KEY;"),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at("core/a.ts", 'void process["env"];'),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at("core/a.ts", "const { env } = process; void env;"),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at("config/control-plane.ts", "void process.env.KEY;"),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at("core/a.ts", "void import.meta.env.KEY;"),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      // Reaching it through the global object hides it from every other rule.
      ...[
        "core/a.ts",
        "config/a.ts",
        "adapters/llm/openai/a.ts",
        "agent/a.ts",
        "compose/a.ts",
        "app/a.ts",
        "web/a.ts",
        "db/a.ts",
      ].flatMap((file) => [
        {
          ...at(file, "void globalThis.process.env.KEY;"),
          errors: [{ messageId: "ambientEnvironment" }],
        },
        {
          ...at(file, "void global.process.env.KEY;"),
          errors: [{ messageId: "ambientEnvironment" }],
        },
      ]),
      {
        ...at("core/a.ts", 'void globalThis["process"].env.KEY;'),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at("core/a.ts", "const { process: p } = globalThis; void p;"),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at(
          "core/a.ts",
          'void globalThis.process.getBuiltinModule("node:fs");'
        ),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      // The env.ts lint exemption must not become a way for an adapter to read secrets.
      {
        ...at(
          "adapters/llm/openai/env.ts",
          "export const key = process.env.KEY;"
        ),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at(
          "adapters/llm/openai/env/keys.ts",
          "export const key = process.env.KEY;"
        ),
        errors: [{ messageId: "ambientEnvironment" }],
      },
      {
        ...at("core/env.ts", "export const key = process.env.KEY;"),
        errors: [{ messageId: "ambientEnvironment" }],
      },
    ],
  }
);

function reaches(
  filename: string,
  code: string,
  messageId: "loader" | "network"
) {
  return { ...at(filename, code), errors: [{ messageId }] };
}

tester.run("local-architecture/no-runtime-reach", noRuntimeReachRule, {
  valid: [
    // An adapter is where the network and a loader belong.
    at(
      "adapters/media/local-media/worker.ts",
      'import { createRequire } from "node:module"; createRequire(import.meta.url); fetch("x");'
    ),
    // A dev tool may do as it likes, and so may a test.
    at("scripts/thing.ts", 'require("x"); fetch("x");'),
    at("agent/tools/tests/thing.test.ts", 'require("x"); fetch("x");'),
    // The older integrations, until they move behind a port.
    at("agent/lib/link-auth.ts", 'fetch("x");'),
    at("agent/subagents/browser-agent/tools/fill_from_link.ts", 'fetch("x");'),
    // A port is a door someone was handed, not the network.
    at("agent/lib/page.ts", "deps.fetch(url); kernel.browsers.fetch(id, url);"),
    at("core/ports/common.ts", "interface Deps { fetch: typeof fetch; }"),
    at(
      "core/ports/browser.ts",
      "interface Browser { fetch(url: string): Promise<Response>; }"
    ),
    at(
      "core/turn/a.ts",
      "const deps = { fetch: other }; const { fetch: f } = deps;"
    ),
    at("core/turn/a.ts", "type Fetch = typeof globalThis.fetch;"),
    at("agent/lib/a.ts", "class Client { fetch() {} }"),
    // Compose owns the egress that adapters are handed.
    at("compose/egress.ts", 'fetch("x");'),
  ],
  invalid: [
    // What the verifier got past the import rule, one at a time.
    reaches(
      "agent/x.ts",
      'require("../../adapters/llm/openai/port");',
      "loader"
    ),
    reaches("agent/x.ts", 'const r = require; r("@ai-sdk/openai");', "loader"),
    reaches(
      "agent/x.ts",
      'import { createRequire } from "node:module";',
      "loader"
    ),
    reaches("agent/x.ts", 'import m from "module";', "loader"),
    reaches("agent/x.ts", 'globalThis.require("x");', "loader"),
    reaches("core/x.ts", 'require("x");', "loader"),
    reaches("compose/x.ts", 'require("x");', "loader"),
    reaches("db/x.ts", 'require("x");', "loader"),
    reaches("shared/x.ts", 'require("x");', "loader"),
    reaches("web/x.ts", 'require("x");', "loader"),
    reaches("app/x.ts", 'require.resolve("x");', "loader"),
    reaches("config/x.ts", 'require("x");', "loader"),
    reaches("agent/x.ts", 'fetch("https://" + host);', "network"),
    reaches("agent/x.ts", 'globalThis.fetch("x");', "network"),
    reaches("agent/x.ts", 'globalThis["fetch"]("x");', "network"),
    reaches("agent/x.ts", 'self.fetch("x");', "network"),
    reaches("agent/x.ts", "const f = fetch;", "network"),
    reaches("agent/x.ts", "use(fetch);", "network"),
    reaches("agent/x.ts", "const deps = { fetch };", "network"),
    reaches("agent/x.ts", "const f = deps.fetch ?? fetch;", "network"),
    reaches("agent/x.ts", "const later = () => fetch;", "network"),
    reaches("agent/x.ts", 'new WebSocket("wss://x");', "network"),
    reaches("core/x.ts", 'fetch("x");', "network"),
    reaches("core/x.ts", 'globalThis.fetch("x");', "network"),
    reaches("core/x.ts", "new XMLHttpRequest();", "network"),
    reaches("core/x.ts", 'new EventSource("x");', "network"),
  ],
});

function outside(
  filename: string,
  code: string,
  messageId:
    | "mint"
    | "untrusted"
    | "pipeline"
    | "pageWords"
    | "defineTool"
    | "relay"
) {
  return { ...at(filename, code), errors: [{ messageId }] };
}

// The one boundary for outside text (SCV1, design 3.4): what a type cannot hold.
tester.run("local-architecture/no-raw-outside-text", noRawOutsideTextRule, {
  valid: [
    // The screen mints; the safety layer and the screen make words ready for a model.
    at(
      "agent/lib/messaging/screen.ts",
      'import { mintScreened } from "@core/content-screen/outside"; import { asUntrustedData } from "@core/safety/untrusted";'
    ),
    at(
      "core/content-screen/fields.ts",
      'import { mintScreened } from "./outside";'
    ),
    at(
      "core/safety/card-guard.ts",
      'import { asUntrustedData } from "./untrusted";'
    ),
    // A module the canary probes may ask a model; one not yet through is listed, shrinking.
    at(
      "agent/subagents/browser-agent/lib/commit.ts",
      "await stack.llm.decide(request, ctl);"
    ),
    at("agent/lib/work/triage.ts", "await stack.llm.decide(request, ctl);"),
    // The browser worker's one read, and words taken from a screened page.
    at(
      "agent/subagents/browser-agent/lib/reading.ts",
      "const words = snapshot.text + snapshot.title;"
    ),
    at(
      "agent/subagents/browser-agent/tools/capture_browser_image.ts",
      "const words = screened.page.text;"
    ),
    // A step's own text is not a page's.
    at(
      "agent/subagents/browser-agent/tools/x.ts",
      "const typed = action.text;"
    ),
    // Tests, evals and scripts read their own fixtures.
    at(
      "tests/x.test.ts",
      'import { mintScreened } from "@core/content-screen/outside"; await stack.llm.decide(r, c);'
    ),
    at(
      "evals/x.ts",
      'import { asUntrustedData } from "@core/safety/untrusted";'
    ),
    // A listed tool still defines itself on the framework until door 1's wrapper lands.
    at("agent/tools/web_fetch.ts", 'import { defineTool } from "eve/tools";'),
    // The registry's relay hands eve's defineTool on with the seed's words (PRG54), and a listed
    // file may define its tool through it, as it may straight on the framework.
    at(
      "agent/lib/registry/define.ts",
      'import { defineTool } from "eve/tools";'
    ),
    at(
      "agent/lib/compute/keep-recipe.ts",
      'import { registeredTool, toolWords } from "@agent/lib/registry/define";'
    ),
    at(
      "agent/subagents/browser-agent/lib/tool-results.ts",
      'import { registeredTool as registeredEveTool } from "@agent/lib/registry/define";'
    ),
    // A worker tool defines itself through the browser's card scrub, its one import (BW-scrub).
    at(
      "agent/subagents/browser-agent/tools/browser_act.ts",
      'import { registeredTool } from "../lib/tool-results";'
    ),
    // The registry's raw definition is the relay's second name (registry batch 7b, PRG232): a listed
    // file may define its tool through it, as the acceptance round's files do.
    at(
      "agent/tools/web_fetch.ts",
      'import { rawDefineTool as defineTool } from "@agent/lib/registry/define";'
    ),
    // A tool's words alone define nothing.
    at(
      "agent/lib/x.ts",
      'import { toolWords } from "@agent/lib/registry/define";'
    ),
  ],
  invalid: [
    outside(
      "agent/tools/x.ts",
      'import { mintScreened } from "@core/content-screen/outside";',
      "mint"
    ),
    outside(
      "agent/lib/x.ts",
      'import { asUntrustedData } from "@core/safety/untrusted";',
      "untrusted"
    ),
    outside(
      "core/x/y.ts",
      'import { untrustedFields } from "../safety/untrusted";',
      "untrusted"
    ),
    outside("agent/lib/x.ts", "await stack.llm.complete(r, c);", "pipeline"),
    outside("agent/lib/x.ts", "await turn.stack.llm.decide(r, c);", "pipeline"),
    outside("agent/lib/x.ts", "await llm.decide(r, c);", "pipeline"),
    outside(
      "agent/subagents/browser-agent/tools/x.ts",
      "const words = snapshot.text;",
      "pageWords"
    ),
    outside(
      "agent/subagents/browser-agent/tools/x.ts",
      "const said = after.dialogs;",
      "pageWords"
    ),
    outside(
      "agent/tools/x.ts",
      'import { defineTool } from "eve/tools";',
      "defineTool"
    ),
    // The registry's relay is defineTool under another name: an unlisted file may not use it, by
    // the alias, a relative path, a namespace or a re-export (PRG54).
    outside(
      "agent/tools/x.ts",
      'import { registeredTool } from "@agent/lib/registry/define";',
      "relay"
    ),
    outside(
      "agent/lib/compute/x.ts",
      'import { registeredTool as define } from "../registry/define";',
      "relay"
    ),
    outside(
      "agent/lib/registry/x.ts",
      'import { registeredTool } from "./define.ts";',
      "relay"
    ),
    // And so is the raw definition, by any name the import gives it (PRG232).
    outside(
      "agent/tools/x.ts",
      'import { rawDefineTool as defineTool } from "@agent/lib/registry/define";',
      "relay"
    ),
    outside(
      "agent/lib/x.ts",
      'export { rawDefineTool } from "@agent/lib/registry/define";',
      "relay"
    ),
    outside(
      "agent/tools/x.ts",
      'import * as registry from "@agent/lib/registry/define";',
      "relay"
    ),
    outside(
      "agent/lib/x.ts",
      'export { registeredTool } from "@agent/lib/registry/define";',
      "relay"
    ),
    outside(
      "agent/lib/x.ts",
      'export * from "@agent/lib/registry/define";',
      "relay"
    ),
    // The browser's scrub is for the worker's own tools alone.
    outside(
      "agent/lib/x.ts",
      'import { registeredTool } from "@agent/subagents/browser-agent/lib/tool-results";',
      "relay"
    ),
    outside(
      "agent/subagents/browser-agent/lib/x.ts",
      'import { registeredTool } from "./tool-results";',
      "relay"
    ),
    // And the relay is the registry's file alone: another file there still may not use eve's.
    outside(
      "agent/lib/registry/x.ts",
      'import { defineTool } from "eve/tools";',
      "defineTool"
    ),
  ],
});
