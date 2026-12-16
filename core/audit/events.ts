/**
 * What the audit ledger can record. The list is closed: a type that is not here does not
 * compile, and each type says how long it is kept. The launch rows of the audit design,
 * plus additions. `action.irreversible_intent` is what the
 * write-ahead rule needs: a row has to exist before an irreversible action starts, and
 * `action.irreversible_done` (or `action.irreversible_stopped`, when it did not happen) can only be
 * written after it. `web.read` is so "what did you do?"
 * can say a turn read the web (decision G9), and `crisis.count_reviewed` is a person looking
 * over a figure before it can be published (G20). Periods are research defaults for counsel to
 * confirm, not a legal conclusion.
 *
 * Deferred, because they serve SOC 2 and business sales rather than launch:
 * `subprocessor.notice_sent`, `access_review.completed`, `vendor_review.completed`,
 * `pentest.completed`, `restore_test.completed`.
 */
import { z } from "zod";
import { PortError } from "../ports/common";

const auditTiers = ["R13", "R24", "R60"] as const;
export type AuditTier = (typeof auditTiers)[number];

const auditActorKinds = [
  "user",
  "agent",
  "worker",
  "operator",
  "system",
] as const;
/**
 * How long each type stays. A `Record` over the closed list, so a new type cannot arrive
 * without a tier. Approvals move to the longer tier when money is on them: see `auditTierOf`.
 */
