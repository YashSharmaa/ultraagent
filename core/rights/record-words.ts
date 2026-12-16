/**
 * The audit ledger in plain words, which is the only thing "what did you do?" is ever answered
 * from. A `Record` over the closed list, so a new event type does not compile until someone has
 * said what it means, and every row on the ledger is reported whether it reads well or not. A
 * model has no way into this: it does not choose the rows, and it does not write the sentences.
 */
import type { AuditEventType } from "../audit/events";
import { actsOf } from "../dataflow/acts";
import type { Act } from "../dataflow/acts";

const whatHappened: Readonly<Record<AuditEventType, string>> = {
  "task.started": "Started working on something in the background for you.",
  "task.ended": "Finished or stopped something I was working on for you.",
  "judge.verdict":
    "Checked what I found against its sources before telling you.",
  "judge.chat_held":
    "Held back a reply that didn't hold up, and wrote it again.",
  "judge.action_stopped": "Stopped something that didn't fit what you asked.",
  "beta.invite_issued": "Made an invite to the beta.",
  "beta.invite_accepted": "Let you into the beta with an invite.",
  "beta.invite_revoked": "Took back an invite to the beta.",
  "beta.window_extended": "Gave you more time in the beta.",
  "beta.waitlist_accepted":
    "Gave your place on the waitlist a place in the beta.",
  "beta.acceptance_sent":
    "Sent you the email saying you have a place in the beta.",
  "beta.terms_changed": "Changed what your place in the beta includes.",
  "waitlist.entry_revealed":
    "Showed your number on the waitlist to a founder, to reach out to you.",
  "beta.friend_invited":
    "Gave a friend who signed up through your invite link a place in the beta.",
  "beta.lead_invited":
    "Made an invite to the beta for your place on the waitlist, to be emailed to you.",
  "waitlist.lead_blocked":
    "Blocked your place on the waitlist from being invited.",
  "waitlist.lead_unblocked": "Unblocked your place on the waitlist.",
  "waitlist.domain_blocked":
    "Blocked an email domain on the waitlist from being invited.",
  "waitlist.domain_unblocked": "Unblocked an email domain on the waitlist.",
  "page.shared": "Made a share link for one of your pages, when you asked.",
  "group.joined": "Joined a group chat you added me to.",
  "group.forgotten": "Deleted what I held from a group chat I left.",
  "group.poll_put": "Put a poll to a group chat for you.",
  "group.split_posted": "Posted a bill split in a group chat for you.",
  "group.reminded": "Posted a reminder you set in a group chat.",
  "group.paused": "Paused what I had going in a group chat for you.",
  "agent_mail.filed": "Filed an email you forwarded to my address.",
  "agent_mail.reply": "Kept a reply to an email I sent for you.",
  "agent_mail.turned_away":
    "Turned away an email to my address that I couldn't confirm came from you.",
  "agent_mail.message":
    "Read an email you wrote to my address, as a message from you.",
  "agent_mail.held":
    "Left an email you wrote to my address unread: it was too long, one of many at once, or came before your chat was ready.",
  "agent_mail.answered":
    "Answered an email you wrote to my address, by email back to you.",
  "agent_mail.sender_added":
    "Added one of your own addresses, on your yes: what you forward from it is filed, and what you write to me from it counts as a message from you.",
  "agent_mail.sender_removed":
    "Took one of your addresses off your list: nothing forwarded or written from it is read any more.",
  "agent_mail.address_changed":
    "Changed my email address for you, when you asked. The old one keeps receiving for 30 days from then.",
  "page.unshared": "Stopped a share link to one of your pages.",
  "identity.linked": "Linked this way of reaching you to an account.",
  "identity.unlinked": "Unlinked a way of reaching you.",
  "identity.market_assigned": "Worked out which market you're in.",
  "identity.market_changed": "Moved you to another market.",
  "identity.auth_failed": "Refused something that claimed to be you.",
  "gate.denied": "Turned down a message at the door.",
  "gate.decline_sent": "Told you I couldn't help where you are.",
  "gate.waitlist_joined": "Put you on a waitlist.",
  "consent.recorded": "Recorded something you agreed to.",
  "consent.revoked": "Recorded you withdrawing consent.",
  "notice.shown": "Showed you a notice.",
  "age.attempted": "Started an age check.",
  "age.status_set": "Recorded the outcome of an age check.",
  "age.minor_signal": "Noticed a sign you might be under age.",
  "disclosure.first_sent": "Told you I'm an AI, the first time.",
  "crisis.referral_issued": "Pointed you to a crisis line.",
  "send.third_party": "Sent a message to someone else for you.",
  "send.proactive": "Set out to message you without being asked.",
  "send.blocked": "Stopped a message from going out.",
  "approval.requested": "Asked you to approve something.",
  "approval.granted": "You approved something.",
  "approval.denied": "You said no to something I asked.",
  "approval.expired": "A question to you ran out of time.",
  "action.irreversible_intent": "Set out to do something that can't be undone.",
  "action.irreversible_done": "Finished something that can't be undone.",
  "action.irreversible_stopped":
    "Did not finish something that can't be undone.",
  "purchase.intent_created": "Started a purchase.",
  "purchase.credential_issued": "Got a payment credential for a purchase.",
  "purchase.submitted": "Submitted a purchase.",
  "purchase.confirmed": "A purchase was confirmed.",
  "purchase.failed": "A purchase failed.",
  "purchase.handoff_sent": "Sent you to finish a purchase yourself.",
  "connector.connected": "Connected one of your accounts.",
  "connector.disconnected": "Disconnected one of your accounts.",
  "connector.data_deleted":
    "Deleted what I'd kept from one of your accounts, when you asked.",
  "connector.write": "Changed something in a connected account.",
  "connector.read": "Read from a connected account.",
  "apps.connected": "Connected one of your other apps.",
  "apps.disconnected": "Disconnected one of your other apps.",
  "vault.item_saved": "Saved something in your vault.",
  "vault.item_deleted": "Deleted something from your vault.",
  "vault.item_used": "Used something from your vault.",
  "vault.use_refused": "Refused to use something from your vault.",
  "browser.session_opened": "Opened a browser for you.",
  "browser.human_handoff": "Handed a browser over to you.",
  "browser.human_handback": "You handed a browser back, or it ended.",
  "browser.profile_deleted": "Deleted your browser profile.",
  "browser.recipe_saved":
    "Saved the steps I took on a site, to do it faster next time.",
  "browser.recipe_replayed": "Followed steps I had saved for a site.",
  "browser.recipe_stale":
    "Stopped using saved steps for a site that had changed.",
  "browser.recipe_deleted": "Deleted steps I had saved for a site.",
  "web.read": "Looked something up on the web.",
  "policy.denied": "A rule stopped me doing something.",
  "policy.approval_required": "A rule said I had to ask you first.",
  "policy.exception_used": "Used a named exception to a data rule.",
  "policy.taint_blocked":
    "Held something back because of what I had just read.",
  "safety.output_blocked": "Stopped myself saying something I shouldn't.",
  "safety.injection_flagged":
    "Flagged something I read as trying to give me orders.",
  "card.guard_hit": "Removed a card number.",
  "config.override_set": "An operator changed a setting.",
  "config.override_unset": "An operator cleared a setting.",
  "config.version_loaded": "Loaded a new version of my settings.",
  "adapter.killed": "An operator switched off a service I use.",
  "market.status_changed": "An operator changed your market's status.",
  "attestation.recorded": "Recorded a checked setting.",
  "attestation.expired": "A checked setting ran out.",
  "signoff.recorded": "Recorded a sign-off.",
  "crisis.count_reviewed": "Someone checked a year's crisis counts.",
  "signoff.expired": "A sign-off ran out.",
  "ai.prompt_deployed": "Started running new instructions.",
  "registry.proposed":
    "A founder proposed new wording for one of my instructions.",
  "registry.approved":
    "A founder approved new wording for one of my instructions.",
  "registry.activated": "Started using new wording for one of my instructions.",
  "registry.rolled_back":
    "Went back to earlier wording for one of my instructions.",
  "registry.killed":
    "Went back to my deployed wording for one of my instructions.",
  "ai.model_route_changed": "Switched which AI model I use.",
  "ai.eval_gate_result": "Recorded an evaluation of an AI model.",
  "subprocessor.changed": "Changed a service I rely on.",
  "rights.request_opened": "Took a request from you about your data.",
  "rights.request_closed": "Finished a request from you about your data.",
  "export.delivered": "Gave you a copy of your data.",
  "erasure.started": "Started deleting your data.",
  "erasure.carve_out_held": "Kept something back from a deletion.",
  "erasure.completed": "Finished deleting your data.",
  "retention.purge_ran": "Deleted things that had reached their time.",
  "legal_hold.set": "A legal hold was placed.",
  "legal_hold.released": "A legal hold was released.",
  "operator.signin": "An operator signed in.",
  "operator.signin_failed": "An operator failed to sign in.",
  "operator.founder_signin":
    "A founder signed in to change my instructions on the operator console.",
  "operator.role_changed": "An operator's role changed.",
  "operator.audit_read": "An operator read your record.",
  "operator.trace_read": "An operator read a trace of yours.",
  "operator.break_glass_opened":
    "Someone on our team was given access to your conversation.",
  "operator.break_glass_closed":
    "Someone on our team lost access to your conversation.",
  "operator.alert_verdict":
    "An operator judged one of the deployment's alerts.",
  "operator.alert_ack":
    "An operator acknowledged one of the deployment's alerts, or took that back.",
  "operator.vendor_items_cleared":
    "An operator recorded sound effects or songs as deleted by hand on a vendor's website.",
  "operator.fields_dropped":
    "An operator deleted stored words that could no longer be unlocked.",
  "audit.verify_ran": "Checked that my record hasn't been changed.",
  "audit.verify_failed": "Found a problem checking my record.",
  "audit.export_created": "An operator exported the record.",
  "audit.anchor_gap_recorded":
    "An operator recorded that a copy of the record kept elsewhere had gone missing.",
  "audit.cell_moved":
    "An operator recorded that the record moved to a new server.",
  "audit.anchor_copies_imported":
    "An operator copied earlier copies of the record into the place they are kept now.",
  "audit.logging_stopped": "Stopped recording, for a restart.",
  "audit.logging_started": "Started recording.",
  "incident.opened": "Opened an incident.",
  "incident.clock_set": "Set a deadline on an incident.",
  "incident.notified": "Told someone about an incident.",
  "incident.closed": "Closed an incident.",
  "case.opened": "Opened a case for someone on our team to look at.",
  "case.closed": "Closed a case someone on our team looked at.",
  "compute.machine_opened":
    "Opened a private machine to run code for something you asked.",
  // Money and counts (decisions OV6, OV9): operators' own entries, on the system's chain.
  "cost.fixed_recorded": "An operator entered one of our monthly bills.",
  "cost.invoice_recorded": "An operator entered a vendor's invoice.",
  "kpi.exported": "An operator exported counts with nobody on them.",
  // Circles (9A, CR1 to CR14).
  "circle.invited": "Made an invite to your circle, when you asked.",
  "circle.scope_granted":
    "Recorded something both of you agreed to share in your circle.",
  "circle.scope_ended": "Stopped sharing something in your circle.",
  "circle.left": "Took you out of someone's circle, when you asked.",
  "circle.spend_asked":
    "Asked someone in your circle to approve a spend over the cap you agreed.",
  "circle.spend_answered": "Recorded a yes or a no on a spend in your circle.",
  "circle.escalated":
    "Told someone in your circle a reminder of yours had no tap, as you agreed.",
  "circle.line_sent": "Sent a line to someone in your circle, as you agreed.",
  "circle.name_set": "Set the name people here find you by.",
  "circle.request_sent": "Asked someone to connect, when you asked.",
  "circle.request_answered": "Recorded your answer to a request to connect.",
  "circle.blocked": "Blocked someone, when you asked.",
  "circle.list_changed": "Made or changed a group of yours, when you asked.",
  "circle.message_sent":
    "Sent a message or a file to someone here, when you asked.",
  "circle.sent_forgotten":
    "Took back what you sent someone here, when you asked.",
};

