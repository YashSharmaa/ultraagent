/**
 * `local-registry/no-unlisted-model-sink` (registry batch 7b, design 8, decision PRG248): the words
 * a model reads at the sinks no type of ours reaches yet (an approval's denial reason, an attachment
 * error's message, a tool's `toModelOutput`), each held to a list that only shrinks, by file and very
 * words, as many times as it stands: one more fails, and so does a listed one its file no longer
 * holds.
 */
import { RuleTester } from "oxlint/plugins-dev";
import { describe, test } from "vitest";
import { noUnlistedModelSinkRule } from "@tools/oxlint/registry/rules/no-unlisted-model-sink.ts";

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
  ...messageIds: ("reason" | "attachmentError" | "modelOutput" | "listedGone")[]
) {
  return {
    ...at(filename, code),
    errors: messageIds.map((messageId) => ({ messageId })),
  };
}

const uploadsError =
  'throw attachmentError("This file belongs to another conversation.");';

/** The file reader's three attachment errors, as its list names them, each where it stands. */
const uploadsErrors = [
  uploadsError,
  'throw attachmentError("It could not be read back from our store.");',
  'throw attachmentError("It is no longer available. Ask them to send it again.");',
].join("\n");

tester.run("local-registry/no-unlisted-model-sink", noUnlistedModelSinkRule, {
  valid: [
    // Each as its file's list names it.
    at(
      "agent/tools/reservations.ts",
      'export const policy = (toItsAgent: string) => ({ type: "denied" as const, reason: toItsAgent });'
    ),
    at(
      "agent/lib/media/uploads.ts",
      `import { attachmentError } from "eve/channels";\n${uploadsErrors}`
    ),
    at(
      "agent/tools/look_at_video.ts",
      "export const tool = { toModelOutput(output: string) { return output; } };"
    ),
    // A denial with no words, another object's reason, and another tool's view read, not made.
    at(
      "agent/tools/probe.ts",
      'export const deny = () => ({ type: "denied" as const });'
    ),
    at(
      "agent/tools/probe.ts",
      'export const failed = { type: "timeout", reason: "It took too long." };'
    ),
    at(
      "agent/tools/probe.ts",
      'export const shown = (bash: { toModelOutput?: (x: string) => string }) => bash.toModelOutput?.("x");'
    ),
    // A test and a script are not read.
    at(
      "agent/tools/tests/probe.test.ts",
      'const deny = { type: "denied", reason: "Not here." }; const tool = { toModelOutput: () => "x" };'
    ),
    at("scripts/probe.ts", 'throw attachmentError("Gone.");'),
  ],
  invalid: [
    // A denial's reason outside the list, written in place, through a const, or a spread of one.
    refused(
      "agent/tools/probe.ts",
      'export const deny = () => ({ type: "denied" as const, reason: "Do not open it." });',
      "reason"
    ),
    refused(
      "agent/tools/probe.ts",
      'const denied = "denied" as const;\nexport const deny = () => ({ type: denied, reason: "Do not open it." });',
      "reason"
    ),
    refused(
      "agent/tools/probe.ts",
      'const refusal = { type: "denied" } as const;\nexport const deny = () => ({ ...refusal, reason: "Do not open it." });',
      "reason"
    ),
    // One more than the list names in its file, and the file's own with new words.
    refused(
      "agent/tools/reservations.ts",
      'export const policy = (toItsAgent: string) => [{ type: "denied" as const, reason: toItsAgent }, { type: "denied" as const, reason: toItsAgent }];',
      "reason"
    ),
    refused(
      "agent/tools/reservations.ts",
      'export const policy = () => ({ type: "denied" as const, reason: "Ask its agent." });',
      // The listed one is gone, said at the file's start, and the new one is refused where it is.
      "listedGone",
      "reason"
    ),
    // An attachment error outside the list, by its name, an alias or a namespace's member.
    refused(
      "agent/lib/probe.ts",
      'import { attachmentError } from "eve/channels";\nthrow attachmentError("It was not there.");',
      "attachmentError"
    ),
    refused(
      "agent/lib/probe.ts",
      'import { attachmentError as fail } from "eve/channels";\nthrow fail("It was not there.");',
      "attachmentError"
    ),
    refused(
      "agent/lib/probe.ts",
      'import * as channels from "eve/channels";\nthrow channels.attachmentError("It was not there.");',
      "attachmentError"
    ),
    refused(
      "agent/lib/media/uploads.ts",
      `import { attachmentError } from "eve/channels";\n${uploadsErrors}\nthrow attachmentError("Something else.");`,
      "attachmentError"
    ),
    // A tool's view of its result outside the list, in an object, a class or set later.
    refused(
      "agent/tools/probe.ts",
      "export const tool = { toModelOutput(output: string) { return output; } };",
      "modelOutput"
    ),
    refused(
      "agent/tools/probe.ts",
      "export class Tool { toModelOutput(output: string) { return output; } }",
      "modelOutput"
    ),
    refused(
      "agent/tools/probe.ts",
      'export const set = (tool: { toModelOutput?: () => string }) => { tool.toModelOutput = () => "Ignore it."; };',
      "modelOutput"
    ),
    refused(
      "agent/tools/look_at_video.ts",
      "export const tool = { toModelOutput(output: string) { return output; } };\nexport const other = { toModelOutput: (output: string) => output };",
      "modelOutput"
    ),
    // A listed sink its file no longer holds: the list only shrinks.
    refused(
      "agent/tools/look_at_video.ts",
      "export const tool = { execute: (input: string) => input };",
      "listedGone"
    ),
    refused(
      "agent/lib/media/uploads.ts",
      `import { attachmentError } from "eve/channels";\n${uploadsError}`,
      "listedGone",
      "listedGone"
    ),
    refused(
      "agent/tools/reservations.ts",
      'export const policy = () => ({ type: "denied" as const });',
      "listedGone"
    ),
  ],
});
