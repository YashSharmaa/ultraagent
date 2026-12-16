/**
 * A tag a worker puts in front of its own claim, "Decision input (inference): ..." or "Reasons
 * (inference): ...", never reaches the person (decision DDD4): the founder's deep dive of 2026-12-02
 * said both, word for word, in the chat and on its page. A claim that opens with a few words and a
 * short bracket before a colon is only a candidate (`tagCandidates`), read on the decision layer for
 * whether those words are the writer's tag on its own claim or part of what it states ("Pro plan
 * (annual): $10 a month" keeps its plan and period; `claimsTagged`). Only on a clear yes is the tag
 * taken off (`withTagsOff`), and a tag that says the claim is the writer's own judgement becomes
 * "My read: ..." in the plane's words, never a bare fact; a reading that fails, is late or is
 * unsure keeps the claim as written.
 * Pure.
 */

/**
 * Up to four words and a bracket of a few words, then a colon, at a claim's start: a pre-filter
 * only, which finds what to ask about and never decides it.
 */
const tagLead =
  /^\s*((?:[\p{L}\p{N}'’-]+\s+){0,4}\([^()\n]{1,30}\))\s*:\s+(?=\S)/u;

/** The claims that open as a tag might, by their place. */
export function tagCandidates(claims: readonly { readonly text: string }[]) {
  return claims.flatMap(({ text }, at) => {
    const found = tagLead.exec(text);
    return found === null || text.slice(found[0].length).trim() === ""
      ? []
      : [{ at, text }];
  });
}

/** A sentence's first letter in capitals, as a claim with its tag off starts a sentence. */
function sentenceStart(text: string) {
  const first = text.at(0) ?? "";
  return `${first.toLocaleUpperCase("en")}${text.slice(1)}`;
}

/**
 * What a tag on a worker's own claim comes to (decision DDD4): `off` where it only names or files
 * the claim, so the claim goes as the fact itself; `own_read` where it says the claim is the
 * writer's own judgement, so the claim is said as ours ("My read: ...") and never as a fact found.
 */
export type ClaimTag = "off" | "own_read";

/**
 * The claims with each tag the decision layer read clearly taken off, by its place: a tag that
 * says the claim is the writer's own judgement is said in plain words as ours instead
 * (`ownRead`, the plane's copy with the claim in `{{claim}}`), so an inference keeps saying what it
 * is. Every other claim, and every claim's evidence, as written.
 */
export function withTagsOff<T extends { readonly text: string }>(
  claims: readonly T[],
  tags: ReadonlyMap<number, ClaimTag>,
  ownRead: string
): T[] {
  return claims.map((claim, at) => {
    const tag = tags.get(at);
    if (tag === undefined) return claim;
    const found = tagLead.exec(claim.text);
    if (found === null) return claim;
    const rest = claim.text.slice(found[0].length).trim();
    if (rest === "") return claim;
    const text =
      tag === "off"
        ? sentenceStart(rest)
        : ownRead.replaceAll("{{claim}}", sentenceStart(rest));
    return { ...claim, text };
  });
}