/**
 * The reasons an operator's read of someone's usage counts carries (plan 3.8, the card's
 * conditions): the operator API's card, by alias or by invite, and the host's own.
 */
const usageCardReadReasons: ReadonlySet<string> = new Set([
  "ops.api.account",
  "usage_card",
]);

/** The parts of a ledger row that say what came of it, which is as much the record as its type. */
export interface RecordRow {
  readonly type: string;
  readonly decision?: string | null | undefined;
  readonly reasonCode?: string | null | undefined;
  /** What the row is about, as the ledger refers to it: one tool call's rows share it. */
  readonly targetRef?: string | null | undefined;
  /**
   * On an irreversible call's ending row, how many people besides them its result showed it
   * reached (a calendar write's guests, SXS2-C2-15's cold check), and nothing of who. Left out
   * where the result showed nothing of it, which says nothing either way.
   */
  readonly itemCount?: number | null | undefined;
}

/**
 * What an irreversible call was, by the kind of thing its tool does (SXS2-C2-15): the row keeps the
 * tool's name as its reason code, and never what it carried, so the line names the kind ("an
 * email", "an event on your calendar") and nothing more. A tool it has no kind for, or a row with
 * no tool, is said as before: something that can't be undone.
 */
interface ActedWords {
  /** As it reads once done: "Sent an email for you." */
  readonly done: string;
  /**
   * As it reads once done where its row counts the people besides them it reached: "Added an event
   * to your calendar and invited 2 guests." A calendar tells its guests itself.
   */
  readonly doneTold?: ((count: number) => string) | undefined;
  /** After "Tried", "Stopped before" and "Set about": "sending an email". */
  readonly doing: string;
  /** After "Did not go ahead with": "an email". */
  readonly what: string;
}

