/**
 * Nothing may go to a person except through the paths that tell them this is an AI, and nothing
 * may start a conversation except the one path that checks they agreed to it. So this reads the
 * source: a call that sends, anywhere in the agent outside the files that own it, fails here.
 * It proves where sends can come from. `pnpm test:e2e-market` proves what they say.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      return entry === "tests" || entry === "__tests__"
        ? []
        : sourceFiles(path);
    }
    return /\.tsx?$/u.test(entry) && !/\.test\.tsx?$/u.test(entry)
      ? [path]
      : [];
  });
}

const agentFiles = sourceFiles("agent");

/** A method of a channel port or a door that says something to someone. */
const sends =
  /\.(?:say|askChoice|handoff|sendFile|sendVoice|sendAlbum|edit|unsend|initiate|decline|tell|ask)\(\s*(?:[a-z]\w*\.)*conversation\b|channel\s*\.\s*(?:say|askChoice|handoff|sendFile|sendVoice|sendAlbum|initiate)\(|door\s*\.\s*(?:decline|tell|ask)\(/gu;

/** Where a send may be written, and why it is allowed to be there. */
const allowed = new Map([
  [
    "agent/lib/messaging/delivery.ts",
    "The one path. It adds the notice, and it holds a send a provider told to wait.",
  ],
  [
    "agent/lib/rights/door.ts",
    "Asks to confirm a deletion in fixed words, with the notice from `withNoticeIfDue`.",
  ],
  [
    "agent/lib/documents/files.ts",
    "Sends a file made for them, or several as one album (CD3), after the words of the turn or the result that went through the one path.",
  ],
  [
    "agent/lib/messaging/voice-reply.ts",
    "Speaks the turn's own words that already landed through the one path, as one voice note on a reserved row, never while a provider holds the text, with the AI-voice line under it or sent once before it through `sendOwed` (decisions VR1 to VR3).",
  ],
  [
    "agent/subagents/browser-agent/lib/proof.ts",
    "Sends a masked picture of the page, with a fixed caption, during a job they started, after its first line went through the one path. Its row is reserved like any send (decision IN2).",
  ],
  [
    "agent/lib/rights/desk.ts",
    "Tells someone in a closed market what they asked, with the notice from `withNoticeIfDue`.",
  ],
  [
    "agent/lib/groups/room.ts",
    "Posts in a group what its owner set up there (a reminder in their words after \"Reminder from\", a poll's result, a split's card), in fixed words outside a turn, each once by its own key, only after the room heard what this is and who it works for when it joined (GR6, GR8 to GR11). The owner's own chat is reached through `reachPerson`.",
  ],
  [
    "agent/lib/circles/parent.ts",
    "In simple mode, speaks a line of ours that already landed through the one path (a care reminder, a scam check's answer) as one voice note, with the AI-voice line under it where the channel shows one, as spoken replies do (9A, CR6, VR3).",
  ],
]);

describe("what can reach a person", () => {
  it("found something to read", () => {
    expect(agentFiles.length).toBeGreaterThan(50);
    expect(
      readFileSync("agent/lib/messaging/delivery.ts", "utf8").match(sends)
    ).not.toBeNull();
  });

  it.each(agentFiles.filter((file) => !allowed.has(file)))(
    "%s sends nothing of its own",
    (file) => {
      expect(readFileSync(file, "utf8").match(sends) ?? []).toEqual([]);
    }
  );
});

describe("what can start a conversation", () => {
  const startsOne = /\breachPerson\(|\.initiate\(/gu;

  it.each(
    agentFiles.filter(
      (file) =>
        file !== "agent/lib/messaging/proactive.ts" &&
        file !== "agent/lib/schedules/dispatch.ts" &&
        file !== "agent/lib/schedules/report.ts" &&
        // Help the agent thought of itself, and the one nudge: both through `reachPerson`.
        file !== "agent/lib/proactive/help.ts" &&
        // One line after a moment that mattered, help of kind `moment`, through `reachPerson` (EQ40).
        file !== "agent/lib/proactive/follow-ups.ts" &&
        // One good-luck line before an event, the same help kind `moment` under the same pacing,
        // through `reachPerson`, only when no line after went that sweep (BMO7).
        file !== "agent/lib/proactive/before-moments.ts" &&
        // The nudge about ten minutes before a call, kind `precall`, through `reachPerson` (PCN1).
        file !== "agent/lib/proactive/precall.ts" &&
        // A monitor's alert, the one thing it may do, as a report on something they set up (MN1).
        file !== "agent/lib/monitors/sweep.ts" &&
        // An errand watch's look, moved out of the sweep (core-build, AE125): a line a told reply,
        // its chaser and its end, the same reports on something they set up, each reserved only
        // while the watch is active.
        file !== "agent/lib/monitors/errand-look.ts" &&
        // One line saying what was filed from mail they forwarded, as a report, under every cap (AM6).
        file !== "agent/lib/agent-mail/inbound.ts" &&
        // One line when a mail they wrote to it themselves is left unread, past its size cap or
        // the rate limit, once a day for each by its own key, in fixed words, as a report under
        // their stop, quiet hours and every cap (EMC7).
        file !== "agent/lib/agent-mail/message.ts" &&
        // The one line after an outage, in fixed words, once a person, through `reachPerson` (NL1).
        file !== "agent/lib/orchestration/recovery.ts" &&
        // The day-6 line while Google keeps our app in Testing, once a consent, in fixed words, as
        // a report on a connection they made, under quiet hours and every cap (RH10, WZ2).
        file !== "agent/lib/google-workspace/reconnect.ts" &&
        // One line when a job they started ended because its question went a day unanswered, in
        // fixed words, as a report, under quiet hours and every cap (GAP-11, V-12, WZ2).
        file !== "agent/lib/orchestration/status.ts" &&
        // iMessage's morning "Today" card, where nothing pins a board: once a day, as a report on
        // what they carry, under quiet hours, their say and every cap, and only when the card has
        // something on it (decision BD2).
        file !== "agent/lib/messaging/board.ts" &&
        // The urgent ladder's one climb: something urgent that already reached them on one of their
        // chats, said once on another of theirs, in fixed words, as the same kind, under every
        // rule and cap (decision ID7).
        file !== "agent/lib/messaging/ladder.ts" &&
        // A chain's lines: what the steps they said yes to found or did, its questions and its
        // end, in fixed words, as reports on something they set up, through `reachPerson`. Each
        // waits for quiet hours, a meeting, the day's cap and their talking as a watch's alert
        // does, but a round at the time they named and the reply to their answer of a moment
        // ago; one held back is owed on its row and goes once at its time (decisions CH3, CH16).
        file !== "agent/lib/errands/conductor.ts" &&
        // A chain's open question asked again in the chat they just moved it to, in its own words,
        // once a chat, as a report on something they set up, under every rule a report keeps (PO4).
        file !== "agent/lib/errands/moved-questions.ts" &&
        // An automation's lines: a run that held, the next step asked behind their own tap, its
        // countdown's alarms at the times they set, the line when it paused or ran out, and the
        // weekly recap once a week to someone with standing work, in fixed words, as reports or
        // reminders on something they set up, under quiet hours and every cap where they named
        // no time (decisions AT4 to AT9, AT12).
        file !== "agent/lib/automations/run.ts" &&
        file !== "agent/lib/automations/commit.ts" &&
        file !== "agent/lib/automations/recap.ts" &&
        // A recipe automation's lines: what its run found, said at the time they named, its pause,
        // as reports on something they set up, under every rule a report keeps (HX83).
        file !== "agent/lib/compute/automation-code.ts" &&
        // A group errand's word to its owner in their own chat: a poll's result, a pause and what
        // to do about it, a newcomer to say yes to, as a report on something they set up there
        // (decisions GR8, GR13, GR14).
        file !== "agent/lib/groups/room.ts" &&
        // A circle's lines to someone who agreed to get them, in fixed words, through their own
        // `reachPerson` (their quiet hours, their stop, a crisis pause): a care reminder at the time
        // it was set for, a missed tap, an "about" line, a scam alert's signs, a spend or a time to
        // answer, and a line taken back (9A, CR5 to CR11).
        file !== "agent/lib/circles/care.ts" &&
        file !== "agent/lib/circles/reach.ts" &&
        // The money desk's lines, once its person turned it on or set the payee or made the
        // invoice: the weekly card on Monday at 9 (empty weeks send nothing), a payee's reminder on
        // its day, an unpaid invoice's chaser to them (never the client), each keyed so it goes
        // once, in fixed words, as a report or reminder under every rule they keep (9B, MO1, MO7,
        // MO9).
        file !== "agent/lib/money/card.ts" &&
        file !== "agent/lib/money/payees.ts" &&
        file !== "agent/lib/money/invoices.ts" &&
        // A trip's lines, once they made the trip or a ticket of theirs was filed from their own
        // mail: the one offer to carry a ticket found in their mail, check-in when it opens, a
        // status change on the day, the faster-checks question, the time to leave said as
        // "about", and the trip's end, each keyed so it goes once, in fixed words, as a report on
        // something of theirs under every rule a report keeps, a delay through its urgent climb
        // (9C, TR2 to TR7).
        file !== "agent/lib/trips/mail.ts" &&
        file !== "agent/lib/trips/sweep.ts" &&
        // An order they asked to follow: a line when the courier's own reading moved, and a refund
        // landed or late, with no offer in it, each keyed so it goes once, in fixed words, as a
        // report on something they set up, to the chat they asked in (field round 2, AST4).
        file !== "agent/lib/commerce/after-sale-looks.ts" &&
        // A beta tester's window, once a founder said go for the market and it stands at `beta`:
        // the heads-up on day 23 and the line on its last day, each once by its own key, in fixed
        // words, as a report on their own access under every rule a report keeps (TV5; B4X).
        file !== "agent/lib/messaging/invites.ts" &&
        // The founders only, as the deployment's operators: a vendor refusing the account, a P0
        // and the morning digest, in fixed words of counts and ids, as a report (GAP-71, GAP-82,
        // WT14). Nobody else is ever on the list it reads (`INTERNAL_SUBJECTS`).
        file !== "agent/lib/proactive/operators.ts" &&
        // A second look's one message, only when it corrects what we said or changes what they
        // should do about a job they asked for: kind `second_look`, through `reachPerson`, under
        // quiet hours always, a stop of being messaged first, and the day's cap unless it corrects
        // something they act on soon, once by its own key, with no offer (SLK9, SLK10).
        file !== "agent/lib/orchestration/second-look.ts"
    )
  )("%s starts nothing", (file) => {
    expect(readFileSync(file, "utf8").match(startsOne) ?? []).toEqual([]);
  });

  it("is only ever a say on an existing thread, never the provider's cold start", () => {
    expect(
      readFileSync("agent/lib/messaging/proactive.ts", "utf8")
    ).not.toMatch(/\.initiate\(/u);
  });
});
