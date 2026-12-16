/**
 * Deferred tool loading (plan O.3, F24; decision CSP2). A rarely used tool stays off a person's
 * tool list, and the framework's own catalog finds it when the coordinator asks for it
 * (`eve__search`, then `eve__tool`), so each call carries fewer definitions and the framework
 * counts fewer against the compaction line. A tool that safety, rights or a commit depend on is
 * never deferred: it has to be in front of the model, by its own name, on every call that holds
 * it. Pure.
 */
import { z } from "zod";

/** The tools a person's own turn holds deferred: niche work, read or reversible, none that pays. */
export const deferredTools: readonly string[] = [
  // An investor's desk (thesis, deal flow, portfolio), all but what reaches anyone or stops or
  // forgets anything.
  "thesis-set",
  "thesis-show",
  "intro-find",
  "lp-note-draft",
  "deal-flow-draft",
  "deal-flow-triage",
  "deal-flow-rerank",
  "portfolio-set",
  "portfolio-sheet",
  // Care circles, past the invite, the ETA and taking either back, which reach other people.
  "care-reminder-set",
  "circle-list",
  // Finding a time with someone by the best route, the circle first (AGR-s1-2): a read that sends
  // nothing, in place of the circle's own finder.
  "find-time",
  // Errands with businesses, their own agent first, then email (AGR-s2-2): a read that sends
  // nothing; each send is agent_ask's or agent-email-send's, never deferred.
  "business-errand",
  // Which bots on the chat channel may reach them (AGR-s3-1): a list and its changes, each asked.
  "agent-bots",
  // People messaging: a name and groups, past the request and a message, which reach someone;
  // block, mute and forgetting what was sent stay loaded (PXI5).
  "people-name",
  "people-group",
  // The money desk's notes and invoices, never a payment, and never turning the desk off.
  "invoice-make",
  "invoice-update",
  "price-protect",
  "money-note",
  "money-update",
  // Briefs, prep and chasers.
  "briefs-set",
  "prep-brief",
  "chasers-find",
  // Recipes and site recipes.
  "recipes-save",
  "recipes-run",
  "recipes-update",
  "recipes-list",
  "site-recipes-list",
  // How they write.
  "style-note",
  "style-note-change",
  "style-note-learn",
  // The rest that is asked for by name, rarely.
  "week-recap",
  "crm-quiet-deals",
  "linkedin-mail",
  // A search across their team chat, which the catalog finds when they ask for one (DCHAT7).
  "slack-search",
  "teams-search",
  "fill_pdf_form",
  // A changed copy of a Word, Excel or PowerPoint file they sent, asked for by name (MOF3).
  "edit_document",
  "edit_image",
  "make_image",
  // A picture made here, sent again or to their store when they ask (W18).
  "send_picture",
  // A reaction GIF, asked for by name or offered rarely (MCH6).
  "send_reaction_gif",
  // A slideshow video of their photos with a narration, asked for by name (MMV3).
  "make_video",
  // A long recording heard with its times, and a closer look at a video they sent (MTH1, MVQ2).
  "transcribe_audio",
  "look_at_video",
  // Narration, sound and music, asked for by name (MNS6).
  "make_audio",
  "make_sound",
  "clean_audio",
  "remind-at-place",
  "kept_results",
  "filed-list",
  "after_sale_follow",
  "ride_link",
  "google-tasks-list",
  "google-tasks-add",
  "google-tasks-done",
  "meeting-notes",
  // A Notion database's rows, read when they name one (F07, CWK5).
  "notion-database-query",
  // Their other apps through the catalogue (the apps round, CMCMPTOOLS6): finding one, a link to
  // connect it, and a read. A change there (`app-do`) is irreversible, so it is never deferred.
  "app-find",
  "app-connect",
  "app-read",
];

/**
 * Never deferred, whatever the list above says: the tools that safety, rights or a commit depend
 * on. `tests/agent/deferred-tools.test.ts` holds the two lists apart, and holds every irreversible
 * tool out of deferral too.
 */
export const neverDeferred = {
  safety: [
    "ask_location",
    "scam-check",
    "set_spend_limits",
    "simple-mode",
    "agent-email-allow",
    "agent-email-remove",
    // Block and mute another person here (PX9): their protection from someone, by name (PXI5).
    "people-change",
  ],
  rights: [
    "change_consent",
    "what_did_you_do",
    "what_do_you_know",
    "delete_everything",
    "export_my_data",
    "forget_login",
    "request_memory_page",
    "forget_pay_details",
    "profile__forget_memory",
    "profile__remove_memory",
    "profile__correct_memory",
    "workstreams__forget",
    "filed-delete",
    "disconnect-account",
    "google-disconnect",
    "team-disconnect",
    "stop_sharing_page",
    // What forgets, deletes or stops what they shared, or what reaches someone else for them
    // (R3CY8): "forget my thesis", "stop sending Dhruv my ETA", "turn the money desk off".
    "thesis-forget",
    "site-recipes-delete",
    "deal-flow-stop",
    "circle-change",
    "people-forget",
    "care-reminders",
    "money-desk",
  ],
  commit: [
    "confirm_commitment",
    "offer_next",
    "buy",
    "finish_purchase",
    "cancel_purchase",
    "return_purchase",
    "book_travel",
    "manage_table",
    "manage_trip",
    "pay_by_upi",
    "pay_under_mandate",
    "set_payment_mandate",
    "confirm_payment_mandate",
    "revoke_payment_mandate",
    "refund_payment",
    "bill_pay_buttons",
    "subscription-cancel",
    "hold_tickets",
    "order_quote",
    "gmail-send",
    "outlook-send",
    "mail-send-drafts",
    "agent-email-send",
    "on-behalf-reply",
    "start_task",
    "plan_errand",
    "errand_control",
    "automations-create",
  ],
} as const;

