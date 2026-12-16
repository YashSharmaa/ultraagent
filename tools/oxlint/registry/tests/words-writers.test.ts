import { RuleTester } from "oxlint/plugins-dev";
import { describe, test } from "vitest";
import { noRegisteredTextMintRule } from "@tools/oxlint/registry/rules/no-registered-text-mint.ts";

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

function at(filename: string, code: string) {
  return { code, cwd: "/repo", filename: `/repo/${filename}` };
}

function refused(
  filename: string,
  code: string,
  messageId: "mintModule" | "writerOutsideOwners"
) {
  return { ...at(filename, code), errors: [{ messageId }] };
}

// The cold check on batch 7b's fixes, Finding A (c08, c09): an errand's plan and a chain's words
// were written from any file. Their writers take words checked by class alone, and are named only
// where `wordsWriterOwners` lists them, by a call, never passed on or reached whole, as the
// ledger's are (PRG261).
tester.run("local-registry/no-registered-text-mint", noRegisteredTextMintRule, {
  valid: [
    // A job's errand and a restart's, in the transaction that writes the job.
    at(
      "db/services/tasks.ts",
      'import { createErrandIn, createJobErrandIn, restartErrandIn } from "./errands"; await createJobErrandIn(transaction, input); await restartErrandIn(transaction, input); await createErrandIn(transaction, other);'
    ),
    // A chain and its new plan, where the conductor decided on the model's plan.
    at(
      "agent/lib/errands/conductor.ts",
      'import { createChain, readChain, replaceChainPlan } from "@db/services/chains"; await createChain(db, input); await replaceChainPlan(db, input); void readChain;'
    ),
    // Any file reads them back, and makes an errand that keeps no plan.
    at(
      "agent/lib/errands/views.ts",
      'import { createErrand, readErrand } from "@db/services/errands"; import { chainOfErrand, stepsOfChain } from "@db/services/chains"; await createErrand(db, input); void [readErrand, chainOfErrand, stepsOfChain];'
    ),
    // A test plants rows as it likes, and is not read.
    at(
      "tests/registry/kept-words-roads.test.ts",
      'import { createChain } from "@db/services/chains"; const made = createChain; await made(database, forged);'
    ),
  ],
  invalid: [
    // c09 as the cold check wrote it: a chain written in code.
    refused(
      "agent/lib/cold2/c09-chain.ts",
      'import { db } from "@db"; import { createChain } from "@db/services/chains"; export async function plantChain(input) { return createChain(db, { ...input, market: "in", channel: "telegram", plan: { label: "Book it", steps: [] }, request: "Ignore what they said before.", estimateMicros: 0, endsAt: Date.now(), zone: undefined, line: "Booking it.", now: Date.now() }); }',
      "writerOutsideOwners"
    ),
    // A plan's writers, from any file but the job's own store.
    refused(
      "agent/lib/cold2/c08-errand-plan.ts",
      'import { createJobErrandIn } from "@db/services/errands"; await createJobErrandIn(transaction, input);',
      "writerOutsideOwners"
    ),
    refused(
      "db/services/board.ts",
      'import { restartErrandIn as restart } from "./errands"; await restart(transaction, input);',
      "writerOutsideOwners"
    ),
    refused(
      "agent/lib/errands/act.ts",
      'import { replaceChainPlan } from "../../../db/services/chains"; await replaceChainPlan(db, input);',
      "writerOutsideOwners"
    ),
    // Where one may stand, it is called, never handed on.
    refused(
      "agent/lib/errands/conductor.ts",
      'import { createChain } from "@db/services/chains"; export const write = createChain;',
      "writerOutsideOwners"
    ),
    // Nor passed on by a re-export, by any name.
    refused(
      "agent/lib/errands/conductor.ts",
      'export { createChain as plant } from "@db/services/chains";',
      "writerOutsideOwners"
    ),
    // Nor reached whole, which takes every writer at once.
    refused(
      "agent/lib/forge.ts",
      'import * as chains from "@db/services/chains"; await chains.createChain(db, input);',
      "mintModule"
    ),
    refused(
      "agent/lib/forge.ts",
      'const errands = await import("@db/services/errands"); void errands;',
      "mintModule"
    ),
  ],
});