/** "1 guest", "2 guests". */
const guestsCounted = (count: number) =>
  `${String(count)} ${count === 1 ? "guest" : "guests"}`;

const eventAdded = {
  done: "Added an event to your calendar.",
  doneTold: (count: number) =>
    `Added an event to your calendar and invited ${guestsCounted(count)}.`,
  doing: "adding an event to your calendar",
  what: "an event for your calendar",
} as const satisfies ActedWords;

const eventChanged = {
  done: "Changed an event on your calendar.",
  doneTold: (count: number) =>
    `Changed an event on your calendar, and its ${guestsCounted(count)} ${count === 1 ? "was" : "were"} told.`,
  doing: "changing an event on your calendar",
  what: "a change to an event on your calendar",
} as const satisfies ActedWords;

// A delete's result shows nobody, so its line says what the calendar does for anyone invited.
const eventDeleted = {
  done: "Deleted an event from your calendar, and anyone invited to it was told.",
  doing: "deleting an event from your calendar",
  what: "deleting an event from your calendar",
} as const satisfies ActedWords;

const actedByTool: ReadonlyMap<string, ActedWords> = new Map(
  Object.entries({
    "calendar-create-event": eventAdded,
    "calendar-update-event": eventChanged,
    "calendar-delete-event": eventDeleted,
    "outlook-calendar-create-event": eventAdded,
    "outlook-calendar-update-event": eventChanged,
    "outlook-calendar-delete-event": eventDeleted,
    "slack-post": {
      done: "Posted a message in your team chat for you.",
      doing: "posting a message in your team chat",
      what: "a post in your team chat",
    },
    "teams-post": {
      done: "Posted a message in your team chat for you.",
      doing: "posting a message in your team chat",
      what: "a post in your team chat",
    },
  } satisfies Record<string, ActedWords>)
);