const never: ReadonlySet<string> = new Set(Object.values(neverDeferred).flat());
const deferred: ReadonlySet<string> = new Set(
  deferredTools.filter((name) => !never.has(name))
);

/**
 * Of the names a session reached for, oldest first, the rare tools it brings back: the last
 * `atMost` distinct ones (R3CY9), so a long session that reached for many keeps the room a turn
 * needs. Every other name is kept, since only a deferred one is ever left off the list.
 */
export function lastReached(
  names: readonly string[],
  /** `deferredToolLoading.bringBackAtMost` in `config/settings.ts`. */
  atMost: number
): ReadonlySet<string> {
  const rare: string[] = [];
  for (const name of names.toReversed()) {
    if (!deferred.has(name) || rare.includes(name)) continue;
    if (rare.length >= atMost) continue;
    rare.push(name);
  }
  return new Set([...names.filter((name) => !deferred.has(name)), ...rare]);
}

/**
 * A tool result that brings deferred tools back for the session's next call (OM-1, ruling E13): a
 * code job refused as a picture names the picture tools, so the coordinator holds them by name
 * from then on, and no turn carries their words before that. A result is our code's, never a
 * model's, and is read with this at the boundary where calls are read.
 */
export const bringsBackSchema = z.looseObject({
  brings_back: z.array(z.string()).max(4),
});

/** Of the names a result brought back, the deferred ones: nothing else changes by it. */
export function broughtBack(names: readonly string[]): readonly string[] {
  return names.filter((name) => deferred.has(name));
}

/**
 * Our own questions and offers that a deferred tool answers (WT16): a result of the tool on the left
 * asks them something ("may I learn how you write?", "offer to connect it") whose yes is the tool on
 * the right, and brings that tool back by `brings_back`, so the turn that answers holds it by name
 * and never has to find it. A result of any other tool, or a name it is not listed with here,
 * brings nothing back, since a result can carry words from outside (OX12).
 */
export const ourQuestionsBringBack = {
  // "May I learn how you write from your last 50 sent emails?" before a first draft in their voice.
  "mail-draft-reply": ["style-note-learn"],
  "deal-flow-draft": ["style-note-learn"],
  "portfolio-nudge": ["style-note-learn"],
  "intro-ask": ["style-note-learn"],
  "intro-make": ["style-note-learn"],
  "style-note": ["style-note-learn"],
  // "Re-rank the deal flow card?" after the thesis changed; the thesis asked for before a triage;
  // the portfolio asked for before a chase.
  "thesis-set": ["deal-flow-rerank"],
  "deal-flow-triage": ["thesis-set"],
  "portfolio-chase": ["portfolio-set"],
  // "Connect it?" for an app of theirs that is not connected, or not any more.
  "app-read": ["app-connect"],
  "app-do": ["app-connect"],
  "connect-account": ["app-connect"],
  // A link to connect an app, whose finishing resumes their ask with the tools that read it, so
  // that turn holds them by name and never has to search for them (OLK8, the 2026-11-27 search).
  "app-connect": ["app-find", "app-read"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const questionsByTool: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(ourQuestionsBringBack)
);

/** Of the names one of our tools' results brought back, the ones its question may bring (WT16). */
export function broughtBackBy(
  tool: string,
  names: readonly string[]
): readonly string[] {
  const asks = questionsByTool.get(tool) ?? [];
  return broughtBack(names).filter((name) => asks.includes(name));
}

/**
 * Whether a tool goes deferred on this call: it is on the list, it is not irreversible, nothing
 * that safety, rights or a commit depend on, and nothing this session has already offered or
 * reached for by name, so a yes to an offer of it, or a second use, finds it in the list.
 */
export function defersTool(input: {
  readonly name: string;
  readonly effectClass: string | undefined;
  readonly reachedThisSession: ReadonlySet<string>;
}) {
  return (
    deferred.has(input.name) &&
    (input.effectClass === "read" || input.effectClass === "reversible") &&
    !input.reachedThisSession.has(input.name)
  );
}