const tierOfType = {
  "identity.linked": "R24",
  "identity.unlinked": "R24",
  "identity.market_assigned": "R24",
  "identity.market_changed": "R24",
  "identity.auth_failed": "R13",
  "gate.denied": "R13",
  "gate.decline_sent": "R13",
  "gate.waitlist_joined": "R13",
  "consent.recorded": "R60",
  "consent.revoked": "R60",
  "notice.shown": "R60",
  "age.attempted": "R60",
  "age.status_set": "R60",
  "age.minor_signal": "R60",
  "disclosure.first_sent": "R24",
  "crisis.referral_issued": "R60",
  "send.third_party": "R24",
  "send.proactive": "R24",
  "send.blocked": "R24",
  "approval.requested": "R24",
  "approval.granted": "R24",
  "approval.denied": "R24",
  "approval.expired": "R24",
  "action.irreversible_intent": "R24",
  "action.irreversible_done": "R24",
  // The ending of one that did not happen: said no to, run out, stopped or failed (OQ6).
  "action.irreversible_stopped": "R24",
  "purchase.intent_created": "R60",
  "purchase.credential_issued": "R60",
  "purchase.submitted": "R60",
  "purchase.confirmed": "R60",
  "purchase.failed": "R60",
  "purchase.handoff_sent": "R60",
  "connector.connected": "R24",
  "connector.disconnected": "R24",
  // What was kept of an account, deleted on their ask from the app, the account staying (9D).
  "connector.data_deleted": "R24",
  "connector.write": "R24",
  "connector.read": "R13",
  "apps.connected": "R24",
  "apps.disconnected": "R24",
  "vault.item_saved": "R24",
  "vault.item_deleted": "R24",
  "vault.item_used": "R24",
  "vault.use_refused": "R24",
  "browser.session_opened": "R13",
  // One machine opened for a code job (decision HX43): its adapter, its image by digest, its
  // egress and its limits as codes, and never a command, a path, a file or what it printed.
  "compute.machine_opened": "R13",
  "browser.human_handoff": "R13",
  // How a live handoff ended (decision BW11): an outcome code, never what they did there.
  "browser.human_handback": "R13",
  "browser.profile_deleted": "R13",
  // Per-site recipes (wave 3c M, REC5): which flow on which site, by codes, never a step or a value.
  "browser.recipe_saved": "R13",
  "browser.recipe_replayed": "R13",
  "browser.recipe_stale": "R13",
  "browser.recipe_deleted": "R13",
  // One per turn per port, and never what was asked or found, as `connector.read` is.
  "web.read": "R13",
  "policy.denied": "R13",
  "policy.approval_required": "R13",
  "policy.exception_used": "R13",
  "policy.taint_blocked": "R13",
  "safety.output_blocked": "R13",
  "safety.injection_flagged": "R13",
  "card.guard_hit": "R24",
  "config.override_set": "R24",
  "config.override_unset": "R24",
  "config.version_loaded": "R24",
  "adapter.killed": "R24",
  "market.status_changed": "R24",
  "attestation.recorded": "R60",
  "attestation.expired": "R60",
  "signoff.recorded": "R60",
  "crisis.count_reviewed": "R60",
  "signoff.expired": "R60",
  "ai.prompt_deployed": "R24",
  // The prompt registry's changes (design 4, batch 0): which artifact, which version and scope, and
  // the founder, never the words. Written in the same transaction as the change and its audit row.
  "registry.proposed": "R24",
  "registry.approved": "R24",
  "registry.activated": "R24",
  "registry.rolled_back": "R24",
  "registry.killed": "R24",
  "ai.model_route_changed": "R24",
  // Safety evidence, kept 2 years past the year it was made (au-esafety-codes, decision LB6).
  "ai.eval_gate_result": "R60",
  "subprocessor.changed": "R24",
  "rights.request_opened": "R24",
  "rights.request_closed": "R24",
  "export.delivered": "R24",
  "erasure.started": "R24",
  "erasure.carve_out_held": "R24",
  "erasure.completed": "R24",
  "retention.purge_ran": "R24",
  "legal_hold.set": "R24",
  "legal_hold.released": "R24",
  "operator.signin": "R13",
  "operator.signin_failed": "R13",
  // A founder signed in to make changes on the operator console, by a code sent to their own chat:
  // who, as their console name, and never the number or the code (decision PRG117).
  "operator.founder_signin": "R13",
  "operator.role_changed": "R13",
  "operator.audit_read": "R13",
  "operator.trace_read": "R13",
  "operator.break_glass_opened": "R24",
  "operator.break_glass_closed": "R24",
  // A founder's verdict on an alert event, real, false or unsure: each rule's precision (AA2).
  "operator.alert_verdict": "R13",
  // A firing page acknowledged, or taken back, with a reason code and an expiry (SQ7).
  "operator.alert_ack": "R13",
  // Sound effects and songs marked cleared by hand on the vendor's website, with a reason code and
  // how many (`pnpm ctl vendor-items cleared`; cold audit 348, A2E1). Deletion evidence, so R24.
  "operator.vendor_items_cleared": "R24",
  // Values sealed at rest that no key opens any more, removed by an operator with a reason code and
  // how many (`pnpm ctl vault drop-unopened`, DAR14). Deletion evidence, so R24.
  "operator.fields_dropped": "R24",
  "audit.verify_ran": "R24",
  "audit.verify_failed": "R24",
  "audit.export_created": "R24",
  // An operator's record that a checkpoint's copy outside is gone, and why (decision HKB2). On the
  // longest tier, so it stands as long as any checkpoint it explains.
  "audit.anchor_gap_recorded": "R60",
  // An operator's record that the deployment's cell changed between two checkpoints, which the
  // proof behind it still shows: the link holds and both are signed (decision OPH1). R60, like
  // the gap, so it stands as long as any checkpoint it explains.
  "audit.cell_moved": "R60",
  // An operator's record that checkpoints' copies kept in another store were copied into this
  // deployment's own, byte for byte, each matching its checkpoint (decision OPH31). R60, like the gap.
  "audit.anchor_copies_imported": "R60",
  "audit.logging_stopped": "R24",
  "audit.logging_started": "R24",
  "incident.opened": "R60",
  "incident.clock_set": "R60",
  "incident.notified": "R60",
  "incident.closed": "R60",
  // A sign someone is using this for work on patients, for an operator. See section 14.
  "case.opened": "R60",
  "case.closed": "R60",
  // Background work, each with one start and one end. See core/orchestration.
  "task.started": "R13",
  "task.ended": "R13",
  // What the judge came to, and what it stopped. Codes and counts, never what was claimed.
  "judge.verdict": "R13",
  "judge.chat_held": "R13",
  "judge.action_stopped": "R24",
  // A founder letting one tester into a beta market, and that being spent or taken back. LB2.
  "beta.invite_issued": "R24",
  "beta.invite_accepted": "R24",
  "beta.invite_revoked": "R24",
  // A founder giving one tester's beta window more days (P3's extension, TV4).
  "beta.window_extended": "R24",
  // The founders accepting a waitlist entry into the closed beta, and one entry's number shown to a
  // founder to reach out (FD2, CBT7, CBT10, CBT20). Codes only: nothing is mailed by itself. A seat
  // in the market of places alone carries where the number's own country is in its reason code,
  // `<how>.from.<market id>`, for the sanctions record (CBA4), and never the number.
  "beta.waitlist_accepted": "R24",
  "waitlist.entry_revealed": "R24",
  // The acceptance email sent from the product's own sender by `pnpm ctl beta accept --send` or
  // `beta resend` (CBA14): its reason code is a hash of the address, never the address.
  "beta.acceptance_sent": "R24",
  // One tester's own terms changed by `pnpm ctl beta set` (CBA12): its reason code names what.
  "beta.terms_changed": "R24",
  // A friend given a place through a founder's own invite link (WD6). Codes only, the inviter's
  // subject, never the friend's number.
  "beta.friend_invited": "R24",
  // A founder inviting a lead on the landing site's list by a single-use link of its own (WLA1),
  // with the lead's hash as subject and `hours_<n>` (or `lead_resend`) as its code; never the link.
  "beta.lead_invited": "R24",
  // A founder blocking or unblocking a lead, or an email domain (WLA8, WLA9). A domain is named by
  // a short hash of it as the target, never in the clear.
  "waitlist.lead_blocked": "R24",
  "waitlist.lead_unblocked": "R24",
  "waitlist.domain_blocked": "R24",
  "waitlist.domain_unblocked": "R24",
  // A hosted page's share link made or stopped by its owner (wave 4, A, HP6). Never its words.
  "page.shared": "R24",
  "page.unshared": "R24",
  // The agent added to a group for someone, and everything held from one deleted (GR1, GR5).
  "group.joined": "R13",
  "group.forgotten": "R13",
  // What the owner carries in a group: a poll put, a split or a reminder posted, a pause (GR8 to
  // GR13). Codes and counts, never a word of the room's.
  "group.poll_put": "R13",
  "group.split_posted": "R13",
  "group.reminded": "R13",
  "group.paused": "R13",
  // The agent's own address: mail filed, turned away, or sent with their yes (AM1 to AM8), and a
  // reply to mail it sent for them kept for them (AM12).
  "agent_mail.filed": "R13",
  "agent_mail.reply": "R13",
  "agent_mail.turned_away": "R13",
  // A mail they wrote to it taken as a message from them, or held, and its answer by email (EMC1).
  "agent_mail.message": "R13",
  "agent_mail.held": "R13",
  "agent_mail.answered": "R13",
  "agent_mail.sender_added": "R24",
  "agent_mail.sender_removed": "R24",
  // A change of the address's handle they asked for (AMH3); the old one's last day is its row.
  "agent_mail.address_changed": "R24",
  // A founder entering a fixed cost or a vendor's invoice through ctl, with the amount in the
  // sealed detail (observability plan 3.3.5, join J6): what reconciliation is checked against.
  "cost.fixed_recorded": "R24",
  "cost.invoice_recorded": "R24",
  // A KPI export through `pnpm ctl kpis export`, suppressed and rounded (plan 3.14, join J6).
  "kpi.exported": "R24",
  // Circles (9A, CR1 to CR14): an invite made, a line agreed by both or taken back, leaving, a
  // spend asked of the other and answered, an escalation of no tap, and a line to someone else.
  // Codes and ids, never a name or a word; a spend's amount only in the sealed detail.
  "circle.invited": "R24",
  "circle.scope_granted": "R60",
  "circle.scope_ended": "R60",
  "circle.left": "R24",
  "circle.spend_asked": "R60",
  "circle.spend_answered": "R60",
  "circle.escalated": "R24",
  "circle.line_sent": "R13",
  // People messaging (PX): a name set, a request made and answered, a block, a list changed.
  // Codes and ids only: the request's id as a hashed target, never who it was to (D1, A18).
  "circle.name_set": "R24",
  "circle.request_sent": "R24",
  "circle.request_answered": "R24",
  "circle.blocked": "R24",
  "circle.list_changed": "R24",
  // A person's line to another (PX3, PX4): the sender's hash, the kind and the count, and never the
  // receiver (A18). A take-back of what they sent, by count.
  "circle.message_sent": "R13",
  "circle.sent_forgotten": "R60",
} as const satisfies Readonly<Record<string, AuditTier>>;

