/**
 * The lists of the outside-text lint (`no-raw-outside-text`; decisions SCV1, SCV4; design 3.4).
 * Outside text reaches a model only as a `Screened` value or as our own words, and these lists say
 * where code may still handle it otherwise. Every list here may only shrink: a file comes off once
 * its step of the boundary lands (`tests/content-screen/outside-policy.test.ts` fails on an entry
 * that no longer does what it is listed for), and a new file is never added, it goes through the
 * boundary instead.
 */

/** Where `mintScreened` may be called from: only the screen mints a `Screened` value. */
export const mintsScreened: readonly string[] = [
  "agent/lib/messaging/screen.ts",
];

/** Where `asUntrustedData` and `untrustedFields` belong: the safety layer and the screen. */
export const ownsUntrusted: readonly string[] = [
  "agent/lib/messaging/screen.ts",
];
export const ownsUntrustedFolders: readonly string[] = [
  "core/safety/",
  "core/content-screen/",
];

/**
 * Modules a model's request goes out from that the canary suite probes, so a field they hand on
 * unscreened fails it (`tests/content-screen/outside-canary.test.ts`).
 */
export const canaryPipelines: readonly string[] = [
  "agent/lib/commerce/fine-print/check.ts",
  // An errand's provisional reading: search results to a writer and a judge (SCV-PV20).
  "agent/lib/monitors/provisional.ts",
  // The judge's peer-transcript check (AGR-s3-4): the draft for another agent and the person's
  // words, each through the screen, to the decision layer.
  "agent/lib/a2a/peer-check.ts",
  // A subject watch's read-out (round 7, R7-13): the one mail it waits for, through the screen as
  // a background read, to a writer of the values it holds.
  "agent/lib/monitors/pull.ts",
  "agent/subagents/browser-agent/lib/commit.ts",
  // Whether a loose end is a job's own ask (OWN234): the reading's and the planner's labels,
  // through the screen as a background read, to the decision layer.
  "agent/lib/errands/same-ask.ts",
  // A count's second read of first-time senders (QCN14): the name, address and subject of each,
  // through the screen as fields of the count's one read, to the decision layer (`tally names`).
  "agent/tools/tally.ts",
];

/** Modules whose model requests carry only our own words and the person's, each with why. */
export const oursOnly: readonly string[] = [
  // The handle's reading (AMH12, AMH24): our questions and product facts, and the name they signed
  // up with as `plainName` leaves it, letters and digits only (SCV-PV20).
  "agent/lib/agent-mail/handles.ts",
  // Whether a first message asks for something (SXS2-8): our question, and the person's own typed
  // words alone, with nothing attached, forwarded or shared, read once they agreed.
  "agent/lib/messaging/first-words.ts",
  // A comparison's plan (SXSY2-1): the registry's words and their own message (`planRequest`),
  // never what a model wrote for the job.
  "agent/lib/research/plan.ts",
  // What a deep dive's plan asks them first (SXSY2-10): the registry's questions, their own message
  // and the plan, which is their own words as code settled them (`scopeReading`).
  "agent/lib/research/scope.ts",
  // Whom a count of who went quiet includes (QCN50, QCN51): the registry's questions, their own
  // message as a start reads it (`requestOf`, as the plan's is), the ask of their last job as it
  // keeps it (`task.request`), and, for a typed answer, our own question and choices and their reply.
  // Its answer only picks one of three scopes or asks; it never starts anything their tap would not.
  "agent/lib/orchestration/quiet-scope.ts",
  // Whether a question is theirs alone to answer (SXS2-C3-10): the registry's question, and the
  // question and choices the coordinator wrote for its own question tool, the words it is about to
  // put to them as ours.
  "agent/lib/messaging/recommended.ts",
  // Feedback from the chat (FBK2, FBK4): the noticing question reads the person's own words on
  // their own turn, and asks nothing where the turn carries anyone else's; the draft's reading reads
  // words our own model wrote about what our product did, scrubbed in code before it is asked. Each
  // answer is a chance of yes that can only stop an offer or a note, never start one.
  "agent/lib/feedback/notice.ts",
  "agent/lib/feedback/draft.ts",
  // Whether they asked to send one (FBK17): their own words since our last reply, as
  // `ownWordsSinceOurReply` leaves them, never a forward, a quote, a transcript or a group's. Its yes
  // only lets a second offer in the window be kept, which is still scrubbed, read and put to them
  // whole before anything is stored.
  "agent/lib/feedback/offer.ts",
  // A full answer's opener (OWN5): the registry's words, their own message as the job keeps it
  // (`task.request`, as the plan's is) and counts our code made of the answer (how many items it
  // ranked, skipped and tabled, its other facts, its parts, and whether their records were read),
  // never a line of it, so nothing a page, a mail or a model wrote for the job reaches it. Code
  // holds what it writes to the lines (`openerHolds`).
  "agent/lib/orchestration/full-answer.ts",
  // Whether a picture found for them shows what they asked to see (PIC4): the registry's words, and
  // `wanted`, which is only words they typed since our last reply or that reply said, as
  // `groundedSubject` keeps them, never a page's. The one part from outside is the picture itself,
  // no text, and the answer can only pass it over for the next page, never send or start anything.
  "agent/lib/cards/subject-photo.ts",
];

