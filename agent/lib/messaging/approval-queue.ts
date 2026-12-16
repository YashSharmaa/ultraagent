/**
 * Several approvals in one turn are asked one at a time (decision OQ1). The framework decides the
 * approvals a model asked for in one step together, once each has an answer ("partial answers
 * stand until the rest arrive"), so two questions sent at once left a tapped yes unsettled while
 * the other one waited, and the turn ran out with nothing done (the cofounder's clean-up of
 * 2026-11-22: "Okay to archive 25 emails?" and "Okay to unsubscribe you from ...?" together, one
 * tap, then "Something broke on my side" six minutes later).
 *
 * So a person sees only the oldest approval of a turn that has no answer yet. Each answer brings
 * the next question, and the last answer lets the step go on, where each yes runs its own call and
 * each no stops its own. Every yes stays bound to its own question, written after it reached them
 * (v0.29.1): nothing here answers anything. Read from the session's own view, which any replica
 * holds the same, so nothing is kept in this process.
 */
import { interaction, openInteractions, type SessionView } from "eve/events";

/** The open approval of this turn they are asked now: the oldest one with no answer yet. */
function approvalAskedNow(view: SessionView, turnId: string) {
  return openInteractions(view, { kind: "approval" }).find(
    (row) => row.turnId === turnId && row.answer === undefined
  );
}

/** Whether this approval waits behind an older one of its turn that has no answer yet. */
export function approvalWaits(view: SessionView, interactionId: string) {
  const row = interaction(view, interactionId);
  if (row?.request.kind !== "approval" || row.status !== "open") return false;
  const now = approvalAskedNow(view, row.turnId);
  return now !== undefined && now.interactionId !== interactionId;
}

/**
 * After an answer to one approval of a turn, the next one waiting, if any, to be asked now. An
 * answer to anything else, or with nothing behind it, asks nothing.
 */
export function approvalNext(view: SessionView, answeredId: string) {
  const answered = interaction(view, answeredId);
  if (answered?.request.kind !== "approval") return undefined;
  const next = approvalAskedNow(view, answered.turnId);
  return next?.interactionId === answeredId ? undefined : next;
}

/**
 * What a session's channel keeps of its approvals between steps (the convergence cold check on
 * batch 7b; decision PRG286): every approval asked on the session lately, newest last, and those of
 * them still open. eve keeps a channel's `state` per session, saved with the step its event handlers
 * run in, and hands it to the channel's `deliver` hook in the very step that would turn an answer to
 * a closed approval into a message of the person's, with the approval's own words in it
 * (`convertStaleResponsesToUserMessage`, which writes the request's `prompt` for the model). So the
 * hook takes such an answer away there, where no tap's check can come too late.
 */
export interface ApprovalsKept {
  approvalIds: string[];
  openApprovals: string[];
}

/** How many approvals a session's channel remembers: far more than can close while a tap is on its way. */
const approvalsRemembered = 128;

/** The state a session's channel starts from: no approval asked yet. */
export function approvalsStart(): ApprovalsKept {
  return { approvalIds: [], openApprovals: [] };
}

/** An approval was asked on this session: remembered, and open. */
export function approvalOpened(state: ApprovalsKept, interactionId: string) {
  if (!state.approvalIds.includes(interactionId)) {
    state.approvalIds = [...state.approvalIds, interactionId].slice(
      -approvalsRemembered
    );
  }
  if (!state.openApprovals.includes(interactionId)) {
    state.openApprovals = [...state.openApprovals, interactionId];
  }
}

/** An approval of this session's settled (answered, withdrawn, ended): no longer open. */
export function approvalSettled(state: ApprovalsKept, interactionId: string) {
  state.openApprovals = state.openApprovals.filter(
    (open) => open !== interactionId
  );
}

/**
 * Whether an answer may reach the session: any answer but one to an approval asked here that has
 * closed. An approval asked before this was kept (a session from an earlier release) is not known
 * here, and its answer goes on as it did.
 */
export function answerStillOpen(state: ApprovalsKept, interactionId: string) {
  return (
    !state.approvalIds.includes(interactionId) ||
    state.openApprovals.includes(interactionId)
  );
}
