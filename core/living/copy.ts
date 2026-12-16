/**
 * The fixed words of the pinned board and of the chat's native touches (decisions BD1 to BD10): the
 * board's lines and buttons, a reaction's one question, the stop under "Thinking…", the undo after a
 * send, the location button and a topic's name. A model writes none of it, and wording can change
 * here or in `copy.board` and `copy.touches` in the config. `{{name}}` is the product's.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const boardCopySchema = z.strictObject({
  /** The board's first line, which Telegram's pinned bar shows alone: under 40 characters (A-13). */
  heading: copyText.default("Now: {{summary}}"),
  /** Where a channel pins nothing, the morning's card (iMessage). */
  headingToday: copyText.default("Today: {{summary}}"),
  summaryWaiting: copyText.default("{{count}} waiting on you"),
  summaryRunning: copyText.default("{{count}} running"),
  summaryWatching: copyText.default("{{count}} watched"),
  summaryScheduled: copyText.default("{{count}} coming up"),
  summaryNothing: copyText.default("nothing running"),
  sectionWaiting: copyText.default("Waiting on you"),
  sectionRunning: copyText.default("Running"),
  sectionWatching: copyText.default("Watching"),
  sectionScheduled: copyText.default("Coming up"),
  sectionDone: copyText.default("Done today"),
  sectionToday: copyText.default("On your calendar today"),
  sectionDigest: copyText.default("Since yesterday"),
  asking: copyText.default("asking you something"),
  queued: copyText.default("waiting its turn"),
  since: copyText.default("since {{when}}"),
  paused: copyText.default("paused"),
  nextCheck: copyText.default("next check {{when}}"),
  lastSeen: copyText.default("last seen {{value}}"),
  doneMark: copyText.default("done"),
  stoppedMark: copyText.default("stopped"),
  failedMark: copyText.default("didn't finish"),
  more: copyText.default("and {{count}} more"),
  empty: copyText.default("Nothing running or watched right now."),
  footer: copyText.default('Say "hide the board" to unpin it.'),
  buttonStop: copyText.default("Stop {{name}}"),
  buttonPause: copyText.default("Pause {{name}}"),
  buttonResume: copyText.default("Resume {{name}}"),
  buttonHide: copyText.default("Hide board"),
  /** What an old board says once a newer one is pinned below it. */
  moved: copyText.default("The board is further down."),
  hidden: copyText.default(
    'Okay, I\'ve taken the board down. Say "show the board" to bring it back.'
  ),
  stopped: copyText.default("Stopped {{label}}."),
  resumed: copyText.default("{{label}} is back on."),
  closed: copyText.default("That one has finished already."),
});

export type BoardCopy = z.infer<typeof boardCopySchema>;

export const touchesCopySchema = z.strictObject({
  // Reactions as shortcuts (BD4): one question, then it is set with no approval.
  remindAsk: copyText.default("When should I remind you?"),
  remindHour: copyText.default("In 1 hour"),
  remindTonight: copyText.default("Tonight 8 pm"),
  remindTomorrow: copyText.default("Tomorrow 9 am"),
  remindSet: copyText.default("Done, I'll remind you {{when}}."),
  /** What the reminder says when it goes, with the words it was on. */
  remindSay: copyText.default('Reminder: "{{words}}"'),
  remindSayPlain: copyText.default("Here's the reminder you asked for."),
  watchAsk: copyText.default("Watch it for you?"),
  watchDrop: copyText.default("Price drop"),
  watchChange: copyText.default("Any change"),
  watchNo: copyText.default("No"),
  watchNoLink: copyText.default(
    "That message has no link I can watch. Send me the page and I'll keep an eye on it."
  ),
  watchOff: copyText.default("Okay, I won't watch it."),
  stopAsk: copyText.default("Stop {{label}}?"),
  stopYes: copyText.default("Stop it"),
  stopNo: copyText.default("Keep going"),
  stopDone: copyText.default("Stopped {{label}}."),
  stopKept: copyText.default("Okay, still going."),
  tapClosed: copyText.default("That's been dealt with already."),
  // Thinking with Stop (BD6).
  thinkingStopped: copyText.default("Okay, stopped."),
  // A send you can undo (BD3).
  undoCountdown: copyText.default("Sending in {{seconds}} s."),
  undoCountdownWords: copyText.default(
    'Sending in {{seconds}} s. Say "undo" to stop it.'
  ),
  undoButton: copyText.default("Undo"),
  undoSent: copyText.default("Sent."),
  undoUndone: copyText.default("Undone. Nothing was sent."),
  undoTooLate: copyText.default("Too late, that one has gone."),
  undoNothing: copyText.default("There's nothing waiting to send."),
  // The location button (BD7).
  locationAsk: copyText.default("Tap below to share where you are."),
  locationButton: copyText.default("Share location"),
  locationInWords: copyText.default(
    "Send me your location, or tell me the area you're in."
  ),
  // A topic per errand (BD5).
  topicOpen: copyText.default("Open its topic"),
  topicDone: copyText.default("Done: {{title}}"),
  // Copy buttons and links that open their own app (BD9).
  copyButton: copyText.default("Copy"),
  draftOnWhatsApp: copyText.default("Send on WhatsApp"),
  // A group page's link, stopped from the owner's chat (BD11).
  sharedInGroup: copyText.default(
    "I shared {{title}} in the group. Its link opens for anyone who has it."
  ),
  stopSharing: copyText.default("Stop sharing"),
  sharingStopped: copyText.default(
    "Done, that link doesn't open for anyone now."
  ),
  sharingAlreadyStopped: copyText.default("That link was already closed."),
});