const email = {
  done: "Sent an email for you.",
  doing: "sending an email",
  what: "an email",
} as const satisfies ActedWords;

const mailTools: ReadonlySet<string> = new Set([
  "gmail-send",
  "outlook-send",
  "agent-email-send",
  "mail-send-drafts",
  "on-behalf-reply",
]);

const actedByAct: Readonly<Record<Exclude<Act, "read" | "write">, ActedWords>> =
  {
    send: {
      done: "Sent a message to someone for you.",
      doing: "sending a message to someone",
      what: "a message to someone",
    },
    pay: {
      done: "Made a payment for you.",
      doing: "making a payment",
      what: "a payment",
    },
    book: {
      done: "Booked something for you.",
      doing: "booking something",
      what: "a booking",
    },
    share: {
      done: "Shared something of yours.",
      doing: "sharing something of yours",
      what: "sharing something of yours",
    },
  };

/** The kind of thing a row's tool does, or undefined where nothing here can name it. */
function actedWordsOf(tool: string | null | undefined): ActedWords | undefined {
  if (tool === undefined || tool === null || tool === "") return undefined;
  const named = actedByTool.get(tool);
  if (named !== undefined) return named;
  if (mailTools.has(tool)) return email;
  // Pay first, then book, send and share: a tool that books and pays is what money moved for.
  const acts = actsOf(tool, undefined);
  const first = (["pay", "book", "send", "share"] as const).find((act) =>
    acts.includes(act)
  );
  return first === undefined ? undefined : actedByAct[first];
}

