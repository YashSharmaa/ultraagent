import path from "node:path";

import { defineRule } from "@oxlint/plugins";

import { isStringLiteral } from "../../shared/literals.ts";
import { isTestFile, repositoryRelativePath } from "../layers.ts";

/**
 * The places that read their own words alone (decision OWN7): consent, approvals, provenance,
 * intent, the judge's request, a pick asked, a file asked and the rest held back. Each reads
 * `task.request`, never our reading of it, so a brief can make nothing their yes.
 */
const theirWordsAlone: readonly string[] = [
  "core/judge/",
  "core/browser/look-only.ts",
  "agent/lib/errands/",
  "agent/lib/circles/approvals.ts",
  "agent/subagents/browser-agent/lib/commit.ts",
  "core/documents/report.ts",
  "core/orchestration/pick.ts",
];

/** The brief's own module, by the alias or a relative path to it. */
const briefModule =
  /(?:^@core\/orchestration\/brief|(?:^|\/)orchestration\/brief)(?:\.ts)?$/u;

/** The name a job's row keeps the brief under (`db/schema/tasks.ts`), and nothing else uses. */
const rowField = "derivedBrief";

/**
 * Our reading of what they asked kept out of the places that read their words alone (OWN7): no
 * import of the brief's module there, and no read of a row's `derivedBrief`, by a member, a
 * computed key or a pattern. An errand's own `brief` (a draft's) is another thing and stays.
 */
export const noDerivedBriefRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban the derived brief where consent, approvals, provenance, intent and the judge read their own words.",
    },
    messages: {
      brief:
        "{{file}} reads their own words alone: a brief is our reading of them, never their yes. Read task.request.",
    },
    schema: [],
  },
  createOnce(context) {
    let file = "";
    let banned = false;
    return {
      before() {
        const relative = repositoryRelativePath(
          context.filename,
          path.resolve(context.cwd)
        );
        const slashed = relative?.split(path.sep).join("/") ?? "";
        file = slashed;
        banned =
          relative !== undefined &&
          !isTestFile(relative) &&
          theirWordsAlone.some(
            (place) => slashed === place || slashed.startsWith(place)
          );
      },
      ImportDeclaration(node) {
        if (banned && briefModule.test(node.source.value)) {
          context.report({
            node: node.source,
            messageId: "brief",
            data: { file },
          });
        }
      },
      MemberExpression(node) {
        if (!banned) return;
        const key = node.computed
          ? isStringLiteral(node.property)
            ? node.property.value
            : undefined
          : node.property.type === "Identifier"
            ? node.property.name
            : undefined;
        if (key === rowField) {
          context.report({ node, messageId: "brief", data: { file } });
        }
      },
      ObjectPattern(node) {
        if (!banned) return;
        for (const property of node.properties) {
          if (property.type !== "Property") continue;
          const key =
            property.key.type === "Identifier"
              ? property.key.name
              : isStringLiteral(property.key)
                ? property.key.value
                : undefined;
          if (key === rowField) {
            context.report({
              node: property,
              messageId: "brief",
              data: { file },
            });
          }
        }
      },
    };
  },
});
