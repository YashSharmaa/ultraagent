/**
 * The truth table for a connected mailbox that reads as a clinic's or a health plan's work inbox
 * (decision 25). Both judgments have to be a clear yes: a person's own appointment reminders are
 * health mail and not a work inbox, and a hospital worker's own mail is a hospital's domain and
 * not patients. Anything less sure, or a call that failed, opens nothing.
 */
import type { DecideAnswer } from "../ports/llm";
import { chanceOfYes } from "../turn/chance";
import { workInbox, workInboxThresholds } from "../turn/questions";

/**
 * A value with no chance is as unread as no answer (decision QQ1): read as certain, two bare `true`
 * opened a case, and a bare `false` settled the mailbox as personal for good.
 */
function chanceOf(answers: readonly DecideAnswer[], id: string) {
  return chanceOfYes(answers.find((candidate) => candidate.id === id));
}

export function readsAsWorkInbox(answers: readonly DecideAnswer[]) {
  const organization = chanceOf(answers, workInbox.organization);
  const patients = chanceOf(answers, workInbox.patients);
  if (organization === undefined || patients === undefined) return "unread";
  return organization >= workInboxThresholds.yesFrom &&
    patients >= workInboxThresholds.yesFrom
    ? "work_inbox"
    : "personal";
}

/** The state the questions read: the domain where there is one, and who wrote about what. */
export function workInboxState(input: {
  readonly organizationDomain: string | undefined;
  readonly mail: readonly {
    readonly from: string | undefined;
    readonly subject: string | undefined;
  }[];
}) {
  return {
    mailbox_domain: input.organizationDomain ?? "none: a personal account",
    mail: input.mail.slice(0, 20).map(({ from, subject }) => ({
      from: from ?? "",
      subject: subject ?? "",
    })),
  };
}
