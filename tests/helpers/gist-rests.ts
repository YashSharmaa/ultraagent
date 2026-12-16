/**
 * The line question an errand reply's gist is read on (fd-close, the figures verifier's low,
 * `lineRestsOn`) as a test's decision layer stands it in, for the errand harnesses whose gists are
 * true rephrasings of their replies: a careful reader's clear yes to each line asked. Undefined for
 * any other question, so a harness's own reading stands. The gist test asks it on its own.
 */
export function gistRests(request: {
  readonly questions: readonly { readonly id: string }[];
}) {
  const asked = request.questions.filter(({ id }) =>
    id.startsWith("line_rests_on_facts_")
  );
  return asked.length === 0
    ? undefined
    : Promise.resolve({
        answers: asked.map(({ id }) => ({
          id,
          value: true,
          probability: 0.95,
        })),
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
      });
}
