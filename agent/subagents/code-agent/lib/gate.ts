/**
 * Only a code job's own worker runs code, whatever else offered it (decision HX40, S-ACT-1 and
 * S-ACT-4): never a person's turn, a group, a routine or a worker of another kind. Its grant already
 * says so; this refuses the call itself if anything ever offered it anywhere else. A module of its
 * own, so `run_code`'s workflow bundle leaves it behind with the rest of its approval.
 */
import type { ApprovalPolicy } from "eve/tools/approval";
import { codeKind } from "@core/orchestration/kinds";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";

export const codeWorkersOnly: ApprovalPolicy<{ readonly message: string }> = ({
  session,
}) =>
  taskWorkerIdentity(session.auth)?.kind === codeKind
    ? "not-applicable"
    : "denied";
