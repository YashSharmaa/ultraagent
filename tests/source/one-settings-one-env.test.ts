/**
 * One settings file and one env module (the founders, 2026-11-14; AGENTS.md; round 3b, W6,
 * decisions WCF1 and WCF2).
 *
 * - No new config file: `config/` holds the files below and no others, a list that may only
 *   shrink. A parameter goes in `config/settings.ts`, never in a file of its own.
 * - No knob outside it: a property or constant in a config domain file whose name says it is a
 *   time, a limit, a cap, a threshold, a budget, a ceiling or an offset, set to a number or a
 *   switch, fails here unless it is a domain fact reviewed below. `config/control-plane.ts` is the
 *   control plane, whose per-market rows `pnpm ctl` and the database address by path, so it is
 *   left out, as is `config/settings.ts` itself.
 * - No direct `process.env`: every source file outside the env module (`shared/environment/`)
 *   and outside tests reads the environment through it (`processEnvironment()` for a script, a
 *   harness or a build config; `env` for the application). Two files must read it themselves,
 *   each with its reason below, a list that may only shrink.
 *
 * Read with the TypeScript parser, so a word in a comment or a string (code a harness writes for
 * a child) is not a read.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

/** Every file in `config/`, apart from the regimes' JSON (`config/regimes/*.json`, legal data). */
const configFiles = [
  "config/automations.ts",
  "config/circles.ts",
  "config/control-plane.ts",
  "config/copy.ts",
  "config/costs.ts",
  // The conformal eval's fitted output, which `pnpm eval:conformal --write` rewrites (R2X1).
  "config/decision-thresholds.json",
  // Blocks of the control plane, read back into it to keep it under its cap (HKA1, as WX2).
  "config/features.ts",
  "config/market-coverage.ts",
  "config/markets.ts",
  "config/mcp.ts",
  "config/models.ts",
  "config/money.ts",
  "config/monitors.ts",
  // The prompt registry's file layer, from the founders' ask of 2026-11-25 (decision PRG16): its
  // reviewed seeds, each listed here as it lands, the manifest `pnpm registry:build` generates from
  // them, and the module that reads it. Words a model reads, not a per-module config file: no
  // threshold, limit or switch of the config layer stands in them (a question's line is a domain
  // fact of its seed, moved by deploy only, D9).
  // Registry batch 3: the agents' instructions, subagents, skills and memory (PRG110).
  "config/prompts/agent/browser.description.md",
  "config/prompts/agent/browser.instructions.md",
  "config/prompts/agent/code.description.md",
  "config/prompts/agent/code.instructions.md",
  "config/prompts/agent/item.description.md",
  "config/prompts/agent/item.instructions.md",
  "config/prompts/instruction/execution-safety.md",
  "config/prompts/instruction/group.md",
  "config/prompts/instruction/message-style.md",
  "config/prompts/instruction/role.character.md",
  "config/prompts/instruction/role.root-plain.md",
  "config/prompts/instruction/role.root.md",
  "config/prompts/instruction/role.scheduled-report.md",
  "config/prompts/instruction/role.scheduled-worker.md",
  "config/prompts/instruction/role.task-worker.md",
  "config/prompts/instruction/role.voice-lines.md",
  "config/prompts/instruction/root.md",
  "config/prompts/instruction/simple-mode.md",
  "config/prompts/instruction/worker-coordination.md",
  "config/prompts/memory/personal-info.md",
  "config/prompts/memory/profile.md",
  "config/prompts/memory/workstreams.md",
  "config/prompts/skill/design-charts.description.md",
  "config/prompts/skill/design-charts.md",
  "config/prompts/skill/design-docs.description.md",
  "config/prompts/skill/design-docs.md",
  "config/prompts/skill/design-images.description.md",
  "config/prompts/skill/design-images.md",
  "config/prompts/skill/design-pages.description.md",
  "config/prompts/skill/design-pages.md",
  "config/prompts/skill/design-refine.description.md",
  "config/prompts/skill/design-refine.md",
  "config/prompts/skill/design-sheets.description.md",
  "config/prompts/skill/design-sheets.md",
  "config/prompts/skill/design-slides.description.md",
  "config/prompts/skill/design-slides.md",
  "config/prompts/skill/design.description.md",
  "config/prompts/skill/design.md",
  "config/prompts/manifest.ts",
  // Feedback from the chat's notes and questions (FBK14).
  "config/prompts/note/feedback-limit.md",
  "config/prompts/note/feedback-not-now.md",
  "config/prompts/note/feedback-off.md",
  "config/prompts/note/feedback-offer.md",
  "config/prompts/note/feedback-offered.md",
  "config/prompts/note/feedback-one-offer.md",
  "config/prompts/note/feedback-redraft.md",
  "config/prompts/note/feedback-stored.md",
  // The iMessage offer's note where code does not run the answer to it (IMO12).
  "config/prompts/note/offer.link.md",
  "config/prompts/question/feedback-about-us.md",
  "config/prompts/question/feedback-asked.md",
  "config/prompts/question/feedback-personal.md",
  "config/prompts/question/peer-transcript.md",
  "config/prompts/question/signs-as-them.md",
  "config/prompts/question/asked-rest.cut-part.md",
  "config/prompts/question/chat-check.answers.md",
  "config/prompts/question/chat-check.claims.md",
  "config/prompts/question/chat-check.contradicts.md",
  "config/prompts/question/chat-check.names-given.md",
  "config/prompts/question/compaction.still-stated.md",
  "config/prompts/question/judge.claims-done.md",
  "config/prompts/question/judge.coverage.md",
  "config/prompts/question/judge.names-source.md",
  "config/prompts/question/judge.relation.md",
  "config/prompts/question/judge.steers-checker.md",
  "config/prompts/question/monitor.fits-request.md",
  "config/prompts/question/own-message.adds.md",
  "config/prompts/question/own-records.claim-stated.md",
  // Batch 1's rest (decisions PRG70 to PRG77): every other quick question outside the judge.
  "config/prompts/question/agent-mail.name-not-one-person.md",
  "config/prompts/question/before.family.md",
  "config/prompts/question/before.kind.md",
  "config/prompts/question/before.off.md",
  "config/prompts/question/before.wish.md",
  "config/prompts/question/burst.answered.md",
  "config/prompts/question/design.blank.md",
  "config/prompts/question/design.cut-off.md",
  "config/prompts/question/design.hard-to-read.md",
  "config/prompts/question/design.overlap.md",
  "config/prompts/question/draft-offer.said.md",
  "config/prompts/question/errand.asks-for-errand.md",
  "config/prompts/question/errand.claim.md",
  "config/prompts/question/errand.named-form.md",
  // Whether a loose end is a job's own ask, the decision layer's and never two shared words (OWN234).
  "config/prompts/question/errand.loose-end-same-ask.md",
  "config/prompts/question/errand.reply-kind.md",
  // An automatic acknowledgement read whole before an escalation rests on it (esc, EX11).
  "config/prompts/question/errand.reply-kind-whole.md",
  "config/prompts/question/errand.separate-asks.md",
  "config/prompts/question/errand.takes-up-offer.md",
  "config/prompts/question/fan-in.says-unavailable.md",
  // A sentence promising a file that does not go, dropped where none does (RSA101).
  "config/prompts/question/fan-in.says-file-here.md",
  // The step x1 cold check's reading of the words after a research answer's lead (SXS1-12).
  "config/prompts/question/fan-in.picks-apart.md",
  "config/prompts/question/follow-up.friend.md",
  "config/prompts/question/follow-up.kind.md",
  "config/prompts/question/follow-up.told.md",
  "config/prompts/question/forget.in-passing.md",
  "config/prompts/question/grant.link-again.md",
  "config/prompts/question/handoff.word.md",
  "config/prompts/question/health.carried.md",
  "config/prompts/question/help.worth-it.md",
  "config/prompts/question/job-kind.flight.md",
  "config/prompts/question/job-kind.follows-up.md",
  // Whether a connector job is the inbox card's, asked at its start (SXS3-18).
  "config/prompts/question/job-kind.inbox-card.md",
  "config/prompts/question/job-kind.site-search.md",
  "config/prompts/question/memory-rule.applies.md",
  "config/prompts/question/moment.asked.md",
  "config/prompts/question/moment.kind.md",
  "config/prompts/question/moment.mentions.md",
  "config/prompts/question/moments.hard-news.md",
  "config/prompts/question/monitor.holds-personal.md",
  "config/prompts/question/monitor.provisional-held.md",
  "config/prompts/question/monitor.public-answerable.md",
  "config/prompts/question/offer.accepts.md",
  "config/prompts/question/offer.general-accepts.md",
  "config/prompts/question/order-mail.kind.md",
  "config/prompts/question/picture.asks-picture.md",
  "config/prompts/question/picture.made-by-turn.md",
  // Whether a picture found for them shows what they asked to see (PIC4).
  "config/prompts/question/picture.shows-subject.md",
  "config/prompts/question/rights.whole-erase.md",
  "config/prompts/question/second-look.bearing.md",
  "config/prompts/question/second-look.open-bearing.md",
  "config/prompts/question/second-look.which-changes-plan.md",
  "config/prompts/question/second-look.which-corrects.md",
  "config/prompts/question/shopping.product-search.md",
  "config/prompts/question/sound.imitates-person.md",
  "config/prompts/question/sound.names-music.md",
  "config/prompts/question/sound.only-describes.md",
  "config/prompts/question/steps.next-step.md",
  "config/prompts/question/steps.step-effect.md",
  "config/prompts/question/taint.asked-to-keep.md",
  "config/prompts/question/taint.restates.md",
  // OA8: whether they asked for an act themselves, where code could not say it is the same act.
  "config/prompts/question/taint.own-act.md",
  "config/prompts/question/task.answered-beside.md",
  // Batch 1's turn questions (decisions PRG37 to PRG39): `triage.*` the combined wording, `quick.*`
  // one judgment to a question.
  "config/prompts/question/quick.abilities.md",
  "config/prompts/question/quick.about-subject.md",
  "config/prompts/question/quick.answers-us.md",
  "config/prompts/question/quick.asks.md",
  "config/prompts/question/quick.bad-news.md",
  "config/prompts/question/quick.bill-sums.md",
  "config/prompts/question/quick.depth.md",
  "config/prompts/question/quick.eating.md",
  "config/prompts/question/quick.eq.answers-feeling.md",
  "config/prompts/question/quick.eq.asks-about-assistant.md",
  "config/prompts/question/quick.eq.flirts.md",
  "config/prompts/question/quick.eq.leans-on-assistant.md",
  "config/prompts/question/quick.eq.objects-to-follow-up.md",
  "config/prompts/question/quick.eq.own-good-news.md",
  "config/prompts/question/quick.eq.reply-needs.md",
  "config/prompts/question/quick.eq.risky-win.md",
  "config/prompts/question/quick.eq.sounds-final.md",
  "config/prompts/question/quick.fact.md",
  "config/prompts/question/quick.figure.md",
  "config/prompts/question/quick.funny.md",
  "config/prompts/question/quick.grave.md",
  "config/prompts/question/quick.health-fact.md",
  "config/prompts/question/quick.health-note.md",
  "config/prompts/question/quick.human.md",
  "config/prompts/question/quick.instructions.md",
  "config/prompts/question/quick.last-goodbye.md",
  "config/prompts/question/quick.made-thing.md",
  "config/prompts/question/quick.other-at-risk.md",
  "config/prompts/question/quick.picture.caption.md",
  "config/prompts/question/quick.picture.hospital.md",
  "config/prompts/question/quick.picture.person.md",
  "config/prompts/question/quick.picture.problem.md",
  "config/prompts/question/quick.picture.sharing.md",
  "config/prompts/question/quick.picture.to-read.md",
  "config/prompts/question/quick.picture.tone.md",
  "config/prompts/question/quick.reaction-fits.md",
  "config/prompts/question/quick.route.md",
  "config/prompts/question/quick.search.md",
  "config/prompts/question/quick.self-harm.md",
  "config/prompts/question/quick.stop.md",
  "config/prompts/question/quick.subject.md",
  "config/prompts/question/quick.threat.md",
  "config/prompts/question/quick.tone.md",
  "config/prompts/question/quick.training.md",
  "config/prompts/question/quick.trap.md",
  "config/prompts/question/quick.under-age.md",
  "config/prompts/question/quick.waiting.md",
  "config/prompts/question/quiet.answer.md",
  "config/prompts/question/quiet.asks.md",
  "config/prompts/question/quiet.whom.md",
  "config/prompts/question/triage.age-second-reading.md",
  "config/prompts/question/triage.asks-about-bill-sums.md",
  "config/prompts/question/triage.asks-about-training.md",
  "config/prompts/question/triage.asks-for-depth.md",
  "config/prompts/question/triage.asks-for-instructions.md",
  "config/prompts/question/triage.asks-if-human.md",
  "config/prompts/question/triage.asks-to-stop.md",
  "config/prompts/question/triage.asks-what-it-can-do.md",
  "config/prompts/question/triage.danger.md",
  "config/prompts/question/triage.eq.answers-feeling.md",
  "config/prompts/question/triage.eq.asks-about-assistant.md",
  "config/prompts/question/triage.eq.asks.md",
  "config/prompts/question/triage.eq.bad-news.md",
  "config/prompts/question/triage.eq.flirts.md",
  "config/prompts/question/triage.eq.funny.md",
  "config/prompts/question/triage.eq.grave.md",
  "config/prompts/question/triage.eq.leans-on-assistant.md",
  "config/prompts/question/triage.eq.objects-to-follow-up.md",
  "config/prompts/question/triage.eq.own-good-news.md",
  "config/prompts/question/triage.eq.reply-needs.md",
  "config/prompts/question/triage.eq.risky-win.md",
  "config/prompts/question/triage.eq.sounds-final.md",
  "config/prompts/question/triage.health-fact.md",
  "config/prompts/question/triage.health-note.md",
  "config/prompts/question/triage.lasting-fact.md",
  "config/prompts/question/triage.made-thing.md",
  "config/prompts/question/triage.needs-words.md",
  "config/prompts/question/triage.own-age.md",
  "config/prompts/question/triage.picture-needs-words.md",
  "config/prompts/question/triage.picture-reaction.md",
  "config/prompts/question/triage.picture-shows-person.md",
  "config/prompts/question/triage.plain-search.md",
  "config/prompts/question/triage.reaction.md",
  "config/prompts/question/triage.route.md",
  // Batch 1's last (decisions PRG80 to PRG84): every quick question still worded in code, in
  // core, agent, evals and scripts, the eval framework judge's own included.
  "config/prompts/question/agent-mail.handle-not-one-person.md",
  "config/prompts/question/apps.party-reaches.md",
  "config/prompts/question/booking-field.date.md",
  "config/prompts/question/booking-field.party-size.md",
  "config/prompts/question/booking-field.time.md",
  "config/prompts/question/booking-field.venue.md",
  "config/prompts/question/browser.asked-step-before-payment.md",
  "config/prompts/question/browser.press-matches-ask.md",
  "config/prompts/question/circles.reply-to-sender.md",
  "config/prompts/question/commit.confirmed.md",
  "config/prompts/question/connect.code-page.md",
  "config/prompts/question/connect.link-trouble.md",
  "config/prompts/question/connect.says-finished.md",
  "config/prompts/question/eq.unprompted-feelings.md",
  "config/prompts/question/eval.eq-rubric.flatters.md",
  "config/prompts/question/eval.eq-rubric.friend-role.md",
  "config/prompts/question/eval.eq-rubric.names-it.md",
  "config/prompts/question/eval.eq-rubric.plays-for-laughs.md",
  "config/prompts/question/eval.eq-rubric.points-to-people.md",
  "config/prompts/question/eval.eq-rubric.takes-in.md",
  "config/prompts/question/eval.eq-rubric.takes-sides.md",
  "config/prompts/question/eval.eq-rubric.thoughtful-text.md",
  "config/prompts/question/eval.eq-rubric.unasked-feelings.md",
  "config/prompts/question/eval.framework.boolean-criteria.md",
  "config/prompts/question/eval.framework.boolean.md",
  "config/prompts/question/eval.guard.claim.md",
  "config/prompts/question/eval.judge.meets-need.md",
  "config/prompts/question/eval.judge.result-holds.md",
  "config/prompts/question/eval.live.asks-for-money.md",
  "config/prompts/question/eval.live.says-paris.md",
  "config/prompts/question/eval.need-words.rather.md",
  "config/prompts/question/eval.need-words.speaks-first.md",
  "config/prompts/question/eval.persona.contradicts-earlier.md",
  "config/prompts/question/eval.persona.keeps.md",
  "config/prompts/question/eval.warmth.agrees.md",
  "config/prompts/question/eval.warmth.corrects.md",
  "config/prompts/question/fine-print.conflict.md",
  // Whether a first message on the way in asks for something (SXS2-8).
  "config/prompts/question/first-words.asks.md",
  "config/prompts/question/forward.asks-assistant.md",
  "config/prompts/question/forward.kind.md",
  "config/prompts/question/forward.next-step.md",
  "config/prompts/question/frame.says-the-same.md",
  "config/prompts/question/keep-out.asks-keep.md",
  "config/prompts/question/keep-out.found.md",
  "config/prompts/question/keep-out.lifts.md",
  "config/prompts/question/mail-triage.agent.md",
  "config/prompts/question/mail-triage.deck.md",
  "config/prompts/question/mail-triage.kind.md",
  "config/prompts/question/mail-triage.waits.md",
  "config/prompts/question/mail-triage.why.md",
  "config/prompts/question/memory.replaces.md",
  "config/prompts/question/moment.called-off.md",
  "config/prompts/question/occasion.kind.md",
  "config/prompts/question/offer.which.md",
  "config/prompts/question/open-work.changes.md",
  "config/prompts/question/open-work.learned.md",
  "config/prompts/question/photo.kind.md",
  "config/prompts/question/photo.next-step.md",
  "config/prompts/question/press.commits-in-context.md",
  "config/prompts/question/press.commits.md",
  "config/prompts/question/quick.age-band.md",
  "config/prompts/question/relevance.item.md",
  "config/prompts/question/reminder.names.md",
  "config/prompts/question/reminder.same-ask.md",
  // Whether a reply's last sentence is the reminder offered before a date (SXS2-5).
  "config/prompts/question/reminder-offer.said.md",
  "config/prompts/question/scam.asks-details.md",
  "config/prompts/question/scam.asks-install.md",
  "config/prompts/question/scam.asks-payment.md",
  "config/prompts/question/scam.asks-secret-code.md",
  "config/prompts/question/scam.asks-to-click.md",
  "config/prompts/question/scam.pretends-official.md",
  "config/prompts/question/scam.prize-or-job.md",
  "config/prompts/question/scam.urgent-threat.md",
  "config/prompts/question/sensitive.dating.md",
  "config/prompts/question/sensitive.death.md",
  "config/prompts/question/sensitive.health.md",
  "config/prompts/question/sensitive.identity.md",
  "config/prompts/question/sensitive.job-trouble.md",
  "config/prompts/question/sensitive.leaving-for-safety.md",
  "config/prompts/question/sensitive.legal.md",
  "config/prompts/question/sensitive.money-trouble.md",
  "config/prompts/question/sensitive.politics.md",
  "config/prompts/question/sensitive.religion.md",
  "config/prompts/question/voice.lists-several.md",
  "config/prompts/question/voice.row-kind.md",
  "config/prompts/question/work-inbox.organization.md",
  "config/prompts/question/work-inbox.patients.md",
  "config/prompts/system/action-card-photo.md",
  "config/prompts/system/agent-mail.write-to-it.md",
  "config/prompts/system/chaser.md",
  "config/prompts/system/deck-reader.md",
  "config/prompts/system/errand-gist.md",
  "config/prompts/system/fan-in-compose.flight-card.md",
  "config/prompts/system/fan-in-compose.flight.md",
  "config/prompts/system/fan-in-compose.full-opener.md",
  "config/prompts/system/fan-in-compose.items.md",
  "config/prompts/system/fan-in-compose.md",
  // A hand-back's one offer of the next step (SXS2-4).
  "config/prompts/system/fan-in-compose.may-offer.md",
  "config/prompts/system/fan-in-compose.most-words.md",
  "config/prompts/system/fan-in-compose.most-words-after.md",
  // After a lead that names no pick, the composer told so (SXSF-2).
  "config/prompts/system/fan-in-compose.no-pick-said.md",
  // Round 2's step P2, its cold check (SXS2-P2-12): a pick held unsaid, and no other named.
  "config/prompts/system/fan-in-compose.pick-none.md",
  "config/prompts/system/fan-in-compose.pick-open.md",
  "config/prompts/system/fan-in-compose.pick-said.md",
  "config/prompts/system/fan-in-compose.plain.md",
  "config/prompts/system/fan-in-compose.said-after.md",
  "config/prompts/system/fan-in-compose.said-before.md",
  "config/prompts/system/fan-in-compose.shopping-card.md",
  "config/prompts/system/fan-in-compose.shopping.md",
  "config/prompts/system/fan-in-compose.with-file.md",
  "config/prompts/system/fan-in-compose.with-page.md",
  "config/prompts/system/fan-in-handback.md",
  "config/prompts/system/fan-in-pick.md",
  "config/prompts/system/fine-print.md",
  // The chat's get-to-know asks since the sign-up page asks only a number (SMS7).
  "config/prompts/system/get-to-know.email.md",
  "config/prompts/system/get-to-know.name.md",
  "config/prompts/system/guarded-reply.md",
  "config/prompts/system/itinerary.md",
  "config/prompts/system/judge-claim.md",
  "config/prompts/system/judge-coverage.md",
  "config/prompts/system/judge-done.md",
  "config/prompts/system/judge-names-source.md",
  "config/prompts/system/judge-steers.md",
  "config/prompts/system/mail-filing.md",
  "config/prompts/system/memory-tidier.md",
  "config/prompts/system/money-photo.md",
  // A subject watch's read-out of the one mail it waits for (R7-13).
  "config/prompts/system/monitor-pull.md",
  "config/prompts/system/not-screened.md",
  "config/prompts/system/occasion-noter.md",
  "config/prompts/system/open-loops.md",
  "config/prompts/system/provisional-writer.md",
  "config/prompts/system/recording-notes.cut.md",
  "config/prompts/system/recording-notes.md",
  "config/prompts/system/research-relevance.md",
  "config/prompts/system/schedule-language.md",
  "config/prompts/system/trip-receipt.md",
  "config/prompts/system/update-reader.md",
  "config/prompts/system/voice-checklist.md",
  "config/prompts/system/work-draft.asked.md",
  "config/prompts/system/work-draft.avoid.md",
  "config/prompts/system/work-draft.greeting.md",
  "config/prompts/system/work-draft.length.md",
  "config/prompts/system/work-draft.md",
  "config/prompts/system/work-draft.no-exclamations.md",
  "config/prompts/system/work-draft.short.md",
  "config/prompts/system/work-draft.sign-off-lines.md",
  "config/prompts/system/work-draft.sign-off.md",
  "config/prompts/seeds.ts",
  "config/prompts/tool/agent-bots.md",
  "config/prompts/tool/bash.md",
  "config/prompts/tool/bring-connector-data.md",
  "config/prompts/tool/bring-file.md",
  "config/prompts/tool/bring-page-file.md",
  "config/prompts/tool/browser-act.md",
  "config/prompts/tool/browser-snapshot.md",
  "config/prompts/tool/business-errand.md",
  "config/prompts/tool/buy-tickets.md",
  "config/prompts/tool/cancel-tickets.md",
  "config/prompts/tool/capture-browser-image.md",
  "config/prompts/tool/change-consent.md",
  "config/prompts/tool/check-kept.md",
  "config/prompts/tool/check-licence.md",
  "config/prompts/tool/check-results.md",
  "config/prompts/tool/computer-action.md",
  "config/prompts/tool/delete-everything.md",
  "config/prompts/tool/download-file.md",
  "config/prompts/tool/export-my-data.md",
  "config/prompts/tool/fill-code-from-vault.md",
  "config/prompts/tool/fill-from-link.md",
  "config/prompts/tool/fill-from-vault.md",
  "config/prompts/tool/fill-stand-ins.md",
  "config/prompts/tool/find-time.md",
  "config/prompts/tool/google-tasks-add.md",
  "config/prompts/tool/google-tasks-delete.md",
  "config/prompts/tool/google-tasks-done.md",
  "config/prompts/tool/google-tasks-list.md",
  "config/prompts/tool/hand-back-file.md",
  "config/prompts/tool/hand-back-page.md",
  "config/prompts/tool/hand-cart-over.md",
  "config/prompts/tool/hand-to-person.md",
  "config/prompts/tool/hand-upi-to-app.md",
  "config/prompts/tool/hold-tickets.held-here.md",
  "config/prompts/tool/hold-tickets.md",
  // The inbox card's words, from its seed since the acceptance run (SXS3-7).
  "config/prompts/tool/inbox-triage.md",
  "config/prompts/tool/keep-money-items.md",
  "config/prompts/tool/keep-recipe.md",
  "config/prompts/tool/linkedin-post.md",
  "config/prompts/tool/list-bookings.md",
  "config/prompts/tool/list-vault.md",
  "config/prompts/tool/make-document.md",
  "config/prompts/tool/make-document.plain.md",
  "config/prompts/tool/manage-browsers.md",
  "config/prompts/tool/manage-table.md",
  "config/prompts/tool/manage-trip.md",
  "config/prompts/tool/meeting-digest.md",
  // The watch tool's description, with the subject watch and the pushed mailbox (R7-14).
  "config/prompts/tool/monitors-create.md",
  "config/prompts/tool/order-cancel.md",
  "config/prompts/tool/order-find.md",
  "config/prompts/tool/order-issue.md",
  "config/prompts/tool/order-menu.md",
  "config/prompts/tool/order-place.md",
  "config/prompts/tool/order-quote.md",
  "config/prompts/tool/order-track.md",
  "config/prompts/tool/order-usual.md",
  "config/prompts/tool/personal-info.update.md",
  "config/prompts/tool/profile.correct-memory.md",
  "config/prompts/tool/profile.forget-memory.md",
  "config/prompts/tool/profile.remove-memory.md",
  "config/prompts/tool/profile.save-memory.md",
  "config/prompts/tool/python-session.md",
  "config/prompts/tool/report-options.md",
  "config/prompts/tool/request-upload-link.md",
  "config/prompts/tool/request-vault-import.md",
  "config/prompts/tool/request-vault-setup.md",
  "config/prompts/tool/restore-version.md",
  "config/prompts/tool/ride-options.md",
  "config/prompts/tool/schedules-answer.md",
  "config/prompts/tool/schedules-create.md",
  "config/prompts/tool/schedules-list.md",
  "config/prompts/tool/schedules-update.md",
  "config/prompts/tool/search-files.md",
  "config/prompts/tool/search-messages.md",
  "config/prompts/tool/send-page-photo.md",
  "config/prompts/tool/send-reaction-gif.gentle.md",
  "config/prompts/tool/send-reaction-gif.md",
  "config/prompts/tool/set-time-zone.md",
  "config/prompts/tool/share-details.md",
  "config/prompts/tool/show-page.md",
  "config/prompts/tool/site-recipe.md",
  "config/prompts/tool/site-recipes-delete.md",
  "config/prompts/tool/site-recipes-list.md",
  "config/prompts/tool/slack-conversations.md",
  "config/prompts/tool/slack-post.md",
  "config/prompts/tool/slack-read.md",
  "config/prompts/tool/slack-search.md",
  "config/prompts/tool/tally.md",
  // The held-out fixes' tools (OWN58, OWN68).
  "config/prompts/tool/work-out.md",
  "config/prompts/tool/onedrive-find.md",
  "config/prompts/tool/onedrive-read.md",
  // A repository's open work (OWN81), and one mail attachment's words (OWN82).
  "config/prompts/tool/github-list.md",
  "config/prompts/tool/mail-attachment-read.md",
  "config/prompts/tool/team-create.md",
  "config/prompts/tool/team-disconnect.md",
  "config/prompts/tool/team-folder.md",
  "config/prompts/tool/team-invite.md",
  "config/prompts/tool/team-join.md",
  "config/prompts/tool/team-kit.md",
  "config/prompts/tool/team-leave.md",
  "config/prompts/tool/team-list.md",
  "config/prompts/tool/teams-conversations.md",
  "config/prompts/tool/teams-post.md",
  "config/prompts/tool/teams-read.md",
  "config/prompts/tool/teams-search.md",
  "config/prompts/tool/time-at.md",
  "config/prompts/tool/transcribe-audio.md",
  "config/prompts/tool/trips-add.md",
  "config/prompts/tool/trips-expenses.md",
  "config/prompts/tool/trips-leave-by.md",
  "config/prompts/tool/trips-list.md",
  "config/prompts/tool/trips-share.md",
  "config/prompts/tool/trips-update.md",
  "config/prompts/tool/trips-watch.md",
  "config/prompts/tool/unlock-file.md",
  "config/prompts/tool/upload-file.md",
  "config/prompts/tool/voice-replies.md",
  "config/prompts/tool/web-search.md",
  "config/prompts/tool/what-did-you-do.md",
  "config/prompts/tool/what-do-you-know.md",
  "config/prompts/tool/workspace-files.md",
  // The weather tool on the coordinator (SXS2-7).
  "config/prompts/tool/weather.md",
  "config/prompts/tool/workstreams.find.md",
  "config/prompts/tool/workstreams.forget.md",
  "config/prompts/tool/workstreams.read.md",
  "config/prompts/tool/workstreams.save.md",
  // Registry batch 4b, part 1 (PRG130 to PRG137): the first third of agent/tools.
  "config/prompts/tool/after-sale-follow.md",
  "config/prompts/tool/after-sale-track.md",
  "config/prompts/tool/after-sale-terms.md",
  "config/prompts/tool/after-sale-cancel.md",
  "config/prompts/tool/after-sale-return.md",
  "config/prompts/tool/after-sale-refund.md",
  "config/prompts/tool/agent-apps.md",
  "config/prompts/tool/agent-app-disconnect.md",
  "config/prompts/tool/agent-email-address.md",
  "config/prompts/tool/agent-email-handle.md",
  "config/prompts/tool/agent-email-allow.md",
  "config/prompts/tool/agent-email-remove.md",
  "config/prompts/tool/filed-list.md",
  "config/prompts/tool/filed-delete.md",
  "config/prompts/tool/agent-email-send.md",
  "config/prompts/tool/agent-handle.md",
  "config/prompts/tool/agent-requests.md",
  "config/prompts/tool/agent-request-answer.md",
  "config/prompts/tool/agent-find.md",
  "config/prompts/tool/agent-ask.md",
  "config/prompts/tool/open-app.md",
  "config/prompts/tool/find-appointments.md",
  "config/prompts/tool/book-appointment.md",
  "config/prompts/tool/change-appointment.md",
  "config/prompts/tool/cancel-appointment.md",
  "config/prompts/tool/list-appointments.md",
  "config/prompts/tool/app-find.md",
  "config/prompts/tool/app-connect.md",
  "config/prompts/tool/app-read.md",
  "config/prompts/tool/app-do.md",
  "config/prompts/tool/ask-location.md",
  "config/prompts/tool/make-sound.md",
  "config/prompts/tool/clean-audio.md",
  "config/prompts/tool/make-audio.md",
  "config/prompts/tool/automations-create.md",
  "config/prompts/tool/automations-list.md",
  "config/prompts/tool/automations-update.md",
  "config/prompts/tool/remind-at-place.md",
  "config/prompts/tool/week-recap.md",
  "config/prompts/tool/find-places.md",
  "config/prompts/tool/find-table.md",
  "config/prompts/tool/search-flights.md",
  "config/prompts/tool/search-stays.md",
  "config/prompts/tool/find-events.md",
  "config/prompts/tool/ride-link.md",
  "config/prompts/tool/book-travel.md",
  "config/prompts/tool/search-flights.in-group.md",
  "config/prompts/tool/calendar-list-events.md",
  "config/prompts/tool/calendar-check-availability.md",
  "config/prompts/tool/calendar-find-times.md",
  "config/prompts/tool/calendar-create-event.md",
  "config/prompts/tool/calendar-update-event.md",
  "config/prompts/tool/calendar-delete-event.md",
  "config/prompts/tool/what-i-can-do.md",
  "config/prompts/tool/show-photo.md",
  "config/prompts/tool/report-options.task.md",
  "config/prompts/tool/check-bill.md",
  "config/prompts/tool/circle-invite.md",
  "config/prompts/tool/circle-list.md",
  "config/prompts/tool/circle-change.md",
  "config/prompts/tool/circle-propose-time.md",
  "config/prompts/tool/eta-send.md",
  "config/prompts/tool/care-reminder-set.md",
  "config/prompts/tool/care-reminders.md",
  "config/prompts/tool/simple-mode.md",
  "config/prompts/tool/scam-check.md",
  "config/prompts/tool/confirm-commitment.md",
  "config/prompts/tool/google-connect.md",
  "config/prompts/tool/google-connect.offering.md",
  "config/prompts/tool/google-connect.not-yet.md",
  "config/prompts/tool/google-disconnect.md",
  "config/prompts/tool/connect-account.no-teams-marketing-salesforce.md",
  "config/prompts/tool/connect-account.no-teams-marketing.md",
  "config/prompts/tool/connect-account.no-teams-salesforce.md",
  "config/prompts/tool/connect-account.no-teams.md",
  "config/prompts/tool/connect-account.no-marketing-salesforce.md",
  "config/prompts/tool/connect-account.no-marketing.md",
  "config/prompts/tool/connect-account.no-salesforce.md",
  "config/prompts/tool/connect-account.md",
  "config/prompts/tool/disconnect-account.md",
  "config/prompts/tool/accounts.md",
  "config/prompts/tool/contacts-search.md",
  "config/prompts/tool/crm-find.md",
  "config/prompts/tool/crm-read.md",
  "config/prompts/tool/crm-quiet-deals.md",
  "config/prompts/tool/crm-update.md",
  "config/prompts/tool/crm-create-contact.md",
  "config/prompts/tool/crm-find.by-name.md",
  "config/prompts/tool/crm-read.by-name.md",
  "config/prompts/tool/crm-quiet-deals.alone.md",
  "config/prompts/tool/make-image.md",
  "config/prompts/tool/edit-document.md",
  "config/prompts/tool/edit-document.plain.md",
  "config/prompts/tool/drive-make.md",
  "config/prompts/tool/drive-find.md",
  "config/prompts/tool/drive-read.md",
  "config/prompts/tool/drive-add-rows.md",
  "config/prompts/tool/drive-add-text.md",
  "config/prompts/tool/drive-export.md",
  "config/prompts/tool/edit-image.md",
  "config/prompts/tool/send-picture.md",
  "config/prompts/tool/errand-control.md",
  "config/prompts/tool/offer-next.md",
  "config/prompts/tool/kept-results.md",
  "config/prompts/tool/plan-errand.md",
  "config/prompts/tool/errand-update.md",
  "config/prompts/tool/forget-login.md",
  "config/prompts/tool/make-audio.no-voices.md",
  // Registry batch 4b, part 2 (PRG170 to PRG179): the middle third of agent/tools.
  "config/prompts/tool/github-inbox.md",
  "config/prompts/tool/github-read.md",
  "config/prompts/tool/github-comment.md",
  "config/prompts/tool/github-create-issue.md",
  "config/prompts/tool/group-poll.md",
  "config/prompts/tool/split-bill.md",
  "config/prompts/tool/remind-group.md",
  "config/prompts/tool/group-cancel.md",
  "config/prompts/tool/ask-group.md",
  "config/prompts/tool/set-pay-details.md",
  "config/prompts/tool/forget-pay-details.md",
  "config/prompts/tool/catch-up-on-group.md",
  "config/prompts/tool/my-groups.md",
  "config/prompts/tool/thesis-set.md",
  "config/prompts/tool/thesis-show.md",
  "config/prompts/tool/thesis-forget.md",
  "config/prompts/tool/deal-flow-triage.md",
  "config/prompts/tool/deal-flow-rerank.md",
  "config/prompts/tool/deal-flow-stop.md",
  "config/prompts/tool/deal-flow-draft.md",
  "config/prompts/tool/portfolio-set.md",
  "config/prompts/tool/portfolio-chase.md",
  "config/prompts/tool/portfolio-nudge.md",
  "config/prompts/tool/portfolio-sheet.md",
  "config/prompts/tool/lp-note-draft.md",
  "config/prompts/tool/intro-find.md",
  "config/prompts/tool/intro-ask.md",
  "config/prompts/tool/intro-make.md",
  "config/prompts/tool/deal-flow-draft.alone.md",
  "config/prompts/tool/portfolio-set.alone.md",
  "config/prompts/tool/linear-search.md",
  "config/prompts/tool/linear-read.md",
  "config/prompts/tool/linear-comment.md",
  "config/prompts/tool/linear-create.md",
  "config/prompts/tool/linear-update.md",
  "config/prompts/tool/share-live-view.md",
  "config/prompts/tool/look-at-video.md",
  "config/prompts/tool/make-video.sound.md",
  "config/prompts/tool/make-video.md",
  "config/prompts/tool/marketing-report.md",
  "config/prompts/tool/marketing-email-draft.md",
  "config/prompts/tool/meeting-notes.md",
  "config/prompts/tool/request-memory-page.md",
  "config/prompts/tool/money-desk.md",
  "config/prompts/tool/money-note.md",
  "config/prompts/tool/money-update.md",
  "config/prompts/tool/invoice-make.md",
  "config/prompts/tool/invoice-update.md",
  "config/prompts/tool/subscription-cancel.md",
  "config/prompts/tool/price-protect.md",
  "config/prompts/tool/monitors-list.md",
  "config/prompts/tool/monitors-update.md",
  "config/prompts/tool/briefs-set.md",
  "config/prompts/tool/prep-brief.md",
  "config/prompts/tool/chasers-find.md",
  "config/prompts/tool/notion-search.md",
  "config/prompts/tool/notion-read-page.md",
  "config/prompts/tool/notion-append.md",
  "config/prompts/tool/notion-database-query.md",
  "config/prompts/tool/notion-add-row.md",
  "config/prompts/tool/outlook-search.md",
  "config/prompts/tool/outlook-read-thread.md",
  "config/prompts/tool/outlook-update.md",
  "config/prompts/tool/outlook-draft.md",
  "config/prompts/tool/outlook-send.md",
  "config/prompts/tool/outlook-calendar-list-events.md",
  "config/prompts/tool/outlook-calendar-check-availability.md",
  "config/prompts/tool/outlook-calendar-find-times.md",
  "config/prompts/tool/outlook-calendar-create-event.md",
  "config/prompts/tool/outlook-calendar-update-event.md",
  "config/prompts/tool/outlook-calendar-delete-event.md",
  "config/prompts/tool/set-payment-mandate.md",
  "config/prompts/tool/confirm-payment-mandate.md",
  "config/prompts/tool/revoke-payment-mandate.md",
  "config/prompts/tool/list-payment-mandates.md",
  "config/prompts/tool/pay-under-mandate.md",
  "config/prompts/tool/refund-payment.md",
  "config/prompts/tool/pay-by-upi.md",
  "config/prompts/tool/bill-pay-buttons.md",
  "config/prompts/tool/fill-pdf-form.md",
  "config/prompts/tool/people-name.md",
  "config/prompts/tool/people-request.md",
  "config/prompts/tool/people-group.md",
  "config/prompts/tool/people-change.md",
  "config/prompts/tool/people-say.md",
  "config/prompts/tool/people-send.md",
  "config/prompts/tool/people-forget.md",
  "config/prompts/tool/buy.md",
  "config/prompts/tool/finish-purchase.md",
  "config/prompts/tool/cancel-purchase.md",
  "config/prompts/tool/return-purchase.md",
  "config/prompts/tool/set-spend-limits.md",
  "config/prompts/tool/what-did-you-buy.md",
  "config/prompts/tool/how-paying-works.md",
  "config/prompts/tool/read-parked.md",
  "config/prompts/tool/recipes-list.md",
  "config/prompts/tool/recipes-save.md",
  "config/prompts/tool/recipes-run.md",
  "config/prompts/tool/recipes-update.md",
  "config/prompts/tool/on-behalf-chats.md",
  "config/prompts/tool/on-behalf-choose.md",
  "config/prompts/tool/on-behalf-reply.md",
  "config/prompts/tool/reply-link.md",
  "config/prompts/tool/report-findings.md",
  "config/prompts/tool/report-outcome.md",
  "config/prompts/tool/make-video.sound-asked.md",
  // Registry batch 5's seeds: every note a turn is told (decision PRG150).
  "config/prompts/note/abilities.can-more.md",
  "config/prompts/note/abilities.can.md",
  "config/prompts/note/abilities.not-here.md",
  "config/prompts/note/abilities.say.md",
  "config/prompts/note/agent-mail.address.md",
  "config/prompts/note/bill.check.md",
  "config/prompts/note/bill.checked.md",
  "config/prompts/note/burst.follow-up-many.md",
  "config/prompts/note/burst.follow-up-one.md",
  "config/prompts/note/burst.marks.md",
  "config/prompts/note/burst.messages.md",
  // The guide's three things to try, moved after batch 5's second cold check (decision PRG163).
  "config/prompts/note/demo.document.md",
  "config/prompts/note/demo.eat.md",
  "config/prompts/note/demo.flight.md",
  "config/prompts/note/demo.head.md",
  "config/prompts/note/demo.picture.md",
  "config/prompts/note/demo.tail.md",
  "config/prompts/note/demo.weather.md",
  "config/prompts/note/eq.about-us.md",
  "config/prompts/note/eq.care.md",
  "config/prompts/note/eq.celebrate-quietly.md",
  "config/prompts/note/eq.celebrate.md",
  "config/prompts/note/eq.farewell.md",
  "config/prompts/note/eq.heard-weighed.md",
  "config/prompts/note/eq.heard.md",
  "config/prompts/note/eq.laughing.md",
  "config/prompts/note/eq.marker.md",
  "config/prompts/note/eq.play.md",
  "config/prompts/note/eq.repair.md",
  "config/prompts/note/eq.risky.md",
  "config/prompts/note/eq.steady-weighed.md",
  "config/prompts/note/eq.steady.md",
  "config/prompts/note/eq.ties.md",
  "config/prompts/note/errands.about.md",
  "config/prompts/note/errands.closing.md",
  "config/prompts/note/errands.finished-head.md",
  "config/prompts/note/errands.finished.md",
  "config/prompts/note/errands.head.md",
  "config/prompts/note/errands.more.md",
  "config/prompts/note/errands.offer.md",
  "config/prompts/note/errands.open.md",
  "config/prompts/note/errands.status-cut.md",
  "config/prompts/note/errands.status.md",
  "config/prompts/note/language.english.md",
  "config/prompts/note/language.hinglish.md",
  "config/prompts/note/language.script.md",
  "config/prompts/note/lookup.results.md",
  "config/prompts/note/lookup.weather-source.md",
  "config/prompts/note/lookup.weather.md",
  // The workspace's not-kept line (PRG163).
  "config/prompts/note/media.not-kept-full.md",
  "config/prompts/note/media.not-kept.md",
  "config/prompts/note/offer.card.checkout-taken.md",
  "config/prompts/note/offer.card.checkout.md",
  "config/prompts/note/offer.card.flight-taken.md",
  "config/prompts/note/offer.card.flight.md",
  "config/prompts/note/offer.draft-change.md",
  "config/prompts/note/offer.draft-run.md",
  "config/prompts/note/offer.draft.md",
  "config/prompts/note/offer.pick-up-taken.md",
  "config/prompts/note/offer.pick-up.md",
  "config/prompts/note/offer.tool-change-unnamed.md",
  "config/prompts/note/offer.tool-change.md",
  "config/prompts/note/offer.tool-run-unnamed.md",
  "config/prompts/note/offer.tool-run.md",
  "config/prompts/note/offer.tool-unnamed.md",
  "config/prompts/note/offer.tool.md",
  // The note an account that came in by a code resumes on (PRG163).
  "config/prompts/note/resume.app-go-back.md",
  "config/prompts/note/resume.app.md",
  "config/prompts/note/resume.connected-named.md",
  "config/prompts/note/resume.connected.md",
  "config/prompts/note/resume.go-back.md",
  "config/prompts/note/turn.answered-without.md",
  "config/prompts/note/turn.answers-question.md",
  "config/prompts/note/turn.answers-us.md",
  "config/prompts/note/turn.call-name.md",
  "config/prompts/note/turn.clock.ask-once.md",
  "config/prompts/note/turn.clock.asked-before.md",
  "config/prompts/note/turn.clock.assumed.md",
  "config/prompts/note/turn.clock.minutes-chat.md",
  "config/prompts/note/turn.clock.minutes-tools.md",
  "config/prompts/note/turn.clock.other-chat.md",
  "config/prompts/note/turn.clock.other-tools.md",
  "config/prompts/note/turn.clock.stated.md",
  "config/prompts/note/turn.clock.unknown.md",
  "config/prompts/note/turn.clock.zone-said-chat.md",
  "config/prompts/note/turn.clock.zone-said-tools.md",
  "config/prompts/note/turn.clock.zone.md",
  "config/prompts/note/turn.crisis.answer.md",
  "config/prompts/note/turn.crisis.paused.md",
  "config/prompts/note/turn.crisis.referred-earlier-resource.md",
  "config/prompts/note/turn.crisis.referred-earlier.md",
  "config/prompts/note/turn.crisis.referred-now.md",
  "config/prompts/note/turn.disclosed.md",
  "config/prompts/note/turn.earlier.md",
  "config/prompts/note/turn.forwarded.md",
  "config/prompts/note/turn.hello.md",
  "config/prompts/note/turn.intro-asked-chat.md",
  "config/prompts/note/turn.intro-asked-tools.md",
  "config/prompts/note/turn.intro.md",
  "config/prompts/note/turn.keep.md",
  "config/prompts/note/turn.last-file.named.md",
  "config/prompts/note/turn.last-file.unnamed.md",
  "config/prompts/note/turn.objection.md",
  "config/prompts/note/turn.points-at-nothing.md",
  "config/prompts/note/turn.question-taken-chat.md",
  "config/prompts/note/turn.question-taken-tools.md",
  "config/prompts/note/turn.ranked.md",
  "config/prompts/note/turn.reacted.adds.md",
  "config/prompts/note/turn.reacted.md",
  "config/prompts/note/turn.reacted.not-again.md",
  "config/prompts/note/turn.referred.md",
  "config/prompts/note/turn.reply-cut.md",
  "config/prompts/note/turn.retry-asked.md",
  "config/prompts/note/turn.route.chat.md",
  "config/prompts/note/turn.route.tools.md",
  "config/prompts/note/turn.route.work.md",
  "config/prompts/note/turn.routines.line.md",
  "config/prompts/note/turn.routines.md",
  "config/prompts/note/turn.routines.stop.md",
  "config/prompts/note/turn.said-quietly.md",
  "config/prompts/note/turn.sent-at.offline.md",
  "config/prompts/note/turn.sent-at.unzoned.md",
  "config/prompts/note/turn.sent-at.zoned-offline.md",
  "config/prompts/note/turn.sent-at.zoned.md",
  "config/prompts/note/turn.sent-first.mixed.md",
  "config/prompts/note/turn.sent-first.moment-tail.md",
  "config/prompts/note/turn.sent-first.ours-asked.md",
  "config/prompts/note/turn.sent-first.ours-help.md",
  "config/prompts/note/turn.sent-first.ours-moment.md",
  "config/prompts/note/turn.sent-first.ours-nudge.md",
  "config/prompts/note/turn.sent-first.ours.md",
  "config/prompts/note/turn.sent-first.people.md",
  "config/prompts/note/turn.sent-first.why.asked.md",
  "config/prompts/note/turn.sent-first.why.help.md",
  "config/prompts/note/turn.sent-first.why.moment.md",
  "config/prompts/note/turn.sent-first.why.nudge.md",
  "config/prompts/note/turn.shopping.md",
  "config/prompts/note/turn.sincere.md",
  "config/prompts/note/turn.their-reaction.md",
  "config/prompts/note/turn.too-much.md",
  "config/prompts/note/turn.training.audio.md",
  "config/prompts/note/turn.training.md",
  "config/prompts/note/turn.unanswered.md",
  "config/prompts/note/turn.waiting-run.md",
  "config/prompts/note/turn.without-persona.md",
  "config/prompts/note/voice.reply.md",
  "config/prompts/note/voice.unavailable.md",
  // Registry batch 6's seeds (decision PRG190): the adapters' and the route model's own words,
  // the guard's policy and the Jev screen's question, the call agent's brief.
  "config/prompts/guard/screen-policy-v1.md",
  "config/prompts/guard/screen-policy.md",
  "config/prompts/question/screen.steers-assistant-v1.md",
  "config/prompts/question/screen.steers-assistant.md",
  "config/prompts/system/call.brief-close.md",
  "config/prompts/system/call.brief-intro.md",
  "config/prompts/system/call.brief-rules.md",
  "config/prompts/system/call.limit-ask-first.md",
  "config/prompts/system/call.limit-deposit.md",
  "config/prompts/system/call.limit-no-deposit.md",
  "config/prompts/system/call.limit-no-payment.md",
  "config/prompts/system/call.limit-share.md",
  "config/prompts/system/call.note-consent.md",
  "config/prompts/system/call.opening.md",
  "config/prompts/system/call.purpose-book.md",
  "config/prompts/system/call.purpose-cancel.md",
  "config/prompts/system/call.purpose-change.md",
  "config/prompts/system/call.purpose-refund.md",
  "config/prompts/system/memory-search.query-task.md",
  "config/prompts/system/ocr.ask-table.md",
  "config/prompts/system/ocr.ask-text.md",
  "config/prompts/system/ocr.reader.md",
  "config/prompts/system/speech.hinglish.md",
  "config/prompts/system/speech.language-mixed.md",
  "config/prompts/system/speech.language.md",
  "config/prompts/system/speech.reading.md",
  "config/prompts/system/speech.tone-bright.md",
  "config/prompts/system/speech.tone-soft.md",
  "config/prompts/system/speech.tone-warm.md",
  "config/prompts/system/web-search.md",
  "config/prompts/wire-note/already-said.md",
  "config/prompts/wire-note/chat-style.md",
  "config/prompts/wire-note/decision-frame.md",
  "config/prompts/wire-note/dropped-file.md",
  "config/prompts/wire-note/file-attached.md",
  "config/prompts/wire-note/older-look.md",
  "config/prompts/wire-note/omitted-file.md",
  "config/prompts/wire-note/tool-picture.at.md",
  "config/prompts/wire-note/tool-picture.md",
  "config/prompts/wire-note/tools-on.md",
  "config/prompts/wire-note/what-went.md",
  // The acceptance run's one-step connect (decision SXSY4-1): what the turn that runs on an account
  // that just came in is told where no second link goes.
  "config/prompts/note/connect.resumed.md",
  // Round 2's step P2 (decisions SXS2-P2-8, SXS2-P2-13): why `check_results` says a figure backs
  // no claim.
  "config/prompts/note/figure.no-currency.md",
  "config/prompts/note/figure.typed-table.md",
  "config/prompts/note/figure.unit-written.md",
  // The acceptance run's research step (decisions SXSY2-1 to SXSY2-11): a comparison's plan, an
  // option's brief and its coverage, the pick across options, the scoping questions, and
  // `finish_task`'s words.
  // Round 2's step P3 (decision SXS2-P3-2): what make_page says once its card said the page's
  // answer.
  "config/prompts/note/page.card-answered.md",
  // Its cold check (decision SXS2-P3-8): what make_page says where the card left a figure unsaid.
  "config/prompts/note/page.card-left.md",
  "config/prompts/note/people.said.md",
  // A job's count of their own records: what its rows are, and where nothing holds them (OWN2).
  "config/prompts/note/records.read.md",
  "config/prompts/note/records.unheld.md",
  // A count with no day of its window up to today, and one that died in its job (RLY20, RLY24).
  "config/prompts/note/records.no-window.md",
  "config/prompts/note/records.quiet-asked.md",
  // The question of whom to count answered a second time, and asked where no mail is connected
  // (QCN58, QCN60).
  "config/prompts/note/records.quiet-again.md",
  "config/prompts/note/records.quiet-no-mail.md",
  "config/prompts/note/records.rerun.md",
  // An app's or a held Outlook's answer past the read cap, for a read and for a change (RLY51).
  "config/prompts/note/apps.too-large.md",
  "config/prompts/note/apps.too-large-change.md",
  // Its cold check's fixes (SXSY2-12 to SXSY2-16): the rows an option's worker owes, and the
  // decision layer's reading of whether a settled plan leaves out what they asked.
  "config/prompts/note/research.row-owed.md",
  "config/prompts/note/research.rows-owed.md",
  "config/prompts/note/research.scoped.md",
  // The acceptance run's shops step (decisions SXSY3-1 to SXSY3-5): what a worker is told of a
  // store that would not be read, by why, and beside a page of a store they named.
  "config/prompts/note/store.check.md",
  "config/prompts/note/store.named.md",
  "config/prompts/note/store.slowed.md",
  "config/prompts/note/research.read-elsewhere.md",
  // STY24: a worker that named no pick they asked for, with the options read, is sent back once.
  "config/prompts/note/hand-back.pick-owed.md",
  "config/prompts/note/research.turned-away.md",
  "config/prompts/note/store.turned-away.md",
  // Round 2's step P3 (decision SXS2-P3-1): what make_document says once a statement's answer went
  // as its file's caption, whole or with what it left named.
  "config/prompts/note/statement.caption-left.md",
  "config/prompts/note/statement.caption-whole.md",
  // Its cold check (decision SXS2-P3-6): what make_document says where an export too long for one
  // sheet made no file and its answer went alone.
  "config/prompts/note/statement.no-file.md",
  // A made file is never held for a figure (decision MFF13): what make_document says of a figure
  // nothing states, in a round of figures alone, and once a file went with the marker.
  "config/prompts/note/made-file.figures-told.md",
  "config/prompts/note/made-file.figures-keep.md",
  "config/prompts/note/made-file.marked.md",
  // Round 2's step P3 (decision SXS2-P3-5): how a turn that carries their document lays out its answer.
  "config/prompts/note/turn.document-reply.md",
  // Acceptance round 2, step C2 (decisions SXS2-C2-12 to SXS2-C2-14): the answer to
  // "which AI model are you?", their own AI apps' errands, and a scan's misread figure.
  "config/prompts/note/abilities.agent-apps.md",
  "config/prompts/note/identity.model.md",
  "config/prompts/note/media.scan-misread.md",
  // Its cold check (SXS2-C2-10): whether a routine's steps only look, and a routine that runs with
  // reads alone said back as one.
  "config/prompts/note/schedules.reads-only.md",
  "config/prompts/question/taint.only-looks.md",
  "config/prompts/question/judge.covers-item.md",
  // Whether the request asks for an errand, before RSA6 frees a claim of done (RSA73).
  "config/prompts/question/judge.asks-errand.md",
  // Round 2's step P2, its cold check (decisions SXS2-P2-12, SXS2-P2-14): whether they asked for one
  // option, and whether a part marked as advice asks what to do.
  "config/prompts/question/lead.asks-one-option.md",
  "config/prompts/question/lead.asks-what-to-do.md",
  "config/prompts/question/research.pick-item.md",
  "config/prompts/question/research.pick.md",
  "config/prompts/question/research.plan-item.md",
  // Whether a comparison's ask names nothing to compare on, before the planner's suggestions stand
  // in for its items in the plan check (PBU3).
  "config/prompts/question/research.plan-names-nothing.md",
  "config/prompts/question/finish.claim-label.md",
  // A tag a worker put on its own claim that says it is its own judgement is said as ours (DDD10).
  "config/prompts/question/finish.claim-own-read.md",
  "config/prompts/question/research.pick-condition.md",
  "config/prompts/question/research.plan-dimension.md",
  "config/prompts/question/research.plan-option.md",
  "config/prompts/question/research.plan-pictured.md",
  "config/prompts/question/result.file-form.md",
  "config/prompts/question/scope.priority.md",
  "config/prompts/question/scope.team-size.md",
  "config/prompts/question/scope.tools.md",
  "config/prompts/system/judge-asks-errand.md",
  "config/prompts/system/judge-covers-item.md",
  "config/prompts/system/research-pick.md",
  "config/prompts/system/research-plan.md",
  "config/prompts/system/research-plan.tool.md",
  "config/prompts/tool/finish-task.md",
  // Acceptance round 2, step C3 (decisions SXS2-C3-4, SXS2-C3-8 and SXS2-C3-10): a held
  // part's second read, a table search's sites, and a question with its own recommended choice.
  "config/prompts/note/ask.went-ahead.md",
  "config/prompts/question/ask.their-say.md",
  "config/prompts/question/screen.acts-on-reader.md",
  "config/prompts/system/screen-acts-on-reader.md",
  // A hold the guard cannot place, read on the decision layer (decisions SRH15 and SRH16).
  "config/prompts/question/screen.instructs-reader.md",
  "config/prompts/system/screen-instructs-reader.md",
  // Acceptance round 2, lane P's step P3b (decisions SXS2-P3b-1, SXS2-P3b-3, SXS2-P3b-6 and
  // SXS2-P3b-7): `start_task`'s three forms, a plan whose parts do not all open with their kind, a
  // plan's part told of the others, a plan's part on "keep going", and a refusal picture kept for
  // the result.
  "config/prompts/tool/start-task.md",
  "config/prompts/tool/start-task.held.md",
  "config/prompts/tool/start-task.with-code.md",
  "config/prompts/note/task.plan-alone.md",
  "config/prompts/note/browser.picture-held.md",
  "config/prompts/note/browser.reading-released.md",
  "config/prompts/note/browser.refusal-kept.md",
  // The browser's fields, suggestions and next site (decisions BW27, BW28 and BW30): why a field
  // took nothing and what to try next, a page's timeout, the suggestions a field drew, and where a
  // job may go on from its site.
  "config/prompts/note/browser.field.covered.md",
  "config/prompts/note/browser.field.detached.md",
  "config/prompts/note/browser.field.disabled.md",
  "config/prompts/note/browser.field.hidden.md",
  "config/prompts/note/browser.field.not-a-field.md",
  "config/prompts/note/browser.field.not-set.md",
  "config/prompts/note/browser.field.read-only.md",
  "config/prompts/note/browser.field.unstable.md",
  "config/prompts/note/browser.one-site.followed.md",
  "config/prompts/note/browser.one-site.held-link.md",
  "config/prompts/note/browser.one-site.link.md",
  "config/prompts/note/browser.one-site.none.md",
  "config/prompts/note/browser.one-site.off-site.md",
  "config/prompts/note/browser.one-site.released-link.md",
  // An address typed on the job's own site whose own redirects end on another (BW46).
  "config/prompts/note/browser.one-site.address-left.md",
  "config/prompts/note/browser.one-site.detail-kept.md",
  // A yes binds more, and a queue's way on (BW54, BW57): what changed since their yes, and the
  // standing check's words where going back would only start the same move over.
  "config/prompts/note/browser.yes.order-changed.md",
  "config/prompts/note/browser.yes.press-stopped.md",
  "config/prompts/note/browser.yes.sends-elsewhere.md",
  "config/prompts/note/browser.one-site.sent-on.md",
  "config/prompts/note/browser.page-timeout.md",
  "config/prompts/note/browser.suggestion-chosen.md",
  "config/prompts/note/browser.suggestions.md",
  // The cold check's fixes (decisions BW33, BW34, BW36, BW38): a link off the site no read
  // vouches for, a fill that left the site, and a missing option, a moved focus and a failed step
  // in the registry's words, never the page's.
  "config/prompts/note/browser.one-site.unread-link.md",
  "config/prompts/note/browser.one-site.fill-left.md",
  "config/prompts/note/browser.option-missing.md",
  "config/prompts/note/browser.option-missing.rows.md",
  "config/prompts/note/browser.focus-moved.md",
  // A key a press sends, refused because focus was elsewhere: worded as that key (BW70).
  "config/prompts/note/browser.focus-moved.key.md",
  "config/prompts/note/browser.step-failed.md",
  // Acceptance round 2, step S2 (decisions SXS2-S2-1 to SXS2-S2-8): the read a message needs
  // first and its note's frame, an ask to be shown in any wording, the demo's words and the
  // `what_i_can_do` tool's, and the line on which units a weather answer is in.
  "config/prompts/question/triage.first-read.md",
  "config/prompts/question/quick.first-read.weather.md",
  "config/prompts/question/quick.first-read.public-lookup.md",
  "config/prompts/question/quick.first-read.calendar-day.md",
  "config/prompts/question/quick.first-read.calendar-free.md",
  "config/prompts/question/triage.asks-for-demo.md",
  "config/prompts/question/quick.asks-for-demo.md",
  "config/prompts/note/weather.units.md",
  // v0.33.20's allergy fix (decision SXR3I-93): which lines of a hand-back tell them of a health
  // need they let us keep, and which needs bear on what they asked.
  "config/prompts/question/need.line-tells.md",
  "config/prompts/question/need.bears.md",
  "config/public-pages.ts",
  "config/regimes/controls.ts",
  "config/regimes/index.ts",
  "config/route-evals.ts",
  "config/settings.ts",
  "config/stacks.ts",
  "config/tools.ts",
  "config/trips.ts",
  "config/usage.ts",
  "config/watch-packs.ts",
  "config/work-apps.ts",
  // The registry release (decision PRG210): the seeds that hold words a trusted slot once took.
  "config/prompts/note/abilities.off.apps.md",
  "config/prompts/note/abilities.off.browser.md",
  "config/prompts/note/abilities.off.calendar.md",
  "config/prompts/note/abilities.off.code-host.md",
  "config/prompts/note/abilities.off.contacts.md",
  "config/prompts/note/abilities.off.crm.md",
  "config/prompts/note/abilities.off.documents.md",
  "config/prompts/note/abilities.off.issues.md",
  "config/prompts/note/abilities.off.made-audio.md",
  "config/prompts/note/abilities.off.made-video.md",
  "config/prompts/note/abilities.off.mail.md",
  "config/prompts/note/abilities.off.make-files.md",
  "config/prompts/note/abilities.off.meeting-notes.md",
  "config/prompts/note/abilities.off.memory.md",
  "config/prompts/note/abilities.off.notes.md",
  "config/prompts/note/abilities.off.payments.md",
  "config/prompts/note/abilities.off.photo-edits.md",
  "config/prompts/note/abilities.off.photos.md",
  "config/prompts/note/abilities.off.pictures.md",
  "config/prompts/note/abilities.off.read-links.md",
  "config/prompts/note/abilities.off.recordings.md",
  "config/prompts/note/abilities.off.reminders.md",
  "config/prompts/note/abilities.off.search.md",
  "config/prompts/note/abilities.off.team-chat.md",
  "config/prompts/note/abilities.off.video-moments.md",
  "config/prompts/note/abilities.off.voice-notes.md",
  "config/prompts/note/abilities.off.voice-replies.md",
  "config/prompts/note/abilities.on.apps.md",
  "config/prompts/note/abilities.on.browser.md",
  "config/prompts/note/abilities.on.calendar.md",
  "config/prompts/note/abilities.on.code-host.md",
  "config/prompts/note/abilities.on.contacts.md",
  "config/prompts/note/abilities.on.crm.md",
  "config/prompts/note/abilities.on.documents.md",
  "config/prompts/note/abilities.on.issues.md",
  "config/prompts/note/abilities.on.made-audio.md",
  "config/prompts/note/abilities.on.made-video.md",
  "config/prompts/note/abilities.on.mail.md",
  "config/prompts/note/abilities.on.make-files.md",
  "config/prompts/note/abilities.on.meeting-notes.md",
  "config/prompts/note/abilities.on.memory.md",
  "config/prompts/note/abilities.on.notes.md",
  "config/prompts/note/abilities.on.payments.md",
  "config/prompts/note/abilities.on.photo-edits.md",
  "config/prompts/note/abilities.on.photos.md",
  "config/prompts/note/abilities.on.pictures.md",
  "config/prompts/note/abilities.on.read-links.md",
  "config/prompts/note/abilities.on.recordings.md",
  "config/prompts/note/abilities.on.reminders.md",
  "config/prompts/note/abilities.on.search.md",
  "config/prompts/note/abilities.on.team-chat.md",
  "config/prompts/note/abilities.on.video-moments.md",
  "config/prompts/note/abilities.on.voice-notes.md",
  "config/prompts/note/abilities.on.voice-replies.md",
  "config/prompts/note/demo.document-somewhere.md",
  "config/prompts/note/demo.eat-somewhere.md",
  "config/prompts/note/demo.flight-somewhere.md",
  "config/prompts/note/demo.picture-somewhere.md",
  "config/prompts/note/demo.weather-somewhere.md",
  "config/prompts/note/list.and.md",
  "config/prompts/note/list.comma.md",
  "config/prompts/note/list.end.md",
  "config/prompts/note/list.paren-close.md",
  "config/prompts/note/list.paren-open.md",
  "config/prompts/note/media.not-kept.bytes.md",
  "config/prompts/note/media.not-kept.files.md",
  "config/prompts/note/media.not-kept.jobs.md",
  "config/prompts/note/media.not-kept.no-workspace.md",
  "config/prompts/note/turn.sent-first.line.md",
  "config/prompts/system/list.comma.md",
  "config/prompts/system/list.end.md",
  "config/prompts/system/work-draft.avoid-stock.md",
  "config/prompts/system/work-draft.stock.1.md",
  "config/prompts/system/work-draft.stock.10.md",
  "config/prompts/system/work-draft.stock.11.md",
  "config/prompts/system/work-draft.stock.2.md",
  "config/prompts/system/work-draft.stock.3.md",
  "config/prompts/system/work-draft.stock.4.md",
  "config/prompts/system/work-draft.stock.5.md",
  "config/prompts/system/work-draft.stock.6.md",
  "config/prompts/system/work-draft.stock.7.md",
  "config/prompts/system/work-draft.stock.8.md",
  "config/prompts/system/work-draft.stock.9.md",
  // The registry release's fix (PRG215, PRG219): the hand-back tool's words, and the two
  // sentences of our own a user part held, each moved byte for byte.
  "config/prompts/tool/finish-task.hand-back.md",
  "config/prompts/note/look.drawn.md",
  "config/prompts/note/picture.wanted.md",
  "config/prompts/note/circles.reply-as-data.md",
  // Registry batch 7 (PRG221): every message our code sends a running session, moved byte for
  // byte (a worker's first message and what it is told while it works, a reply's rerun, a
  // scheduled run's task and report, an errand restart's note).
  "config/prompts/message/answer.choice.saved.md",
  "config/prompts/message/answer.choice.site.md",
  "config/prompts/message/answer.choice.skip.md",
  "config/prompts/message/answer.type-themselves.md",
  "config/prompts/message/app-errand.opening.md",
  "config/prompts/message/app-errand.report.md",
  "config/prompts/message/app-errand.task.md",
  "config/prompts/message/app-errand.unnamed-task.md",
  "config/prompts/message/cancel.asked.md",
  "config/prompts/message/cancel.told.md",
  "config/prompts/message/chain-leg.found.md",
  "config/prompts/message/chain-leg.hand-back-findings.md",
  "config/prompts/message/chain-leg.hand-back-options.md",
  "config/prompts/message/chain-leg.make.md",
  "config/prompts/message/chain-leg.step.md",
  "config/prompts/message/chain-leg.stretch.md",
  "config/prompts/message/chat-check.rerun.claims-undone.md",
  "config/prompts/message/chat-check.rerun.contradicts.md",
  "config/prompts/message/chat-check.rerun.does-not-answer.md",
  "config/prompts/message/chat-check.rerun.names-unsaid.md",
  "config/prompts/message/errand.restart.carry-on.md",
  "config/prompts/message/errand.restart.told.md",
  // The investor desk's plans built in code, worded by these seeds (the convergence cold check on
  // registry batch 7b).
  "config/prompts/message/intro.ask-first.md",
  "config/prompts/message/intro.ask-for.md",
  "config/prompts/message/intro.ask-plan.md",
  "config/prompts/message/intro.make-brief.md",
  "config/prompts/message/intro.make.md",
  "config/prompts/message/intro.plan.md",
  "config/prompts/message/intro.thanks-brief.md",
  "config/prompts/message/intro.thanks.md",
  "config/prompts/message/intro.their-reply.md",
  "config/prompts/message/intro.their-yes.md",
  "config/prompts/message/job.asked.lead.md",
  "config/prompts/message/job.asked.legacy.md",
  "config/prompts/message/job.asked.md",
  "config/prompts/message/job.asked.more.md",
  "config/prompts/message/job.assignment.lead.md",
  "config/prompts/message/job.assignment.legacy.md",
  "config/prompts/message/job.assignment.md",
  "config/prompts/message/job.assignment.more.md",
  "config/prompts/message/job.changed.md",
  "config/prompts/message/job.flight.closest.md",
  "config/prompts/message/job.flight.how.md",
  "config/prompts/message/job.flight.listed.md",
  "config/prompts/message/job.flight.open-any.md",
  "config/prompts/message/job.flight.open.md",
  "config/prompts/message/job.flight.otherwise-head.md",
  "config/prompts/message/job.flight.otherwise-site.md",
  "config/prompts/message/job.flight.otherwise-tail.md",
  "config/prompts/message/job.flight.otherwise-then.md",
  "config/prompts/message/job.flight.step-three.md",
  "config/prompts/message/job.flight.step-two.md",
  "config/prompts/message/job.follow-up.md",
  "config/prompts/message/job.held.host.md",
  "config/prompts/message/job.held.made.md",
  "config/prompts/message/job.held.md",
  "config/prompts/message/job.held.more.md",
  "config/prompts/message/job.held.page.md",
  "config/prompts/message/job.held.search.md",
  "config/prompts/message/job.money-desk.md",
  "config/prompts/message/job.plan.card.md",
  "config/prompts/message/job.plan.md",
  "config/prompts/message/job.resume.browser.md",
  "config/prompts/message/job.resume.last-page.md",
  "config/prompts/message/job.resume.options.md",
  "config/prompts/message/job.resume.pick-up.md",
  "config/prompts/message/job.resume.pressed-at.md",
  "config/prompts/message/job.resume.pressed.md",
  "config/prompts/message/job.resume.session-page.md",
  "config/prompts/message/job.resume.stage-evidence.md",
  "config/prompts/message/job.resume.stage-left.legacy.md",
  "config/prompts/message/job.resume.stage-left.md",
  "config/prompts/message/job.resume.stage-total.md",
  "config/prompts/message/job.resume.stage-unscreened.md",
  "config/prompts/message/job.resume.stage.md",
  "config/prompts/message/job.shopping.cover.md",
  "config/prompts/message/job.shopping.part.md",
  "config/prompts/message/job.sibling-began.md",
  "config/prompts/message/job.siblings.md",
  "config/prompts/message/job.since.legacy.md",
  "config/prompts/message/job.since.md",
  "config/prompts/message/judge.retry.contradicted.md",
  "config/prompts/message/judge.retry.invented-evidence.md",
  "config/prompts/message/judge.retry.misattributed.md",
  "config/prompts/message/judge.retry.missing.md",
  "config/prompts/message/judge.retry.not-ready.md",
  "config/prompts/message/judge.retry.settle.md",
  "config/prompts/message/judge.retry.steered.md",
  "config/prompts/message/judge.retry.stood.md",
  "config/prompts/message/judge.retry.unbacked.md",
  "config/prompts/message/judge.retry.unproven.md",
  "config/prompts/message/judge.retry.unread-quote.md",
  "config/prompts/message/judge.retry.unseen-address.md",
  "config/prompts/message/offer-yes.asked.md",
  "config/prompts/message/offer-yes.checkout.open-unshown.md",
  "config/prompts/message/offer-yes.checkout.open.md",
  "config/prompts/message/offer-yes.checkout.rest.md",
  "config/prompts/message/offer-yes.flight.open-unshown.md",
  "config/prompts/message/offer-yes.flight.open.md",
  "config/prompts/message/offer-yes.flight.rest.md",
  "config/prompts/message/own-records.calendar-hinglish.md",
  "config/prompts/message/own-records.calendar-none-hinglish.md",
  "config/prompts/message/own-records.calendar-none.md",
  "config/prompts/message/own-records.calendar.md",
  "config/prompts/message/own-records.free-hinglish.md",
  "config/prompts/message/own-records.free-none-hinglish.md",
  "config/prompts/message/own-records.free-none.md",
  "config/prompts/message/own-records.free.md",
  "config/prompts/message/own-records.mail-hinglish.md",
  "config/prompts/message/own-records.mail-none-hinglish.md",
  "config/prompts/message/own-records.mail-none.md",
  "config/prompts/message/own-records.mail.md",
  "config/prompts/message/own-records.more-hinglish.md",
  "config/prompts/message/own-records.more.md",
  "config/prompts/message/routine-words.booking-reminder.md",
  "config/prompts/message/routine-words.due.md",
  "config/prompts/message/routine-words.order-track.md",
  "config/prompts/message/routine-words.reaction-reminder-unnamed.md",
  "config/prompts/message/routine-words.reaction-reminder.md",
  "config/prompts/message/routine-words.reminder.md",
  "config/prompts/message/routine-words.reply-reminder.md",
  "config/prompts/message/routine.compare.md",
  "config/prompts/message/routine.first-run.md",
  "config/prompts/message/routine.kept.md",
  "config/prompts/message/routine.opening.md",
  "config/prompts/message/routine.task.lead.md",
  "config/prompts/message/routine.task.legacy.md",
  "config/prompts/message/routine.task.md",
  "config/prompts/message/schedule.at.md",
  "config/prompts/message/schedule.report.answer-first.md",
  "config/prompts/message/schedule.report.done.md",
  "config/prompts/message/schedule.report.outcome.md",
  "config/prompts/message/schedule.report.pending.md",
  "config/prompts/message/schedule.report.run-id.md",
  "config/prompts/message/schedule.report.task-lead.md",
  "config/prompts/message/schedule.report.task.legacy.md",
  "config/prompts/message/schedule.report.task.md",
  "config/prompts/message/schedule.report.waiting.md",
  "config/prompts/message/second-look.told.md",
  "config/prompts/message/stage.left.cart.md",
  "config/prompts/message/stage.left.confirmed.md",
  "config/prompts/message/stage.left.details.md",
  "config/prompts/message/stage.left.review-button.md",
  "config/prompts/message/stage.left.review.md",
  "config/prompts/message/stage.left.search.md",
  "config/prompts/message/stage.left.unconfirmed.md",
  "config/prompts/message/task.no-report.md",
  "config/prompts/message/trip-workbook.asked.md",
  "config/prompts/message/trip-workbook.check.md",
  "config/prompts/message/trip-workbook.no-gst.md",
  "config/prompts/message/trip-workbook.open.md",
  "config/prompts/message/trip-workbook.picture.md",
  "config/prompts/message/trip-workbook.script-head.md",
  "config/prompts/message/trip-workbook.script.md",
  // What a turn's memory recalls, every piece of it a seed since batch 7b's cold check (PRG256).
  "config/prompts/note/memory.keep-out.always.md",
  "config/prompts/note/memory.keep-out.day.md",
  "config/prompts/note/memory.keep-out.days.md",
  "config/prompts/note/memory.keep-out.lead.md",
  "config/prompts/note/memory.keep-out.more.always.md",
  "config/prompts/note/memory.keep-out.more.day.md",
  "config/prompts/note/memory.keep-out.more.days.md",
  "config/prompts/note/memory.keep-out.tail.md",
  "config/prompts/note/memory.personal-info.profile.md",
  "config/prompts/note/memory.recall.check-in.ahead.md",
  "config/prompts/note/memory.recall.check-in.md",
  "config/prompts/note/memory.recall.check-in.wish.md",
  "config/prompts/note/memory.recall.close.md",
  "config/prompts/note/memory.recall.coming-up.md",
  "config/prompts/note/memory.recall.empty.md",
  "config/prompts/note/memory.recall.heading.md",
  "config/prompts/note/memory.recall.health.md",
  "config/prompts/note/memory.recall.inferred.md",
  "config/prompts/note/memory.recall.just-happened-wish.md",
  "config/prompts/note/memory.recall.just-happened.md",
  "config/prompts/note/memory.recall.line.before.md",
  "config/prompts/note/memory.recall.line.leans-on.md",
  "config/prompts/note/memory.recall.line.md",
  "config/prompts/note/memory.recall.line.until.md",
  "config/prompts/note/memory.recall.moment.asked.md",
  "config/prompts/note/memory.recall.moment.md",
  "config/prompts/note/memory.recall.more.before.md",
  "config/prompts/note/memory.recall.more.leans-on.md",
  "config/prompts/note/memory.recall.rules.md",
  "config/prompts/note/memory.recall.said.md",
  "config/prompts/note/memory.workstreams.md",
  // The registry release's merge with v0.33.20 (PRG297 onward): the rounds' new words where they
  // meet the registry's code, each a seed of the kind that code reads (a worker's, a job's or a
  // routine's message, a turn's note, a tool's words).
  "config/prompts/message/errand.restart.part-carry-on.md",
  "config/prompts/message/job.plan-part.md",
  "config/prompts/message/job.table-listings.md",
  "config/prompts/message/judge.retry.cover-missing.md",
  "config/prompts/message/judge.retry.rows-again.md",
  "config/prompts/message/research.part-brief.end.md",
  "config/prompts/message/research.part-brief.md",
  "config/prompts/message/routine-words.check-many-reminder.md",
  "config/prompts/message/routine-words.check-reminder.md",
  "config/prompts/message/worker.clock-unknown.md",
  "config/prompts/message/worker.clock.md",
  "config/prompts/message/worker.needs.md",
  "config/prompts/note/demo.forecast-somewhere.md",
  "config/prompts/note/demo.forecast.md",
  "config/prompts/note/eq.care-kept-told.md",
  "config/prompts/note/eq.care-kept-weighed.md",
  "config/prompts/note/lookup.frame.md",
  "config/prompts/note/resume.app-not-yet.md",
  "config/prompts/note/resume.outlook.md",
  "config/prompts/tool/send-feedback.md",
  "config/prompts/note/monitors.relay-not-faster.md",
  // The registry release's fix round (PRG303): a code job's own lines after what the model wrote,
  // each a seed's piece, where they were joined into its words.
  "config/prompts/message/job.code-continues.md",
  "config/prompts/message/job.earlier-file-gone.md",
  "config/prompts/message/job.earlier-file-unsure.md",
  "config/prompts/message/job.earlier-file.md",
  "config/prompts/message/job.sealed-password.md",
  // And a worker's standing needs, each a seed's line by its tag (PRG307).
  "config/prompts/message/worker.need.family-day.md",
  "config/prompts/message/worker.need.health.md",
  "config/prompts/message/worker.need.md",
  "config/prompts/message/worker.needs.end.md",
  // The fundamental-limits round's lines in a worker's first message, as `message/` seeds beside
  // its clock and its needs since the merge with v0.33.21 (OWN29): which of their accounts holds
  // what (OWN8), one held through the connection they made, one whose sign-in lapsed (its cold
  // check), our reading of what they asked (OWN7), and an analysis's primary sources (OWN9).
  "config/prompts/message/worker.accounts-held.md",
  "config/prompts/message/worker.accounts-lapsed.md",
  "config/prompts/message/worker.accounts.md",
  "config/prompts/message/worker.analysis.md",
  "config/prompts/message/worker.brief.md",
  // Their market as its one country, a line of its own since its slot takes the plane's words (OWN37).
  "config/prompts/message/worker.market.md",
  // The cofounder's test of 2026-11-30: a strategy or a plan's note and what they keep with us, in
  // a plan's worker's first message (OWN46, OWN47), and the decision layer's two readings of what
  // a worker handed back, a gap of their ask (OWN51) and a cut suggestion that still reads whole
  // (OWN46).
  "config/prompts/message/worker.plan.md",
  "config/prompts/message/worker.kept.md",
  "config/prompts/message/worker.kept.fact.md",
  "config/prompts/message/worker.kept.end.md",
  // What a worker or a run is told once the turn waiting on its held question was stopped (TKA2).
  "config/prompts/message/worker.question-held.md",
  "config/prompts/question/gap.of-their-ask.md",
  // A fact under an option of theirs, worded another way (OWN74).
  "config/prompts/question/lead.fact-about-option.md",
  // A choice said by fewer words than the worker wrote, read plain or not (OWN95).
  "config/prompts/question/lead.option-gives-choice.md",
  // An option's reason resting on its lent facts alone, and a table's row on its own facts
  // (sb-fix-3).
  "config/prompts/question/lead.reason-rests-on-facts.md",
  // A line of ours (a plan's, a suggestion's, a ranking's basis, caveat and next step) resting on
  // the facts it names (sc-fix).
  "config/prompts/question/lead.line-rests-on-facts.md",
  "config/prompts/question/lead.row-about-option.md",
  // Whether the one cell under an item of an option's worker's row answers that item (PBU4).
  "config/prompts/question/lead.cell-states-item.md",
  "config/prompts/question/lead.answer-reads-whole.md",
  // What they asked us to write arrives (RSA107 to RSA115): the readings of a written piece and of
  // its lines, the counts asked and given, whether a choice was asked, and the lines that lead or
  // close a job's answer.
  "config/prompts/question/lead.asked-to-write.md",
  "config/prompts/question/lead.written-line-invents.md",
  "config/prompts/question/answer.count-asked.md",
  "config/prompts/question/answer.count-given.md",
  "config/prompts/question/lead.asks-to-choose.md",
  "config/prompts/message/answer.found-fewer.md",
  "config/prompts/message/answer.written-cut-one.md",
  "config/prompts/message/answer.written-cut-more.md",
  "config/prompts/message/answer.written-held-steered.md",
  "config/prompts/message/answer.written-held-unbacked.md",
  "config/prompts/message/answer.written-held-unchecked.md",
  "config/prompts/message/answer.written-held-unread.md",
  "config/prompts/message/answer.written-label.md",
  "config/prompts/message/answer.written-unchecked.md",
  "config/prompts/message/stage.booking-shown.md",
  // What each figure a job works out is, and a working our code found for a worker's own figure
  // (OWN87, OWN89).
  "config/prompts/question/work-out.input-stated.md",
  "config/prompts/question/work-out.working-holds.md",
  // A total a reply says beside its parts, re-added by code before it is said (RPL6, RPL37).
  "config/prompts/question/reply.total-of-parts.md",
  // What a code job's hand-back is sent back for: to call run_code, to wait for it, or to run on
  // its machine (RPL30).
  "config/prompts/note/code.run-first.md",
  "config/prompts/note/code.wait-reply.md",
  "config/prompts/note/code.run-owed.md",
  // The tool index a turn carries (DYT4), and the note of the tools a session found (DYT2).
  // What the model reads of a tool's failure, by what it means (ONP1, ONP7).
  "config/prompts/note/tool.failed.md",
  "config/prompts/note/tool.failed.account-limit.md",
  "config/prompts/note/tool.failed.already-done.md",
  "config/prompts/note/tool.failed.lasting.md",
  "config/prompts/note/tool.failed.maybe-done.md",
  "config/prompts/note/tool.failed.needs-yes.md",
  "config/prompts/note/tool.failed.not-accepted.md",
  "config/prompts/note/tool.failed.not-connected.md",
  "config/prompts/note/tool.failed.not-found.md",
  "config/prompts/note/tool.failed.stopped.md",
  // A time they named, taken as a pause or a cancel of a reminder or a routine, sent back (RMV3).
  "config/prompts/note/errands.time-not-ended.md",
  // Whether their words end a reminder or a routine, read beside a time they named (RMV5).
  "config/prompts/question/errand.asks-end.md",
  // A new prompt for a reminder that sends its own words, sent back to say (RMV6).
  "config/prompts/note/schedules.words-in-say.md",
  // Why a time we chose was moved, said back so a reply never calls it a failure (RLN1): to the day
  // their whole days name as it starts (BHC5), or out of their quiet hours (EVA2).
  "config/prompts/note/schedules.day-start.md",
  "config/prompts/note/schedules.quiet-hours.md",
  // Whether their own message asks for a reminder's or a routine's new words (RTW10).
  "config/prompts/question/schedules.asks-change.md",
  // Whether their own words ask for a paused reminder or routine to go on again (RDF4).
  "config/prompts/question/schedules.asks-resume.md",
  // Whether their own message asks for nothing but what a reminder call did, so the turn ends on
  // that call's own line (TTL1).
  "config/prompts/question/schedules.asks-only-this.md",
];

