/**
 * MEM-RULE-SELECTIVITY's shadow at the job seam (memory I2, change 4): when a job's assignment
 * holds a rule's exact detail, one typed question asks whether the rule's condition holds for the
 * job, and only the answer's band is kept, as a tag on the turn that started it. Nothing is changed
 * in the assignment: that waits for a week of these bands (enforcement takes out the sentences
 * carrying a rule whose band is `not`, behind a plane flag). Off the person's path, never awaited.
 *
 * The question is asked as the message family, on the market's own chain: Jev first at `internal`
 * (above it only once a zero-retention agreement is recorded on its declaration), Decisions behind
 * it. The band is a closed code with no word.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import {
  ruleAppliesEvidence,
  ruleAppliesId,
  ruleAppliesQuestion,
  ruleInJobBand,
  rulesInAssignment,
} from "@core/memory/rules";
import type { RuleInJobBand } from "@core/memory/rules";
import { memoryEntries } from "@core/rights/memory";
import { db } from "@db";
import { memoryOfWorkspace } from "@db/services/memory-documents";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { turnPrompts } from "@agent/lib/registry/turn";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import {
  currentTrace,
  logFailure,
  recordTag,
} from "@agent/lib/messaging/trace";

/** The turn tag a job's bands go under, one band a rule, for the shadow week's read. */
const ruleInJobTag = "rule_in_job";

/** How long one rule's question may take. Nobody waits on it. */
const questionMs = 1500;

/** One band for each rule whose detail the assignment holds, or none where it holds none. */
export async function ruleBandsForJob(input: {
  readonly principalId: string;
  readonly turn: Pick<
    TurnAttributes,
    "market" | "channel" | "subjectHash" | "turnKey"
  >;
  readonly assignment: string;
}): Promise<readonly RuleInJobBand[]> {
  const { workspaceId } = accessScopeForUser(input.principalId);
  const documents = await memoryOfWorkspace(db, workspaceId);
  const found = documents.flatMap((content) =>
    rulesInAssignment(memoryEntries(content), input.assignment)
  );
  if (found.length === 0) return [];
  const llm = productionComposition.stackFor(input.turn.market).llm;
  return Promise.all(
    found.map(async (rule) => {
      try {
        // A registry this process cannot read leaves the rule unread, as a failed call does.
        const prompts = await turnPrompts(input.turn);
        const result = await llm.decide(
          {
            route: "triage",
            family: "message",
            channel: input.turn.channel,
            input: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: ruleAppliesEvidence(rule, input.assignment),
                  },
                ],
              },
            ],
            questions: [ruleAppliesQuestion(prompts)],
          },
          {
            market: input.turn.market,
            signal: AbortSignal.timeout(questionMs),
            correlationHash: input.turn.subjectHash,
            trace: currentTrace(),
          }
        );
        return ruleInJobBand(
          result.answers.find(({ id }) => id === ruleAppliesId)
        );
      } catch (cause) {
        logFailure("rule in job", cause);
        return "unread" as const;
      }
    })
  );
}

/**
 * The shadow, started from the job seam and never awaited: its bands go on the turn that started
 * the job, as one tag. A failure only logs, and the job goes on exactly as it would have.
 */
export function shadowRulesInJob(input: {
  readonly auth: SessionContext["session"]["auth"];
  readonly turn: Pick<
    TurnAttributes,
    "market" | "channel" | "subjectHash" | "turnKey"
  >;
  readonly assignment: string;
}) {
  const principalId = input.auth.current?.principalId;
  if (principalId === undefined) return;
  const tagged = async () => {
    const bands = await ruleBandsForJob({
      principalId,
      turn: input.turn,
      assignment: input.assignment,
    });
    if (bands.length > 0) {
      recordTag(input.turn.turnKey, ruleInJobTag, bands.join(","));
    }
  };
  void tagged().catch((cause: unknown) => {
    logFailure("rule in job", cause);
  });
}