/**
 * How an irreversible call ended. It has one ending row however it went, so the type alone says
 * nothing about whether it happened: someone who said no must not read that it was finished.
 * `failed` could have got part way at a vendor, so it does not say nothing happened. Named by what
 * its tool does where that is known (SXS2-C2-15).
 */
function endingOfAction(
  decision: string | null | undefined,
  tool?: string | null,
  /** How many people besides them its result showed it reached, where the row keeps that. */
  othersTold?: number | null
) {
  const acted = actedWordsOf(tool);
  if (acted !== undefined) {
    switch (decision) {
      case "completed":
        return othersTold !== undefined &&
          othersTold !== null &&
          othersTold > 0 &&
          acted.doneTold !== undefined
          ? acted.doneTold(othersTold)
          : acted.done;
      case "rejected":
        return `Did not go ahead with ${acted.what}: you said no.`;
      case "failed":
        return `Tried ${acted.doing}, and it did not finish.`;
      case "interrupted":
      case "abandoned":
        return `Stopped before finishing ${acted.doing}.`;
      default:
        return `Set about ${acted.doing}, and my record doesn't say how it ended.`;
    }
  }
  switch (decision) {
    case "completed":
      return whatHappened["action.irreversible_done"];
    case "rejected":
      return "Did not go ahead with something that can't be undone.";
    case "failed":
      return "Tried something that can't be undone, and it did not finish.";
    case "interrupted":
    case "abandoned":
      return "Stopped before finishing something that can't be undone.";
    default:
      return "Set about something that can't be undone, and my record doesn't say how it ended.";
  }
}

/**
 * Something we started. Someone who set a reminder did ask, and this should not say otherwise. The
 * row goes on ahead of the send, so it says what it knows: a provider can still refuse it.
 */