/** The one wrapper `defineTool` from `eve/tools` will go through (design 3.3, step 3). */
export const toolDefiners: readonly string[] = ["agent/lib/tools/define.ts"];

/** A module that hands eve's `defineTool` on under names of its own. */
interface ToolRelay {
  /** The module, without its extension. */
  readonly module: string;
  /** The names it exports that define a tool. */
  readonly names: readonly string[];
  /** Folders whose files may use it beside a file that may define a tool itself. */
  readonly usedFrom: readonly string[];
  /** It imports `defineTool` from `eve/tools` itself, unlisted, as the relay it is. */
  readonly onFramework: boolean;
}

/**
 * Modules that pass eve's `defineTool` on unchanged but for the words (batch 4a, PRG54). Importing
 * one of their names is defining a tool on the framework, so the rule holds each import of one,
 * by name, namespace or re-export, as it holds an import of `defineTool` from `eve/tools`: only a
 * file in `toolDefiners` or `rawDefineTool`, or in the relay's own `usedFrom`, may make it. The
 * registry's `registeredTool` alone may import eve's `defineTool` for that, and screens nothing:
 * door 1 is still `agent/lib/tools/define.ts`. Since registry batch 7b (PRG232) the registry's
 * `rawDefineTool` is its second name, eve's own definition for the files the registry's leftover
 * lists name, which screens nothing either. The browser worker's card scrub was already the
 * one way its tools are defined (`tests/source/browser-tool-results.test.ts`), and stays listed in
 * `rawDefineTool` itself. This list is pinned by `tests/content-screen/outside-policy.test.ts`.
 */
export const toolRelays: readonly ToolRelay[] = [
  {
    module: "agent/lib/registry/define",
    names: ["registeredTool", "rawDefineTool"],
    usedFrom: [],
    onFramework: true,
  },
  {
    module: "agent/subagents/browser-agent/lib/tool-results",
    names: ["defineTool", "registeredTool"],
    usedFrom: ["agent/subagents/browser-agent/tools/"],
    onFramework: false,
  },
];

/** Where the browser worker may read a page's words off a snapshot: its one view (`viewOf`). */
export const pageWordReaders: readonly string[] = [
  "agent/subagents/browser-agent/lib/reading.ts",
];

/**
 * What is not yet through the boundary, file by file, shrinking with each step (design section 4).
 * `unscreenedPipelines`: model requests that may carry outside words the canary does not probe.
 * `rawUntrusted`: callers of `asUntrustedData` that hand on a plain string. `rawDefineTool`: tools
 * defined straight on the framework, outside door 1's wrapper. `rawPageWords`: browser worker
 * code that reads a snapshot's words itself (code's own checks, the money readers and the binding,
 * which no model reads, are most of them).
 */
