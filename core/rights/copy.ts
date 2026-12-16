/**
 * What someone hears when they use their rights in chat. A model writes none of it. Wording
 * can change here or in `copy.rights` in the config, and `{{name}}` stands for the product's.
 * Nothing here says a law is met, and the word for data nobody can link to anyone is not used
 * about anything we keep: what stays after a deletion is described for what it is.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const rightsCopySchema = z.strictObject({
  rememberSaid: copyText.default("I remember you saying:"),
  rememberRules: copyText.default("Rules you set:"),
  rememberInferred: copyText.default(
    "What I worked out, so tell me if it's off:"
  ),
  rememberInferredLimit: copyText.default(
    "I use those to choose, never as a yes to spend or send."
  ),
  rememberOpen: copyText.default("What I'm still carrying:"),
  /**
   * The account paused from a second route (F51). Said in the chat that paused it, and on every
   * other channel of theirs while it lasts. The founders review the words (G1).
   */
  pauseOn: copyText.default(
    'Paused. I won\'t send anything or run any job for you, in any of your chats, until you say "resume my account" here.'
  ),
  pauseAlready: copyText.default(
    'Already paused. Say "resume my account" in the chat that paused it.'
  ),
  pauseHeld: copyText.default(
    'Your account is paused, so I\'m not doing anything right now. Say "resume my account" in the chat that paused it.'
  ),
  pauseResumed: copyText.default("Resumed. I'm back on, everywhere."),
  pauseNotOn: copyText.default("Nothing is paused."),
  pauseElsewhere: copyText.default(
    "It was paused from another of your chats, so only that chat can resume it."
  ),
  /** The routes kept on sites, by host (F42, WANTED-014); seen and deleted in chat (site_recipes). */
  rememberRecipes: copyText.default("Routes I keep for sites: {{sites}}."),
  rememberNone: copyText.default("I have nothing saved about you yet."),
  rememberOff: copyText.default("Where you are, I don't keep a memory of you."),
  rememberMore: copyText.default("and {{count}} more"),
  rememberTail: copyText.default(
    'Say "my full record" to see everything I hold.'
  ),
  /**
   * Something coming up in their life (the EQ round, builder D), in this list and on the memory
   * page: its words and its day, and one of three states. An asked check-in that kept no words
   * shows only its day. The founders review the words (G1).
   */
  rememberComingUp: copyText.default("Coming up:"),
  momentsHeading: copyText.default("Coming up"),
  momentAsked: copyText.default("A check-in after {{day}} (you asked)"),
  momentCheckIn: copyText.default("I'll check in after"),
  momentNoCheckIn: copyText.default("No check-in"),
  momentDone: copyText.default("Done"),
  knowHeading: copyText.default("Here's what I hold about you."),
  knowAccount: copyText.default("You reach me on {{channel}}."),
  knowNumber: copyText.default("I have a verified number ending {{ending}}."),
  knowMemoryHeading: copyText.default("What I remember:"),
  knowMemoryRule: copyText.default("Your rule:"),
  knowMemoryInferred: copyText.default("I worked this out:"),
  knowMemoryEarlier: copyText.default("before {{date}}: {{text}}"),
  knowMemoryNone: copyText.default(
    "I'm not keeping anything in memory about you."
  ),
  knowMemoryOff: copyText.default(
    "Where you are, I don't keep a memory of you at all."
  ),
  knowProfile: copyText.default("On your profile: {{fields}}."),
  knowWork: copyText.default("Ongoing work I've noted: {{names}}."),
  knowMessages: copyText.default(
    "{{count}} messages kept, the oldest from {{date}}. They go after {{days}} days."
  ),
  knowMessagesNone: copyText.default("No messages kept right now."),
  knowConsentHeading: copyText.default("What you've agreed to:"),
  knowDisclosures: copyText.default(
    "In the past year I passed on something of yours {{count}} times. Ask what I did for the details."
  ),
  knowTail: copyText.default(
    'Tell me what to forget or correct and I will. "export my data" gets you a copy, and "delete everything" erases it.'
  ),

  didHeading: copyText.default(
    "From my record of what happened, newest first:"
  ),
  didNone: copyText.default("My record shows nothing for you yet."),
  didMore: copyText.default(
    '...and {{count}} earlier. "export my data" has all of it.'
  ),
  /** "Did you send that?" with nothing on the record that could be it (decision WQ1). */
  didNotSent: copyText.default(
    "No. My record shows I haven't sent anything to anyone for you."
  ),
  didNotPaid: copyText.default(
    "No. My record shows I haven't paid for anything for you."
  ),
  didNotBooked: copyText.default(
    "No. My record shows I haven't booked anything for you."
  ),
  didNotUpdated: copyText.default(
    "No. My record shows I haven't changed anything in your accounts for you."
  ),
  /** And with something there: the rows themselves, since the record does not say what each was about. */
  didMaybe: copyText.default(
    "My record has {{count}} that could be it, newest first:"
  ),
  /** The rows every model call leaves, once, however many there are. */
  didFolded: copyText.default(
    "Also used a named exception to a data rule, {{count}} times."
  ),

  exportLink: copyText.default(
    "Here's your data:\n{{url}}\nThe link works once, for {{minutes}} minutes. It opens a page with a button, so a link preview can't use it up."
  ),
  /** With no address a phone can open, the file itself comes with this line (decision LK4). */
  exportInChat: copyText.default(
    "Here's everything I hold about you, as one file."
  ),
  exportPageHeading: copyText.default("Your data from {{name}}"),
  exportPageBody: copyText.default(
    "This downloads everything {{name}} holds about you, as one file. The link works once and then stops."
  ),
  exportPageButton: copyText.default("Download my data"),
  exportPageGone: copyText.default(
    "This link has expired or has been used. Ask {{name}} for a new one in your chat."
  ),

  eraseAsk: copyText.default(
    "Delete everything I hold about you? Messages, memory, profile, orders and anything I'm working on. It can't be undone, so say \"export my data\" first if you want a copy."
  ),
  eraseAskTyped: copyText.default(
    "Reply DELETE to go ahead, or say anything else to keep it."
  ),
  eraseNo: copyText.default("Keep it"),
  eraseKept: copyText.default("Okay, nothing was deleted."),
  eraseExpired: copyText.default(
    'That request has expired, so nothing was deleted. Say "delete everything" if you still want it.'
  ),
  eraseStarted: copyText.default(
    "Okay. I'm stopping anything I was doing for you and deleting it now. A receipt follows here."
  ),
  eraseOnHold: copyText.default(
    "A legal hold stops me deleting this right now, so nothing has gone yet. I'll delete it when the hold ends and send you a receipt then."
  ),
  receiptDeleted: copyText.default("Deleted: {{deleted}}."),
  receiptNothingHeld: copyText.default("Nothing else of yours is held here."),
  receiptHeldHeading: copyText.default("Still held:"),
  receiptIncomplete: copyText.default(
    "I could not finish deleting: {{what}}. It is on my record as not done."
  ),
  receiptElsewhere: copyText.default(
    'You also have an account with this number on {{channel}}. It is separate, because a number can change hands, so it\'s still there. Say "delete everything" there to erase it.'
  ),
  receiptLink: copyText.default("Signed receipt: {{url}}"),
  receiptId: copyText.default("Receipt {{id}}, signed by key {{keyId}}."),

  /** The four lines in chat (decision Y2). The page and "send my receipt" have the rest. */
  shortDeleted: copyText.default("Done, I've deleted {{deleted}}."),
  shortIncomplete: copyText.default(
    "I couldn't finish deleting {{what}}, and that's on my record as not done."
  ),
  shortHeld: copyText.default(
    "Still held: {{what}}, until {{until}} at the latest."
  ),
  shortHeldLedger: copyText.default("a wordless record of what I did"),
  shortHeldConsent: copyText.default("what you agreed to"),
  shortHeldMessages: copyText.default("your messages, sealed"),
  shortHeldTraces: copyText.default("access logs"),
  shortElsewhere: copyText.default(
    "Your {{channel}} account on this number is separate, so it's still there."
  ),
  /**
   * Where no address a phone can open exists (LK1). The id is what finds it once the request no
   * longer links to them, 30 days on, for as long as it is kept (C3A4, the founders' answer F14).
   */
  shortReceiptSaved: copyText.default(
    'Your signed receipt is {{id}}. Say "send receipt {{id}}" any time in the next 24 months to get it.'
  ),
  /** "send receipt <id>" for an id no kept receipt has. */
  receiptNotFound: copyText.default("I can't find a receipt with that id."),
  shortAnd: copyText.default("and"),
  receiptPageHeading: copyText.default("Your deletion receipt from {{name}}"),
  receiptPageCheck: copyText.default(
    'This receipt is signed, so you can show it was not changed later. The signature is Ed25519 over "erasure-receipt-v1", a line break, and the receipt below as JSON.'
  ),

  /**
   * What went, in a person's words (decision LPW1): the AI's copy of our chats is said as their
   * messages, and timing, cost and count records as their usage records, so each class a deletion
   * reports has a phrase and no phrase names how we are built.
   */
  classMessages: copyText.default("your messages"),
  classMemory: copyText.default("what I remembered"),
  classProfile: copyText.default("your profile"),
  classWork: copyText.default("your reminders and ongoing work"),
  classAttachments: copyText.default("files you sent"),
  classVault: copyText.default("the passwords and details you saved"),
  classUsage: copyText.default("your usage records"),
  classAccount: copyText.default("your account"),

  heldLedger: copyText.default(
    "a record of what I did, with no words in it, until {{until}}, so what happened can still be proved. The key tying it to you is destroyed on {{linkedUntil}}. The rows then stay to keep the record whole."
  ),
  heldConsent: copyText.default(
    "a record of what you agreed to and when you withdrew it, until {{until}}, as evidence if that is ever disputed."
  ),
  heldFloor: copyText.default("{{what}}, until {{until}}, because {{why}}"),
  heldFloorMessages: copyText.default(
    "your messages, sealed where nothing here can read them"
  ),
  heldFloorTraces: copyText.default("access logs, with no words in them"),
  /**
   * Who else has a copy, with no company named (the founders, 2026-11-21; decision LPW1). The
   * longest period is worked out from what each provider that handled something of theirs states,
   * and one that states none is said as such, never folded into the longest.
   */
  outsideWithin: copyText.default(
    "Service providers I use delete their copies on their own schedules, within {{days}} days at most."
  ),
  outsideSomeUnstated: copyText.default(
    "Service providers I use delete their copies within {{days}} days where they say, and some keep theirs for a time they don't state. I can't reach those copies."
  ),
  outsideUnstated: copyText.default(
    "Service providers I use keep their copies for a time they don't state. I can't reach those copies."
  ),
  outsideConnected: copyText.default(
    "A service you connected keeps what's already in your own account there."
  ),
  channelTail: copyText.default(
    "This chat stays in your own {{channel}} app, and only you can clear it."
  ),

  consentAi: copyText.default("AI processing"),
  consentProactive: copyText.default("messages from me first"),
  consentHealth: copyText.default("health details in memory"),
  consentHelp: copyText.default("speaking up when I notice something"),
  consentCheckins: copyText.default(
    'a quick "hope it went well" after something big'
  ),
  consentGiven: copyText.default("{{what}}: yes, since {{date}}."),
  consentWithdrawn: copyText.default("{{what}}: withdrawn on {{date}}."),
  consentNone: copyText.default("{{what}}: not asked."),
  withdrewProactive: copyText.default(
    "Okay, I won't message you first. That's on record."
  ),
  withdrewHealth: copyText.default(
    "Okay, I won't keep health details. That's on record, and I removed {{count}} from what I remember."
  ),
  gaveProactive: copyText.default(
    "Okay, I can message you first when it's useful. Say \"don't message me first\" to stop that."
  ),
  gaveHelp: copyText.default(
    "Okay, I'll speak up when I notice something worth it, like a clash or a bill. Twice a day at most, and never at night."
  ),
  withdrewHelp: copyText.default(
    "Okay, I won't speak up on my own. That's on record."
  ),
  /**
   * Check-ins (decisions EQ7, EQ80 to EQ89). The founders review every line (G1). None says we
   * feel anything, and each names what still comes, so a stop never reads as stopping more.
   */
  gaveCheckins: copyText.default(
    'Okay, I\'ll send a quick "hope it went well" after something big, once a day at most. Say "no check-ins" to stop.'
  ),
  /** The narrow stop: "no check-ins", "stop checking in", "check-in mat karo". */
  withdrewCheckins: copyText.default(
    "Got it, no more check-ins. Reminders and anything you ask for still come."
  ),
  /** A stop of everything that names check-ins ("stop check-ins"), which still stops everything. */
  stoppedNamingCheckins: copyText.default(
    'Done, I won\'t message you first. If you only meant the check-ins after events, say "resume reminders" to get the rest back.'
  ),
  /** A 👎 on a follow-up, or an objection to one, within a day of it. Ends that turn's reply. */
  objectedCheckins: copyText.default(
    'Got it, no more check-ins. Say "check in again" if you change your mind.'
  ),
  /** "check in again", from someone who had stopped them. */
  checkinsAgain: copyText.default(
    'Okay, check-ins are back on. "no check-ins" stops them again.'
  ),
  /** The same, while a stop of everything still holds the rest. */
  checkinsAgainRestOff: copyText.default(
    'Okay, check-ins are back on. Everything else I\'d message you about first stays off until you say "resume reminders".'
  ),
  gaveHealth: copyText.default(
    'Okay, I can keep health details you tell me. "Forget my health details" removes them at any time.'
  ),
  consentChangeAsk: copyText.default("Okay to change what you've agreed to?"),

  /**
   * Disconnecting an account, with its receipt (MC-06, W-45, decision RR12): at most four lines,
   * what ended at the vendor, what went here by store, what stays and how, and what is out of
   * reach. The founders review every line (G1).
   */
  /**
   * The first line when the vendor did not take its access back as asked. Where it did, or never
   * lets an app, the connect words say so (`copy.connect.disconnected`, `disconnectedHere`).
   */
  disconnectRevokeFailed: copyText.default(
    "Done, your {{provider}} account is disconnected here, but I couldn't reach {{provider}} to take back its access, so remove it under your {{provider}} account's app permissions too."
  ),
  disconnectKeyOnly: copyText.default(
    "Done, your {{provider}} account is disconnected here. The key you made at {{provider}} works until you delete it there."
  ),
  disconnectDeleted: copyText.default("Deleted here: {{deleted}}."),
  disconnectNothingElse: copyText.default(
    "Nothing else from {{provider}} was kept here."
  ),
  /**
   * The second line when one account of several at a provider went and another stays (SAF43): what
   * was kept from the provider is not marked by account, so none of it went with this one.
   */
  disconnectOthersKeep: copyText.default(
    "Another {{provider}} account of yours is still connected, so what I kept from {{provider}} stays for now. It goes when your last {{provider}} account here is disconnected."
  ),
  /**
   * The question before one named account at a provider is disconnected (SAF43): true whether it
   * is their last account there, when everything kept goes now, or one of several, when it waits.
   */
  disconnectOneAccountAsk: copyText.default(
    'Okay to disconnect your "{{account}}" {{provider}} account? I\'ll take back its access. What I kept from {{provider}} goes when your last {{provider}} account here is disconnected.'
  ),
  disconnectHeld: copyText.default(
    "A legal hold keeps what came from {{provider}} for now, so only my access went. It's deleted when the hold ends."
  ),
  /**
   * The first line when a legal hold that kept a disconnect's or a deletion's copies has ended and
   * the sweep has run it (S2); what went follows, as the receipt a deletion gives says it.
   */
  disconnectHoldReleased: copyText.default(
    "The legal hold on what came from {{provider}} has ended."
  ),
  /**
   * The first line instead, for a row kept only because its hold could not be read (`held =
   * 'unread'`): they were told "I couldn't check", never that a hold stood, so the release says the
   * check was made, not that a hold ended (B2V3).
   */
  disconnectHoldCheckedNow: copyText.default(
    "I could check now, and no legal hold keeps what came from {{provider}}."
  ),
  /** A hold that could not be read is never said as a hold (finding 120): kept, and said unfinished. */
  disconnectHoldUnread: copyText.default(
    "I couldn't check just now whether a legal hold keeps what came from {{provider}}, so only my access went. The rest is deleted once I can check, and that's on my record as not done."
  ),
  /** The same for a deletion that keeps the connection: nothing went yet (finding 120). */
  importedHoldUnread: copyText.default(
    "I couldn't check just now whether a legal hold keeps what came from {{provider}}, so none of it is deleted yet. It's deleted once I can check, and that's on my record as not done."
  ),
  disconnectIncomplete: copyText.default(
    "I couldn't finish deleting {{what}}, and that's on my record as not done."
  ),
  disconnectKept: copyText.default(
    'What you asked me to remember, files I made for you and our chat stay. Say "forget" and what, for any of them.'
  ),
  disconnectOutside: copyText.default(
    "Your {{provider}} account itself is untouched, and the AI vendor that read it for me keeps what it was sent only as long as its terms allow."
  ),
  disconnectGrant: copyText.default("my access to {{provider}}"),
  disconnectDrafts: copyText.default("{{count}} copies of drafts I wrote"),
  disconnectStyleNote: copyText.default("how you write, as I'd learnt it"),
  disconnectCards: copyText.default("{{count}} cards of your inbox or deals"),
  disconnectFiled: copyText.default(
    "{{count}} trips, bills or deliveries I'd filed from your inbox"
  ),
  disconnectWatches: copyText.default(
    "{{count}} watches on your mail or calendar"
  ),
  disconnectDealFlow: copyText.default("{{count}} deal flow reads"),
  disconnectChases: copyText.default("{{count}} portfolio update chases"),
  disconnectTrips: copyText.default(
    "{{count}} trips I'd offered from your mail"
  ),
  disconnectOrders: copyText.default(
    "{{count}} orders I was following from your mail"
  ),
  disconnectTeamItems: copyText.default(
    "{{count}} files of yours your teams could see"
  ),
  disconnectWork: copyText.default(
    "{{count}} jobs that read it, with what they found"
  ),
  disconnectRoutineRuns: copyText.default(
    "{{count}} routine runs that read it, with what they kept"
  ),
  disconnectProjects: copyText.default("{{count}} code projects it went into"),
  disconnectSessions: copyText.default("what the AI held of our chats"),

  /**
   * Incognito (TS-08, decision RR13), asked for in a whole message at the door. What has to stay
   * is said plainly, and nothing claims a law is met. The founders review every line (G1).
   */
  incognitoOn: copyText.default(
    'Incognito is on. Nothing from here on is remembered, filed or kept, and when you say "end incognito" everything from it is deleted. Reminders and watches you set meanwhile end with it.'
  ),
  incognitoStillKept: copyText.default(
    "What still has to be kept: a record with no words in it of anything I do for you, like a send or a payment, what you agree to, and counts with no words."
  ),
  incognitoAlreadyOn: copyText.default(
    'Incognito is already on. Say "end incognito" to end it.'
  ),
  incognitoOff: copyText.default(
    "Incognito is off, and everything from it is deleted: {{deleted}}. From now on I remember as usual."
  ),
  incognitoOffNothing: copyText.default(
    "Incognito is off, and nothing from it was kept. From now on I remember as usual."
  ),
  /** Some bytes could not go just now (finding 66): rows past their time, purged within a day. */
  incognitoOffPending: copyText.default(
    "Incognito is off, and everything from it is deleted except some files still being removed, which go within a day. From now on I remember as usual."
  ),
  /** A code project from the window could not all go (finding 39): said, never "everything". */
  incognitoOffIncomplete: copyText.default(
    "Incognito is off, and everything from it is deleted except a code project I couldn't finish deleting just now. From now on I remember as usual."
  ),
  incognitoNotOn: copyText.default(
    'Incognito isn\'t on. Say "go incognito" to start it.'
  ),
  incognitoLapsed: copyText.default(
    "Incognito ended by itself a day after your last message in it, and everything from it is deleted."
  ),
  /** A window that ended by itself with files still going (finding 66's sibling): said, never "everything". */
  incognitoLapsedPending: copyText.default(
    "Incognito ended by itself a day after your last message in it, and everything from it is deleted except some files still being removed, which go within a day."
  ),
  /** A window that ended by itself with a code project not finished (39's sibling). */
  incognitoLapsedIncomplete: copyText.default(
    "Incognito ended by itself a day after your last message in it, and everything from it is deleted except a code project I couldn't finish deleting just now."
  ),
  incognitoInGroup: copyText.default(
    "Incognito works in our own chat, not in a group."
  ),
  incognitoOnHold: copyText.default(
    "A legal hold stops me deleting what was said in incognito right now, so it's kept as it was until the hold ends. Nothing from it was remembered."
  ),
  /** A hold that could not be read is never said as a hold (finding 120). */
  incognitoHoldUnread: copyText.default(
    "Incognito is off. I couldn't check just now whether a legal hold keeps what was said in it, so it's kept until I can, then deleted. Nothing from it was remembered."
  ),
  /**
   * A forget under counsel's hold (finding 44): what was remembered goes, and the record of what
   * was said stays until the hold ends, as the forget's own code keeps it.
   */
  forgetOnHold: copyText.default(
    "What I remembered about it is gone. A legal hold means the record of what was said is kept until the hold ends."
  ),
  /**
   * A file our app made in their own store, moved to its bin by a forget, where they can restore it
   * for 30 days (FGT8; F5 (a), 27 November): said word for word, by what it is
   * called now, with the store's name, so a forget never says it no longer opens.
   */
  forgetStoreBinned: copyText.default(
    "“{{title}}” is in your {{store}} bin now, since it held what you asked me to forget. You can restore it from there for 30 days."
  ),
  /** One the forget could not move to the bin just now: still there, with its link (FGT8). */
  forgetStoreKept: copyText.default(
    "“{{title}}” is still in your {{store}}, since I couldn't move it to the bin just now: {{link}} You can delete it there."
  ),
  /** One a legal hold keeps out of the bin, as it keeps the record (FGT8). */
  forgetStoreHeld: copyText.default(
    "“{{title}}” is still in your {{store}}: {{link}} A legal hold means I can't move it to the bin until the hold ends, and you can delete it there yourself."
  ),
  /** Their store's name in those lines, by whose it is (FGT8). */
  forgetStoreGoogle: copyText.default("Google Drive"),
  forgetStoreMicrosoft: copyText.default("OneDrive"),
  incognitoMessages: copyText.default("{{count}} messages"),
  incognitoSession: copyText.default("what the AI held of them"),
  incognitoMade: copyText.default("{{count}} files or pages"),
  incognitoSetUp: copyText.default("{{count}} things you set up"),
  incognitoWork: copyText.default("{{count}} jobs"),

  /**
   * "Don't keep my voice notes" and "delete my voice notes" (VO-07, decision RR14). A voice note
   * is heard and its words are the message, kept like any other; what these choose is the sound.
   */
  voiceNotKept: copyText.default(
    "Okay, from now on I'll listen to your voice notes and keep only the words, like any message. The audio isn't kept."
  ),
  voiceNotKeptDeleted: copyText.default(
    "Okay, from now on I'll listen to your voice notes and keep only the words, like any message. The audio isn't kept, and I deleted the {{count}} I had."
  ),
  voiceKeptAgain: copyText.default(
    "Okay, I'll keep the audio of your voice notes for {{days}} days again, so a code job can use it."
  ),
  voiceNeverKeptHere: copyText.default(
    "Okay. Here the audio of a voice note isn't kept anyway, only its words."
  ),
  voiceDeleted: copyText.default(
    'Deleted the {{count}} recordings I had kept, voice notes and videos. Their words stay with your messages, and "forget" and what removes those.'
  ),
  /**
   * The store refused some of them (finding 67). For "don't keep" the choice itself is saved; only
   * what was kept before could not all go yet.
   */
  voiceDeleteFailed: copyText.default(
    "I couldn't delete all your voice notes just now. Ask me again in a minute."
  ),
  voiceNoneKept: copyText.default(
    'I have no voice notes or videos of yours kept. Their words stay with your messages, and "forget" and what removes those.'
  ),
  /**
   * Said after the lines above only where the record linked a code job to a recording that went
   * (FGT3): one still running with it stopped, and, outside a legal hold, what the jobs made after
   * they had it went with it.
   */
  voiceJobsStopped: copyText.default(
    "The code work I had running with them stopped."
  ),
  voiceJobsCleared: copyText.default(
    "What my code work made from them went too."
  ),
  /** Some of that code work's copies or records could not all be reached just now (FGT3). */
  voiceJobsUnfinished: copyText.default(
    "Some of the code work that used them couldn't all be cleared just now."
  ),
});

export type RightsCopy = z.infer<typeof rightsCopySchema>;

/** How a channel is named to a person. It is copy, so nothing branches on it. */
const channelNames = {
  telegram: "Telegram",
  imessage: "iMessage",
  whatsapp: "WhatsApp",
  simulator: "the simulator",
  web: "the web",
} as const;

export function channelNameOf(channel: string): string {
  const named = Object.entries(channelNames).find(([key]) => key === channel);
  return named?.[1] ?? channel;
}

/**
 * Whose chat a one-time link belongs to, as anyone holding the link may see it: the channel and
 * the last four digits of the number, so someone sent another person's link can tell it is not
 * theirs, and nobody learns a number from it.
 */
export function maskedChatOf(input: {
  readonly channel: string;
  readonly phoneE164?: string | null | undefined;
}) {
  const digits = (input.phoneE164 ?? "").replaceAll(/\D/gu, "");
  const ending = digits.length >= 4 ? ` ending ${digits.slice(-4)}` : "";
  return `the ${channelNameOf(input.channel)} chat with the number${ending}`;
}