export type AuditEventType = keyof typeof tierOfType;

/** The whole closed list, for whoever has to offer it as a choice. */
export const auditEventTypes: readonly string[] = Object.keys(tierOfType);

/**
 * How an irreversible action's intent ends on the ledger (OQ6): `action.irreversible_done` only when
 * it ran to the end, and anything else, with its outcome as the decision, as what it was. An
 * unsubscribe that ran out of time, or failed on a missing permission, was written done in v0.31.0.
 */
export function irreversibleEndingOf(decision: string | undefined) {
  return decision === "completed"
    ? ("action.irreversible_done" as const)
    : ("action.irreversible_stopped" as const);
}

export function isAuditEventType(value: string): value is AuditEventType {
  return Object.hasOwn(tierOfType, value);
}

const approvalPrefix = "approval.";

/** Money keeps an approval on the longer tier, because it is the evidence for a dispute. */
export function auditTierOf(
  type: AuditEventType,
  options: { readonly money?: boolean | undefined } = {}
): AuditTier {
  return options.money === true && type.startsWith(approvalPrefix)
    ? "R60"
    : tierOfType[type];
}

/**
 * What a text column may hold: a code, an identifier or a hash. There is no space, so a
 * sentence cannot be stored, whatever a caller passes. The database has the same check.
 */
const codePattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;

export function isAuditCode(value: string) {
  return codePattern.test(value);
}

const codeSchema = z.string().regex(codePattern);

/** Amount, payee and the like. Encrypted, outside the chain, and erasable. */
const auditDetailSchema = z.strictObject({
  amountMinor: z.number().int().nonnegative().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .optional(),
  payee: z.string().min(1).max(200).optional(),
  domain: z.string().min(1).max(253).optional(),
  consentTemplate: codeSchema.optional(),
});
export type AuditDetail = z.infer<typeof auditDetailSchema>;

/**
 * One thing to record. Who and what are given in the clear here and only ever reach a row
 * as a keyed hash. Nothing on this shape can carry what a person or a model wrote: every
 * text field is a code, and a free-form value is rejected before any database is touched.
 */
const onTheListSchema = z.string().refine(isAuditEventType);

export const auditEventSchema = z.strictObject({
  type: z.custom<AuditEventType>(
    (value) => onTheListSchema.safeParse(value).success
  ),
  actor: z.strictObject({
    kind: z.enum(auditActorKinds),
    /** Hashed under the subject's key. Never a phone number in a row. */
    id: z.string().min(1).max(500).optional(),
  }),
  /** The keyed subject hash a `Ctl` carries. Absent means the system's own chain. */
  subject: z
    .string()
    .regex(/^[a-f0-9]{16,64}$/u)
    .optional(),
  target: z
    .strictObject({
      kind: codeSchema,
      /** Hashed under the subject's key. The value itself goes nowhere. */
      id: z.string().min(1).max(100_000),
    })
    .optional(),
  /** `__default__` and its like go without their underscores, as `default`. */
  market: z
    .string()
    .transform((id) => id.replace(/^_+|_+$/gu, ""))
    .pipe(codeSchema)
    .optional(),
  subnational: codeSchema.optional(),
  channel: codeSchema.optional(),
  adapter: codeSchema.optional(),
  rule: codeSchema.optional(),
  decision: codeSchema.optional(),
  effectClass: z.enum(["read", "reversible", "irreversible"]).optional(),
  approvalId: codeSchema.optional(),
  traceId: codeSchema.optional(),
  policyVersion: codeSchema.optional(),
  reasonCode: codeSchema.optional(),
  /** How many, for a row that stands for several, such as one turn's connector reads. */
  itemCount: z.number().int().nonnegative().optional(),
  detail: auditDetailSchema.optional(),
  /** What makes a repeat of this event the same event. Hashed before it is stored. */
  dedupeKey: z.string().min(1).max(500).optional(),
  /** Puts an approval on the longer tier. */
  money: z.boolean().optional(),
  /** Epoch ms. Left out, the ledger's clock decides. */
  at: z.number().int().positive().optional(),
});
export type AuditEventInput = z.input<typeof auditEventSchema>;
export type AuditEvent = z.output<typeof auditEventSchema>;

/**
 * The ledger could not write a row for something that must not happen without one. The
 * action stops here, and the person gets the honest line. Nothing retries it: a ledger
 * that is down will not be fixed by asking again inside this call.
 */
export class AuditUnavailableError extends PortError {
  constructor(cause?: unknown) {
    super("audit.unavailable", "The audit ledger could not record this.", {
      cause,
    });
    this.name = "AuditUnavailableError";
  }
}