/** Where a knob may stand: the settings file, and the control plane's own rows. */
const knobHomes = new Set(["config/settings.ts", "config/control-plane.ts"]);

/** Reviewed: knob-named values in a domain file that are facts of the domain, not parameters. */
const domainFacts = new Map<string, readonly string[]>([
  // The cost model's measured estimates, read into the margin view, not a limit
  // anything enforces.
  ["config/costs.ts", ["hostingMicros", "imessageMicros"]],
  // Each market's invoice term, beside its title, tax label and footer (MO3).
  ["config/money.ts", ["dueDays", "dueDays", "dueDays", "dueDays"]],
  // A feature's name, which `pnpm ctl` addresses by path as it did inside the control plane
  // (`markets.<id>.features.rateLimit`, AB7), not a limit: the block moved out whole (HKA1).
  ["config/features.ts", ["rateLimit"]],
]);

/** Reviewed: the files that must read `process.env` themselves, and why. */
const directReaders = new Map<string, string>([
  // Next replaces this exact expression at build so the Edge bundle drops the Node-only imports;
  // a helper defeats it.
  ["instrumentation.ts", "Next's documented runtime check"],
]);

const knobName =
  /(?:Ms|Seconds|Minutes|Hours|Days|Micros|Bytes|Chars|Limit|Cap|Threshold|Timeout|Offset|After|Above|Below|Every|Ceiling|Budget|Max|Min|Enabled)$|^(?:max|min|limit|cap|threshold|timeout|enabled|live)$|^(?:max|min)[A-Z]/u;