function proactiveLine(reason: string | null | undefined) {
  switch (reason) {
    case "reminder":
    case "reminder_no_health":
      return "Set out to send you a reminder you set.";
    case "report":
    case "report_no_health":
      return "Set out to tell you how something you set up went.";
    default:
      return whatHappened["send.proactive"];
  }
}

function requestEnding(decision: string | null | undefined) {
  switch (decision) {
    case "answered":
    case "completed":
      return whatHappened["rights.request_closed"];
    case "cancelled":
      return "Dropped a request from you about your data, as you said.";
    default:
      return "Closed a request from you about your data without acting on it.";
  }
}

function approvalLapse(decision: string | null | undefined) {
  return decision === "withdrawn"
    ? "Dropped a question to you, because you moved on."
    : whatHappened["approval.expired"];
}

/** The sentence for a row. Anything the ledger holds that nothing here knows is still reported. */
/**
 * A change in a connected account, by the tool that made it, so "did you update HubSpot?" is
 * answered from the record and names where (W-44). The record holds which tool, never what it
 * wrote, so the line says what kind of change it was and nothing more.
 */
function connectorWriteLine(tool: string | null | undefined) {
  switch (tool) {
    case "crm-update":
      return "Changed a record in your CRM, after your yes.";
    case "crm-create-contact":
      return "Added a contact to your CRM, after your yes.";
    case "mail-draft-reply":
      return "Saved a draft in your email.";
    case "inbox-act":
      return "Archived an email, or set a reminder for one, from your inbox card.";
    default:
      return whatHappened["connector.write"];
  }
}

export function recordLine(row: RecordRow): string {
  switch (row.type) {
    case "connector.write":
      return connectorWriteLine(row.reasonCode);
    case "action.irreversible_done":
    case "action.irreversible_stopped":
      return endingOfAction(row.decision, row.reasonCode, row.itemCount);
    case "send.third_party": {
      // By the tool that sent it, where it is one that sends: "Sent an email for you." (SXS2-C2-15).
      const sent = actedWordsOf(row.reasonCode);
      return sent !== undefined &&
        row.reasonCode &&
        actsOf(row.reasonCode, undefined).includes("send")
        ? sent.done
        : whatHappened["send.third_party"];
    }
    case "send.proactive":
      return proactiveLine(row.reasonCode);
    case "rights.request_closed":
      return requestEnding(row.decision);
    case "approval.expired":
      return approvalLapse(row.decision);
    case "web.read":
      return row.reasonCode === "page"
        ? "Read a page on the web."
        : whatHappened["web.read"];
    case "operator.audit_read":
      return row.reasonCode !== undefined &&
        row.reasonCode !== null &&
        usageCardReadReasons.has(row.reasonCode)
        ? "An operator looked at your usage counts."
        : whatHappened["operator.audit_read"];
    default: {
      const known = Object.entries(whatHappened).find(
        ([key]) => key === row.type
      );
      return known?.[1] ?? `Recorded: ${row.type}.`;
    }
  }
}

/**
 * Rows that say the same thing on every model call, so a person's answer holds one line and a
 * count for them. Left to fill the page they hid what someone asked about: 8 lines of 12, and an
 * approved purchase off the end in about ten turns. The file from an export still has each one.
 */
export function foldsInAnswer(type: string) {
  return type === "policy.exception_used";
}

/**
 * The kinds of thing someone asks whether we did ("did you send that?", "did you pay it?", "did
 * you update HubSpot?", wave 7 leftover 16, XD14).
 */
export const askedWhetherKinds = ["sent", "paid", "booked", "updated"] as const;
export type AskedWhether = (typeof askedWhetherKinds)[number];

/** The ledger's own rows for each kind. A row of one of these is the only way to have done it. */
const rowsOfKind: Readonly<Record<AskedWhether, readonly AuditEventType[]>> = {
  sent: ["send.third_party"],
  paid: [
    "purchase.submitted",
    "purchase.confirmed",
    "purchase.credential_issued",
  ],
  booked: ["purchase.submitted", "purchase.confirmed"],
  // A change in a connected account: a CRM record, a contact, a draft, an archived email (W-44).
  updated: ["connector.write"],
};

