/**
 * What `test:e2e-workspace`'s fake Decisions answers each question a scripted run asks: the judge
 * keeps what the job's record backs, as e2e-chains' judge does, the route goes by tools, and any
 * other choice takes its `none` where it has one, else its first option, at full confidence.
 */
import { z } from "zod";

/**
 * AR1's question of what a job is asked to make (`core/orchestration/picture-ask.ts`): each of the
 * fourteen works the person's own files over with code, which none of the turn's own tools makes, so
 * its answer is the neutral `something_else` and the job starts. Its first option, a voice note,
 * refused each code job at its start once the lane ran again after v0.33.20's gate 3 (SXR3I-89).
 * JC5's fix of the other lanes' fakes, carried here as LNM1 carried it to three more.
 */
const madeByTurnQuestionId = "what_the_job_is_asked_to_make";

/** A question as the Decisions request carries it: only what an answer here reads. */
export const decisionQuestionSchema = z.looseObject({
  name: z.string(),
  type: z.string(),
  choices: z.array(z.looseObject({ value: z.string() })).optional(),
});

/** Each question's answer, in the Decisions response's own shape. */
export function scriptedAnswers(
  questions: readonly z.infer<typeof decisionQuestionSchema>[]
) {
  return questions.map((question) =>
    question.type === "choice"
      ? {
          type: "choice",
          name: question.name,
          choice:
            question.name === "route"
              ? "tools"
              : question.name === "relation"
                ? "supported"
                : question.name === "coverage"
                  ? "complete"
                  : question.name === madeByTurnQuestionId
                    ? "something_else"
                    : (question.choices?.find(({ value }) => value === "none")
                        ?.value ??
                      question.choices?.[0]?.value ??
                      "none"),
          confidence: 1,
        }
      : {
          type: "predicate",
          name: question.name,
          probability:
            question.name === "needs_words" ||
            question.name === "answers_what_was_asked"
              ? 0.97
              : 0.01,
        }
  );
}
