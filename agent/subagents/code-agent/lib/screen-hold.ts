/**
 * The sandbox on a session the content screen held (decisions GU2, WGD6). Where a job's session
 * read something that gave an assistant orders, no code runs for it: the job's message may carry
 * them. A session the screen could not read runs as ever, with no network, which a code machine
 * never has (`deny-all` is the only egress it asks for, HX30).
 */
import {
  noteSandboxScreenHold,
  sessionScreenHolds,
} from "@agent/lib/messaging/screen";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";

/** Whether this job's session holds its code back. A step: it reads the session's record. */
export async function codeHeldByScreen(
  auth: Parameters<typeof sessionScreenHolds>[0]
): Promise<boolean> {
  "use step";
  const holds = await sessionScreenHolds(auth);
  const market = taskWorkerIdentity(auth)?.market;
  if (holds.sandboxRefuses) noteSandboxScreenHold(market, "refused");
  else if (holds.sandboxNoEgress) noteSandboxScreenHold(market, "no_egress");
  return holds.sandboxRefuses;
}
