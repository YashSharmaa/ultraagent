/**
 * A code job's reply read against the network its machine never has (decision PPR6), by the runs'
 * records our code wrote (`bash.no_network`), never by a claim's words.
 */
import { noNetworkRunSource } from "@core/compute/egress";
import type { CodeCompletion } from "./completion";
import { noNetworkLine } from "./stopped";

/**
 * The reply with what stood only on runs that failed for want of the network taken out (PPR6): a
 * claim citing only those says something about our machine ("the retry failed at DNS resolution"),
 * never about their job, so it is no finding. Where nothing it found or made is left, the reply is
 * our own mark, `noNetworkLine`, and the job ends as its own stop. Read by the runs' records, which
 * our code wrote, never by the claim's words.
 */
export function withoutOfflineClaims(
  reply: CodeCompletion,
  evidence: readonly { readonly id: string; readonly source: string }[],
  keptFiles: number
): CodeCompletion {
  const offline = new Set(
    evidence
      .filter(({ source }) => source === noNetworkRunSource)
      .map(({ id }) => id)
  );
  if (offline.size === 0) return reply;
  const claims = reply.claims.filter(
    (claim) =>
      claim.evidence.length === 0 ||
      !claim.evidence.every((id) => offline.has(id))
  );
  if (claims.length > 0 || keptFiles > 0) return { ...reply, claims };
  return {
    ...reply,
    status: "failure",
    claims: [],
    could_not_check: [noNetworkLine],
    question: undefined,
    ranking: undefined,
  };
}