const unscreenedPipelines: readonly string[] = [
  "agent/lib/agent-mail/inbound.ts",
  "agent/lib/circles/relay.ts",
  "agent/lib/circles/reply.ts",
  "agent/lib/circles/scam.ts",
  "agent/lib/commerce/after-sale.ts",
  "agent/lib/decisions/fields.ts",
  "agent/lib/design/look.ts",
  "agent/lib/errands/control.ts",
  "agent/lib/google-workspace/work-inbox.ts",
  "agent/lib/investors/deals.ts",
  "agent/lib/investors/portfolio.ts",
  "agent/lib/live/offer.ts",
  "agent/lib/media/sound-checks.ts",
  "agent/lib/memory/consolidate.ts",
  "agent/lib/memory/occasions.ts",
  "agent/lib/memory/open-loops.ts",
  "agent/lib/memory/rules-in-job.ts",
  "agent/lib/messaging/abuse.ts",
  "agent/lib/messaging/action-cards.ts",
  "agent/lib/messaging/burst-ledger.ts",
  "agent/lib/messaging/connect-step.ts",
  "agent/lib/messaging/grant-answers.ts",
  "agent/lib/messaging/health.ts",
  "agent/lib/messaging/keep-out.ts",
  "agent/lib/messaging/offers.ts",
  "agent/lib/messaging/outbound.ts",
  "agent/lib/messaging/reacting.ts",
  "agent/lib/messaging/taint.ts",
  "agent/lib/messaging/unsend.ts",
  "agent/lib/messaging/voice-checklist.ts",
  "agent/lib/money/inbound.ts",
  "agent/lib/monitors/chase.ts",
  "agent/lib/monitors/errand.ts",
  "agent/lib/monitors/inbox.ts",
  "agent/lib/orchestration/chat-check.ts",
  "agent/lib/orchestration/compaction-check.ts",
  "agent/lib/orchestration/fan-in.ts",
  "agent/lib/orchestration/second-look.ts",
  "agent/lib/orchestration/start.ts",
  "agent/lib/proactive/before-moments.ts",
  "agent/lib/proactive/follow-ups.ts",
  "agent/lib/proactive/help.ts",
  "agent/lib/proactive/precall.ts",
  "agent/lib/research/relevance.ts",
  "agent/lib/rights/erase-scope.ts",
  "agent/lib/schedules/their-language.ts",
  "agent/lib/schedules/tools.ts",
  "agent/lib/trips/intake.ts",
  "agent/lib/trips/receipts.ts",
  "agent/lib/work/drafts.ts",
  "agent/lib/work/triage.ts",
  "agent/subagents/browser-agent/lib/offer-pass.ts",
  "agent/tools/apps.ts",
  "agent/tools/make_video.ts",
  "agent/tools/schedules.ts",
  "agent/tools/transcribe_audio.ts",
];