/** The ledger types a "did you?" reads, so a thousand reads never crowd them out (finding 59). */
export function typesOfKind(kind: AskedWhether): readonly string[] {
  return [
    ...rowsOfKind[kind],
    "action.irreversible_done",
    "action.irreversible_stopped",
  ];
}

/** The act a "did you?" asks about, as the provenance layer names what a tool does (PV6). */
const actOfKind: Readonly<Record<"paid" | "booked", Act>> = {
  paid: "pay",
  booked: "book",
};

/**
 * Whether an irreversible call's row could be this kind of thing (SXS2-C2-15 and its cold check,
 * amending WQ1). "Sent" is anything that could have reached someone: a send, a share, a payment, a
 * booking a vendor hears of, and a calendar write, whose guests the calendar itself emails (an
 * invitation, an update, a cancellation). So only a finished call whose row shows it reached nobody
 * but them is left out of it: a hold with no guests. "Paid" and "booked" go by what the tool does,
 * since no tool can pay or book that is not named for it. A row whose tool is not named, or names a
 * tool nothing here knows the acts of, could be anything and still counts, so "no" is said only
 * when the record holds nothing that could be it.
 */
function couldBeOfKind(kind: AskedWhether, row: RecordRow) {
  if (kind === "updated") return true;
  if (kind === "sent") return !reachedNobodyElse(row);
  const tool = row.reasonCode;
  if (tool === undefined || tool === null || tool === "") return true;
  const acts = actsOf(tool, undefined);
  // `write` is what a tool nothing here names reads as: it could be anything, so it counts.
  return (
    acts.includes(actOfKind[kind]) || (acts.length === 1 && acts[0] === "write")
  );
}

/**
 * A finished call whose row shows it reached nobody but them: a calendar write whose result had
 * nobody on it besides its organiser, so nobody was invited, told or sent anything. A call of a tool
 * that sends or pays, and any row that keeps no count (an older row, a delete, one that stopped),
 * could have reached someone, and is never this.
 */
function reachedNobodyElse(row: RecordRow) {
  const tool = row.reasonCode;
  if (
    row.type !== "action.irreversible_done" ||
    row.itemCount !== 0 ||
    tool === undefined ||
    tool === null ||
    tool === ""
  ) {
    return false;
  }
  const acts = actsOf(tool, undefined);
  return !acts.includes("send") && !acts.includes("pay");
}

/**
 * The rows that could be the thing they ask whether we did: every row of that kind, and every
 * irreversible call that did not end in a no and could have been that kind of thing (anything that
 * could have reached someone for "sent", a payment for "paid", a booking for "booked"; SXS2-C2-15
 * and its cold check). So "no" is said only when the record holds nothing that could be it, and
 * never from what a model remembers. Newest first, as the ledger lists them (wave 3c Q, WQ1).
 */
export function rowsThatCouldBe<TRow extends RecordRow>(
  kind: AskedWhether,
  rows: readonly TRow[]
): TRow[] {
  const types: readonly string[] = rowsOfKind[kind];
  // A call whose own row of that kind is kept (a send that went) is said once, by that row.
  const saidByKind = new Set(
    rows.flatMap((row) =>
      types.includes(row.type) && row.targetRef ? [row.targetRef] : []
    )
  );
  return rows.filter(
    (row) =>
      types.includes(row.type) ||
      ((row.type === "action.irreversible_done" ||
        row.type === "action.irreversible_stopped") &&
        row.decision !== "rejected" &&
        couldBeOfKind(kind, row) &&
        !(
          row.type === "action.irreversible_done" &&
          row.targetRef &&
          saidByKind.has(row.targetRef)
        ))
  );
}