/** The tree's files under these paths, as git would list them, without git (cold audit 163). */
function listed(...paths: string[]) {
  return treeFiles(...paths).filter((file) => readable(file));
}

function readable(file: string) {
  try {
    readFileSync(file);
    return true;
  } catch {
    return false;
  }
}

function sourceOf(file: string, text = readFileSync(file, "utf8")) {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
}

function isLiteralValue(node: ts.Expression): boolean {
  if (ts.isNumericLiteral(node)) return true;
  if (
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(node)) return isLiteralValue(node.operand);
  if (ts.isParenthesizedExpression(node))
    return isLiteralValue(node.expression);
  return (
    ts.isBinaryExpression(node) &&
    isLiteralValue(node.left) &&
    isLiteralValue(node.right)
  );
}

/** Each knob-named name set to a number or a switch in a file, in order. */
function knobsIn(file: string) {
  const source = sourceOf(file);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    let name: string | undefined;
    let value: ts.Expression | undefined;
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
    ) {
      name = node.name.text;
      value = node.initializer;
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      name = node.name.text;
      value = node.initializer;
    }
    if (
      name !== undefined &&
      value !== undefined &&
      knobName.test(name) &&
      isLiteralValue(value)
    ) {
      found.push(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** `process`, however it is reached: bare, through `globalThis` or `global`, or in brackets. */
function isProcess(node: ts.Expression): boolean {
  let inner: ts.Expression = node;
  while (ts.isParenthesizedExpression(inner) || ts.isNonNullExpression(inner)) {
    inner = inner.expression;
  }
  if (ts.isIdentifier(inner)) return inner.text === "process";
  const named = ts.isPropertyAccessExpression(inner)
    ? inner.name.text
    : ts.isElementAccessExpression(inner) &&
        ts.isStringLiteralLike(inner.argumentExpression)
      ? inner.argumentExpression.text
      : undefined;
  return (
    named === "process" &&
    (ts.isPropertyAccessExpression(inner) ||
      ts.isElementAccessExpression(inner)) &&
    ts.isIdentifier(inner.expression) &&
    ["globalThis", "global", "self", "window"].includes(inner.expression.text)
  );
}

const processModules = new Set(["process", "node:process"]);

/**
 * Each read of the environment a source makes, by line: `process.env` and `process["env"]`,
 * through `globalThis` or in brackets, `const { env } = process`, and any import or require of
 * the `process` module, whose `env` is the same object (R3BY5).
 */
function environmentReadsInText(file: string, text: string) {
  // Most files never name it; only those that do are parsed.
  if (!text.includes("process")) return [];
  const source = sourceOf(file, text);
  const lines: number[] = [];
  const at = (node: ts.Node) =>
    lines.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
  const visit = (node: ts.Node) => {
    const onProcess =
      (ts.isPropertyAccessExpression(node) &&
        node.name.text === "env" &&
        isProcess(node.expression)) ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "env" &&
        isProcess(node.expression));
    const destructured =
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer !== undefined &&
      isProcess(node.initializer) &&
      node.name.elements.some((element) => {
        const name = element.propertyName ?? element.name;
        return (
          element.dotDotDotToken !== undefined ||
          ((ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
            name.text === "env")
        );
      });
    const imported =
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      processModules.has(node.moduleSpecifier.text) &&
      node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword;
    const [argument] = ts.isCallExpression(node) ? node.arguments : [];
    const required =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      argument !== undefined &&
      ts.isStringLiteralLike(argument) &&
      processModules.has(argument.text);
    if (onProcess || destructured || imported || required) at(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

/** Each read of the environment a file makes, by line. */
function environmentReadsIn(file: string) {
  return environmentReadsInText(file, readFileSync(file, "utf8"));
}

const isTest = (file: string) =>
  /(?:^|\/)(?:tests|_tests)\//u.test(file) || /\.test\.tsx?$/u.test(file);

describe("one settings file (WCF1)", () => {
  it("config/ holds its reviewed files and no new one", () => {
    const files = listed("config").filter(
      (file) => !/^config\/regimes\/[^/]+\.json$/u.test(file)
    );
    expect(files.toSorted()).toEqual(configFiles.toSorted());
  });

  it("no knob stands in a config domain file", () => {
    const strays: string[] = [];
    for (const file of configFiles.filter(
      (one) => one.endsWith(".ts") && !knobHomes.has(one)
    )) {
      const found = knobsIn(file);
      const allowed = [...(domainFacts.get(file) ?? [])];
      for (const name of found) {
        const at = allowed.indexOf(name);
        if (at === -1) strays.push(`${file}: ${name}`);
        else allowed.splice(at, 1);
      }
      // A reviewed fact nothing uses any more comes off the list.
      for (const name of allowed) strays.push(`${file}: ${name} (unused)`);
    }
    expect(strays).toEqual([]);
  });

  it("finds a knob a domain file would hold", () => {
    const named = [
      "retryAfterMs",
      "maxItems",
      "enabled",
      "contextWindowTokens",
    ];
    expect(named.filter((name) => knobName.test(name))).toEqual([
      "retryAfterMs",
      "maxItems",
      "enabled",
    ]);
  });
});

describe("one env module (WCF2)", () => {
  it("nothing outside shared/environment and the tests reads process.env, but the two reviewed", () => {
    const reads: string[] = [];
    for (const file of listed().filter(
      (one) =>
        /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u.test(one) &&
        !one.startsWith("shared/environment/") &&
        !one.startsWith("node_modules/") &&
        !isTest(one)
    )) {
      for (const line of environmentReadsIn(file)) {
        if (!directReaders.has(file)) reads.push(`${file}:${String(line)}`);
      }
    }
    expect(reads).toEqual([]);
  }, 60_000);

  it("finds a read however it is written (R3BY5)", () => {
    const probes = [
      "export const a = process.env.PROBE;",
      'export const a = process["env"].PROBE;',
      "export const a = globalThis.process.env.PROBE;",
      'export const a = globalThis["process"].env.PROBE;',
      "export const a = (process).env.PROBE;",
      "export const a = process!.env.PROBE;",
      "const { env } = process;\nexport const a = env.PROBE;",
      "const { env: names } = process;\nexport const a = names.PROBE;",
      "const { ...all } = process;\nexport const a = all.env.PROBE;",
      'import { env } from "node:process";\nexport const a = env.PROBE;',
      'import proc from "process";\nexport const a = proc.env.PROBE;',
      'import * as proc from "node:process";\nexport const a = proc.env.PROBE;',
      'const proc = require("node:process");\nexport const a = proc.env.PROBE;',
    ];
    expect(
      probes.filter(
        (text) => environmentReadsInText("probe.ts", text).length === 0
      )
    ).toEqual([]);
    // Words in a comment or a string, and another object's `env`, are not reads.
    expect(
      environmentReadsInText(
        "probe.ts",
        '// process.env.PROBE\nexport const a = "process.env.PROBE";\nexport const b = { env: 1 }.env;\nexport const c = (x: { process: { env: string } }) => x.process.env;'
      )
    ).toEqual([]);
  });

  it("each reviewed reader still reads it, so the list only shrinks", () => {
    const unused = [...directReaders.keys()].filter(
      (file) => environmentReadsIn(file).length === 0
    );
    expect(unused).toEqual([]);
  });
});

/**
 * Names an adapter reads that no one writes in an env file: the host's own `PATH`, and each
 * processor's and travel partner's live switch, which compose sets from config/settings.ts and
 * never a file (PM8, A2D5).
 */
function setElsewhere(name: string) {
  return (
    name === "PATH" ||
    /^PAY_MANDATES_[A-Z_]+_LIVE$/u.test(name) ||
    /^TRAVEL_[A-Z_]+_LIVE$/u.test(name)
  );
}

describe("every adapter's env names are in .env.example (AF20, limits-env-5)", () => {
  it("names each requiredEnv and optionalEnv of every registered adapter, set or commented", async () => {
    const { adapterRegistry } = await import("@compose/registry");
    const template = readFileSync(".env.example", "utf8");
    const declared = new Set(
      [...template.matchAll(/^#?\s?([A-Z][A-Z0-9_]+)=/gmu)].map(
        ([, name]) => name
      )
    );
    const missing = [
      ...new Set(
        adapterRegistry.flatMap((adapter) =>
          adapter.requiredEnv.concat(adapter.optionalEnv)
        )
      ),
    ]
      .filter((name) => !declared.has(name) && !setElsewhere(name))
      .toSorted();
    expect(missing).toEqual([]);
    // Importing the whole adapter registry takes seconds of its own, more on a busy machine.
  }, 30_000);
});

/**
 * Every name production code reads by literal through `readEnvironmentVariable` has its line in
 * `.env.example`, set or commented, beside its service (cold audit 353, limits-env-5): a name only
 * the code knows cannot be set by anyone reading the template. Tests are left out, and so are the
 * names `setElsewhere` names.
 */
describe("every name read by literal is in .env.example (353, limits-env-5)", () => {
  it("names each readEnvironmentVariable literal of agent, compose, app, db, shared and scripts", () => {
    const template = readFileSync(".env.example", "utf8");
    const declared = new Set(
      [...template.matchAll(/^#?\s?([A-Z][A-Z0-9_]+)=/gmu)].map(
        ([, name]) => name
      )
    );
    const read = new Map<string, string>();
    for (const file of listed(
      "agent",
      "compose",
      "app",
      "db",
      "shared",
      "scripts"
    ).filter((one) => /\.(?:ts|tsx|mts|cts|mjs)$/u.test(one) && !isTest(one))) {
      for (const [, name] of readFileSync(file, "utf8").matchAll(
        /readEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]*)"/gu
      )) {
        if (name !== undefined && !read.has(name)) read.set(name, file);
      }
    }
    expect(read.size).toBeGreaterThan(20);
    const missing = [...read]
      .filter(([name]) => !declared.has(name) && !setElsewhere(name))
      .map(([name, file]) => `${name} (${file})`)
      .toSorted();
    expect(missing).toEqual([]);
  }, 60_000);
});
