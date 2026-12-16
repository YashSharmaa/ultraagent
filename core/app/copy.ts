/**
 * The Mini App's fixed words (wave 9, 9D; decisions AP1 to AP12): what the chat says when it hands
 * the app over, and every heading, button, empty state and refusal on its screens. A model writes
 * none of it, and wording changes here or in `copy.app` in the config, with a deploy, never with
 * `pnpm ctl set` (decisions G1 to G4). `{{name}}` is the product's own. Nothing here names a vendor:
 * a provider is named by `copy.connect.providers`.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const appCopySchema = z.strictObject({
  // In chat: `/app`, the `open_app` tool and the menu button.
  /** Beside the button that opens the app inside Telegram. */
  chatPrompt: copyText.default(
    "Here's your app: what's waiting on you, your board, pages, memory, connections and privacy."
  ),
  chatButton: copyText.default("Open"),
  /** Where the chat has no app of its own (iMessage): a one-time link, and a code from this chat. */
  chatLink: copyText.default(
    "Here's your app: {{url}}\nIt opens once and runs out in {{minutes}} minutes, and it asks for a code from this chat first."
  ),
  /** No address of ours opens on a phone (LK6), so no link that would not work. */
  noAddress: copyText.default(
    "The app needs a web address your phone can open, and I'm running without one right now. Everything in it works here in chat too: just ask."
  ),
  /** The market has the app off. Rule 4: nothing important lives only on a page. */
  off: copyText.default(
    "The app isn't available where you are yet. Everything in it works here in chat: just ask."
  ),
  /** The words on the chat's menu button, at most 64 characters (Telegram's own limit). */
  menuButton: copyText.default("App"),

  // The page itself.
  opening: copyText.default("Opening…"),
  /** Opened outside Telegram with no link, or with nothing to prove who opened it. */
  outside: copyText.default(
    "Open this from the menu button in your chat with {{name}}, or ask it for a link."
  ),
  /** A session past its 30 minutes, a spent link, or a market that turned the app off. */
  gone: copyText.default(
    "This has run out. Close it and open it again from your chat with {{name}}."
  ),
  refused: copyText.default(
    "This didn't open. Close it and open it again from your chat with {{name}}."
  ),
  codeHeading: copyText.default("One more step"),
  codeBody: copyText.default(
    "Send this code in your chat with {{name}}: {{code}}. It works for {{minutes}} minutes, and this page goes on by itself once it arrives."
  ),
  codeWarning: copyText.default(
    "If someone else sent you this link, or asks you for this code, don't send it. What opens here would be theirs to see."
  ),
  // Opened from a connect page's button with its code (SXSY4-3): Telegram's signed opening finishes
  // the connection, and the chat carries on with what they asked.
  finishing: copyText.default("Finishing…"),
  finished: copyText.default(
    "Done. You can close this: your chat with {{name}} carries on from here."
  ),
  /** Nothing waits for that code any more: it ran out, or a newer link took its place. */
  finishEnded: copyText.default(
    "That code isn't waiting any more. Ask {{name}} in your chat for a fresh link."
  ),
  /**
   * Anything else: the page they came from still has the code, with its warning, so this one shows
   * none of its own.
   */
  finishFailed: copyText.default(
    "That didn't finish it here. The page you came from has its code: send it in the chat the link came to."
  ),
  /** Under their name, once, from what is running (CX5): no countdown, no selling. */
  promise: copyText.default(
    "We never train AI on your data, and never sell it."
  ),
  hello: copyText.default("Hi {{who}}"),
  helloNobody: copyText.default("Your app"),
  market: copyText.default("Served in {{market}}"),
  back: copyText.default("Back"),
  close: copyText.default("Close"),
  retry: copyText.default("Try again"),
  failed: copyText.default("That didn't go through. Nothing changed."),
  busy: copyText.default("Something else changed it first. Look again."),
  done: copyText.default("Done."),
  loading: copyText.default("Loading…"),
  empty: copyText.default("Nothing here yet."),
  /** Each view's heading, and its line on the home screen. */
  views: z
    .strictObject({
      approvals: copyText.default("Waiting on you"),
      board: copyText.default("Your board"),
      live: copyText.default("Watch live"),
      pages: copyText.default("Pages"),
      memory: copyText.default("Memory"),
      connect: copyText.default("Connections"),
      privacy: copyText.default("Data and privacy"),
      activity: copyText.default("What I did"),
      help: copyText.default("What I can do"),
    })
    .prefault({}),
  counts: z
    .strictObject({
      approvals: copyText.default("{{count}} to answer"),
      board: copyText.default("{{count}} open"),
      live: copyText.default("{{count}} you can watch"),
      pages: copyText.default("{{count}} pages"),
      memory: copyText.default("{{count}} things remembered"),
      connect: copyText.default("{{count}} connected"),
      none: copyText.default("Nothing now"),
    })
    .prefault({}),

  // Approvals, with their full terms (rule 3: a button is a faster yes to exactly what it shows).
  approve: copyText.default("Yes, do it"),
  deny: copyText.default("No"),
  approvalAsked: copyText.default("Asked {{when}}"),
  approvalEnds: copyText.default("Runs out {{when}}"),
  approvalTool: copyText.default("What it does"),
  approvalJob: copyText.default("A job is asking"),
  approvalNone: copyText.default("Nothing is waiting on you."),
  approvalChanged: copyText.default(
    "This changed since you opened it, so nothing happened. Look at it again."
  ),
  approvalClosed: copyText.default(
    "This was already answered or ran out, so nothing happened."
  ),
  approvalApproved: copyText.default("Done: you said yes. I'm on it."),
  approvalDenied: copyText.default("Okay, I won't."),
  slots: z
    .strictObject({
      recipient: copyText.default("To"),
      payee: copyText.default("Paying"),
      amount: copyText.default("Amount"),
      url: copyText.default("Address"),
      date: copyText.default("When"),
      id: copyText.default("Which"),
      words: copyText.default("Words"),
    })
    .prefault({}),

  // The board's detail.
  errandPause: copyText.default("Pause"),
  errandResume: copyText.default("Resume"),
  errandCancel: copyText.default("Stop"),
  errandKeepGoing: copyText.default("Keep going"),
  errandSteps: copyText.default("Steps"),
  errandPicks: copyText.default("What it kept"),
  errandAsking: copyText.default("It's asking you"),
  errandNone: copyText.default("Nothing running or watched right now."),
  errandStopAsk: copyText.default("Stop {{what}}?"),
  states: z
    .strictObject({
      running: copyText.default("Running"),
      waiting: copyText.default("Waiting on you"),
      queued: copyText.default("Waiting its turn"),
      watching: copyText.default("Watching"),
      scheduled: copyText.default("Coming up"),
      paused: copyText.default("Paused"),
      done: copyText.default("Done"),
      failed: copyText.default("Didn't finish"),
      cancelled: copyText.default("Stopped"),
    })
    .prefault({}),

  // Watch live.
  watch: copyText.default("Watch live"),
  takeOver: copyText.default("Take over"),
  liveNone: copyText.default(
    "Nothing is running in a browser right now. When a job is, you can watch it here."
  ),
  liveOff: copyText.default("Watching isn't on where you are."),

  // Pages: the viewer and the editor.
  pageEdit: copyText.default("Edit"),
  pageSave: copyText.default("Save"),
  pageUndo: copyText.default("Undo"),
  pageSaved: copyText.default("Saved. The page and its link show this now."),
  pageUndone: copyText.default("Put back as it was."),
  pageShared: copyText.default("Shared"),
  pageEnds: copyText.default("Link works until {{when}}"),
  pageNone: copyText.default("No pages yet. Ask me to make one."),
  pageCantEdit: copyText.default("This page can't be changed here."),
  pageFields: z
    .strictObject({
      title: copyText.default("Title"),
      summary: copyText.default("Summary"),
      heading: copyText.default("Heading"),
      text: copyText.default("Text"),
      item: copyText.default("Item"),
      caption: copyText.default("Caption"),
    })
    .prefault({}),

  // Memory.
  memorySave: copyText.default("Save"),
  memoryDelete: copyText.default("Forget"),
  memoryDeleteAsk: copyText.default("Forget this?"),
  memorySaved: copyText.default("Saved."),
  memoryForgotten: copyText.default("Forgotten."),
  memoryHealth: copyText.default(
    "That reads as health information, which I keep only after a yes in chat. Nothing was saved."
  ),
  memoryNone: copyText.default("I don't remember anything about you yet."),
  memoryUntil: copyText.default("Until {{when}}"),
  memoryKinds: z
    .strictObject({
      said: copyText.default("You told me"),
      rule: copyText.default("A rule you set"),
      inferred: copyText.default("My guess"),
    })
    .prefault({}),

  // Connections: connectors with several accounts, channels and invites (CX6 to CX27).
  connectors: copyText.default("Accounts"),
  channels: copyText.default("Ways to reach me"),
  invites: copyText.default("Invites"),
  connect: copyText.default("Connect"),
  addAccount: copyText.default("Add account"),
  addAccountName: copyText.default("A short name for it, such as work"),
  reconnect: copyText.default("Reconnect"),
  disconnect: copyText.default("Disconnect and delete"),
  disconnectAsk: copyText.default(
    "Disconnect {{provider}}? I'll take back its access and delete what I kept of it."
  ),
  deleteImported: copyText.default("Delete what I kept"),
  deleteImportedAsk: copyText.default(
    "Delete what I kept from {{provider}}? It stays connected."
  ),
  connectOpened: copyText.default(
    "{{provider}} opened in your browser. When it shows a code, send it in our chat and you're connected."
  ),
  connectNoAddress: copyText.default(
    "Connecting needs a fixed web address, and I'm running without one right now."
  ),
  statusLines: z
    .strictObject({
      connected: copyText.default("Connected"),
      lapsed: copyText.default("Needs reconnecting"),
      none: copyText.default("Not connected"),
      notHere: copyText.default("Not available where you are yet"),
      key: copyText.default("Connects with a key, on its own page"),
    })
    .prefault({}),
  abilitiesLine: copyText.default("Allows: {{what}}"),
  lastUsed: copyText.default("Connected {{when}}"),
  /** CX15's data line, the same for every account: reads when asked, copies nothing in bulk. */
  dataLine: copyText.default(
    "Read when you ask. Nothing copied in bulk. Never used to train AI."
  ),
  /** CX27, while Google keeps the app in Testing. */
  weeklyLine: copyText.default(
    "Google asks us to reconnect weekly during the beta."
  ),
  channelHere: copyText.default("You're here"),
  channelLinked: copyText.default("Linked"),
  channelOff: copyText.default("Not available where you are yet"),
  channelOpen: copyText.default("Available. Ask me in chat to link it"),
  agentAddress: copyText.default("Write or forward mail to"),
  senders: copyText.default("Mail from these addresses is read: {{list}}"),
  copied: copyText.default("Copied"),
  copy: copyText.default("Copy"),
  invitesLeft: copyText.default("{{left}} of {{each}} invites left"),
  invitesHow: copyText.default(
    "Send /invite in our chat for a single-use link."
  ),
  invitesNone: copyText.default("Invites aren't open where you are."),
  inviteStates: z
    .strictObject({
      sent: copyText.default("Sent"),
      joined: copyText.default("Joined"),
      expired: copyText.default("Ran out"),
      revoked: copyText.default("Taken back"),
    })
    .prefault({}),

  // Data and privacy (CX28 to CX34), read from what is running, as `/trust` is (CX28).
  promisesHeading: copyText.default("What I promise"),
  promiseNoTraining: copyText.default(
    "No AI service I use may train on what you send."
  ),
  promiseWhere: copyText.default("What I keep is stored in {{where}}."),
  /** Where the deployment is not a hosted cell: the founders' own run (PT3). */
  promiseWhereOwnMachine: copyText.default(
    "What I keep is stored on a founder's own computer, in {{where}}, while I'm invite-only."
  ),
  promiseKept: copyText.default("{{what}}: {{kept}}"),
  heldHeading: copyText.default("What I hold"),
  deletions: copyText.default("Deletions"),
  steps: z
    .strictObject({
      requested: copyText.default("Asked for"),
      deletedHere: copyText.default("Deleted here"),
      held: copyText.default("Kept for now under a legal hold"),
      revoked: copyText.default("Access removed at {{provider}}"),
      notAtVendor: copyText.default(
        "Remove us yourself under your {{provider}} account's app permissions"
      ),
      revokeFailed: copyText.default(
        "{{provider}} didn't confirm it took our access back. Remove us there to be sure"
      ),
      backups: copyText.default("Out of backups by {{when}}"),
      pending: copyText.default("Under way"),
    })
    .prefault({}),
  exportButton: copyText.default("Download everything I hold"),
  exportSent: copyText.default("Your copy is on its way to our chat."),
  deleteAll: copyText.default("Delete everything"),
  deleteAllAsk: copyText.default(
    'This deletes everything I hold about you, and it can\'t be undone. Type "delete everything" to go ahead.'
  ),
  deleteAllWord: copyText.default("delete everything"),
  deleteAllStarted: copyText.default(
    "Deleting everything. I'll send the receipt to our chat."
  ),
  deleteAllWrongWord: copyText.default(
    'Type "delete everything" exactly, or close this.'
  ),
  receipt: copyText.default("Receipt"),
  /**
   * Keeping less, from the privacy screen (F41): the same asks the chat's door hears, run by the
   * same code, each told in their chat in its fixed words.
   */
  keepLessHeading: copyText.default("Keeping less"),
  voiceKeptNow: copyText.default(
    "Voice notes: I keep the sound only where a task needs it, and never for long."
  ),
  voiceDroppedNow: copyText.default(
    "Voice notes: I don't keep the sound, only the words."
  ),
  voiceDrop: copyText.default("Stop keeping my voice notes"),
  voiceKeep: copyText.default("Keep my voice notes again"),
  voiceDelete: copyText.default("Delete my voice notes"),
  incognitoOnNow: copyText.default(
    "Incognito is on in our chat: I'm keeping nothing from it."
  ),
  incognitoStart: copyText.default("Go incognito"),
  incognitoEnd: copyText.default("End incognito and delete it"),
  keepLessDone: copyText.default("Done. I've said what changed in our chat."),

  // Activity and help.
  activityNone: copyText.default("I haven't done anything for you yet."),
  approvalAnswers: z
    .strictObject({
      granted: copyText.default("you said yes"),
      denied: copyText.default("you said no"),
      expired: copyText.default("ran out"),
      asked: copyText.default("asked"),
    })
    .prefault({}),
  helpLine: copyText.default(
    "Ask me in chat for any of this. The app is only a bigger view of it."
  ),
});

export type AppCopy = z.infer<typeof appCopySchema>;