const rawUntrusted: readonly string[] = [
  "agent/lib/cards/report.ts",
  "agent/lib/circles/relay.ts",
  "agent/lib/circles/scam.ts",
  "agent/lib/commerce/fine-print/check.ts",
  "agent/lib/commerce/options.ts",
  "agent/lib/compute/fan-out/steps.ts",
  "agent/lib/errands/control.ts",
  "agent/lib/google-workspace/read.ts",
  "agent/lib/google-workspace/work-inbox.ts",
  "agent/lib/investors/deals.ts",
  "agent/lib/investors/portfolio.ts",
  "agent/lib/memory/occasions.ts",
  "agent/lib/messaging/action-cards.ts",
  "agent/lib/messaging/connect-step.ts",
  "agent/lib/messaging/grant-answers.ts",
  "agent/lib/messaging/health.ts",
  "agent/lib/messaging/offers.ts",
  "agent/lib/messaging/outbound.ts",
  "agent/lib/messaging/taint.ts",
  "agent/lib/messaging/unsend.ts",
  "agent/lib/messaging/voice-checklist.ts",
  "agent/lib/monitors/errand.ts",
  "agent/lib/orchestration/fan-in.ts",
  "agent/lib/orchestration/second-look.ts",
  "agent/lib/orchestration/start.ts",
  "agent/lib/proactive/before-moments.ts",
  "agent/lib/proactive/follow-ups.ts",
  "agent/lib/proactive/help.ts",
  "agent/lib/proactive/precall.ts",
  "agent/lib/rights/erase-scope.ts",
  "agent/lib/schedules/their-language.ts",
  "agent/lib/schedules/tools.ts",
  "agent/lib/work/drafts.ts",
  "agent/lib/work/triage.ts",
  "agent/subagents/browser-agent/lib/reading.ts",
  "agent/subagents/browser-agent/tools/download_file.ts",
  "agent/subagents/code-agent/tools/bring_connector_data.ts",
  "agent/subagents/code-agent/tools/bring_page_file.ts",
  "agent/subagents/code-agent/tools/hand_back_file.ts",
  "agent/tools/monitors.ts",
  "agent/tools/pdf_form.ts",
  "agent/tools/people-send.ts",
  "agent/tools/schedules.ts",
  "agent/tools/search_messages.ts",
  "agent/tools/web_fetch.ts",
  "core/agent-mail/filing.ts",
  "core/browser/handoff.ts",
  "core/browser/stage.ts",
  "core/cards/text.ts",
  "core/circles/relay.ts",
  "core/commerce/fine-print.ts",
  "core/documents/invoice.ts",
  "core/errands/note.ts",
  "core/judge/asked-rest.ts",
  "core/judge/chat.ts",
  "core/judge/compaction.ts",
  "core/judge/monitor.ts",
  "core/judge/own-message.ts",
  "core/judge/questions.ts",
  "core/media/notes.ts",
  "core/media/recording.ts",
  "core/memory-search/supersede.ts",
  "core/memory/consolidate.ts",
  "core/memory/moments.ts",
  "core/memory/open-loops.ts",
  "core/monitors/chase.ts",
  "core/monitors/errand.ts",
  "core/orchestration/fan-in.ts",
  "core/pages/assemble.ts",
  "core/research/relevance.ts",
  "core/steps/questions.ts",
  "core/trips/ticket.ts",
  "core/turn/burst.ts",
  "core/turn/inbound-body.ts",
  "core/turn/lookup.ts",
  "core/turn/offer.ts",
];

const rawDefineTool: readonly string[] = [
  "agent/lib/compute/hand-back-page.ts",
  "agent/lib/compute/keep-recipe.ts",
  "agent/lib/compute/readback.ts",
  "agent/lib/deferred-tools.ts",
  "agent/lib/documents/their-file.ts",
  "agent/lib/money/keep-statement.ts",
  "agent/lib/orchestration/their-files.ts",
  "agent/lib/orders/tools.ts",
  "agent/lib/profile-memory.ts",
  "agent/lib/teams/digest-tool.ts",
  "agent/lib/teams/folder-tool.ts",
  "agent/memory/personal_info.ts",
  "agent/memory/workstreams.ts",
  "agent/subagents/browser-agent/lib/tool-results.ts",
  "agent/subagents/code-agent/lib/paged-read.ts",
  "agent/subagents/code-agent/tools/bash.ts",
  "agent/subagents/code-agent/tools/bring_connector_data.ts",
  "agent/subagents/code-agent/tools/bring_file.ts",
  "agent/subagents/code-agent/tools/bring_page_file.ts",
  "agent/subagents/code-agent/tools/check_kept.ts",
  "agent/subagents/code-agent/tools/check_licence.ts",
  "agent/subagents/code-agent/tools/check_results.ts",
  "agent/subagents/code-agent/tools/grep.ts",
  "agent/subagents/code-agent/tools/hand_back_file.ts",
  "agent/subagents/code-agent/tools/python_session.ts",
  "agent/subagents/code-agent/tools/search_files.ts",
  "agent/subagents/code-agent/tools/unlock_file.ts",
  "agent/tools/after_sale.ts",
  "agent/tools/agent_email.ts",
  "agent/tools/app.ts",
  "agent/tools/appointments.ts",
  "agent/tools/apps.ts",
  "agent/tools/ask_location.ts",
  "agent/tools/audio_making.ts",
  "agent/tools/automations.ts",
  "agent/tools/booking.ts",
  "agent/tools/calendar.ts",
  "agent/tools/cards.ts",
  "agent/tools/check_bill.ts",
  "agent/tools/circles.ts",
  "agent/tools/commitment.ts",
  "agent/tools/connections.ts",
  "agent/tools/contacts.ts",
  "agent/tools/crm.ts",
  "agent/tools/drive.ts",
  "agent/tools/edit_image.ts",
  "agent/tools/errands.ts",
  "agent/tools/forget_login.ts",
  "agent/tools/github.ts",
  "agent/tools/gmail.ts",
  "agent/tools/groups.ts",
  "agent/tools/investors.ts",
  "agent/tools/linear.ts",
  "agent/tools/live_view.ts",
  "agent/tools/look_at_video.ts",
  "agent/tools/make_video.ts",
  "agent/tools/marketing.ts",
  "agent/tools/meeting_notes.ts",
  "agent/tools/memory_page.ts",
  "agent/tools/money.ts",
  "agent/tools/monitors.ts",
  "agent/tools/notion.ts",
  "agent/tools/outlook.ts",
  "agent/tools/pages.ts",
  "agent/tools/pay.ts",
  "agent/tools/pay_mandates.ts",
  "agent/tools/pdf_form.ts",
  "agent/tools/people-links.ts",
  "agent/tools/people-send.ts",
  "agent/tools/purchases.ts",
  "agent/tools/read_parked.ts",
  "agent/tools/recipes.ts",
  "agent/tools/replies.ts",
  "agent/tools/report_findings.ts",
  "agent/tools/report_outcome.ts",
  "agent/tools/reservations.ts",
  "agent/tools/restore_version.ts",
  "agent/tools/rights.ts",
  "agent/tools/schedules.ts",
  "agent/tools/search_messages.ts",
  "agent/tools/send_reaction_gif.ts",
  "agent/tools/set_time_zone.ts",
  "agent/tools/show_page.ts",
  "agent/tools/site_recipes.ts",
  "agent/tools/slack.ts",
  "agent/tools/social.ts",
  "agent/tools/tasks.ts",
  "agent/tools/tasks_google.ts",
  "agent/tools/team.ts",
  "agent/tools/teams.ts",
  "agent/tools/tickets.ts",
  "agent/tools/time_at.ts",
  "agent/tools/transcribe_audio.ts",
  "agent/tools/travel_desk.ts",
  "agent/tools/triage.ts",
  "agent/tools/trips.ts",
  "agent/tools/upload_link.ts",
  "agent/tools/vault.ts",
  "agent/tools/voice_replies.ts",
  "agent/tools/web_fetch.ts",
  "agent/tools/web_search.ts",
  "agent/tools/workspace_files.ts",
];

const rawPageWords: readonly string[] = [
  "agent/subagents/browser-agent/tools/browser_act.ts",
  "agent/subagents/browser-agent/tools/hand_upi_to_app.ts",
  "agent/subagents/browser-agent/tools/send_page_photo.ts",
  "agent/subagents/browser-agent/tools/share_details.ts",
];

export const notYetThrough = {
  unscreenedPipelines,
  rawUntrusted,
  rawDefineTool,
  rawPageWords,
};
