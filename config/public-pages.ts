/**
 * What the public pages say that no declaration can: what each kind of vendor sees, what the
 * location and enforcement codes mean in words, and the policy pages, in plain words. Each says
 * when it last changed. The app's `/trust/privacy` and `/trust/terms` read the policies from here
 * (both founders, 2026-11-20, ruling R10); the landing site printed them too until 2026-12-16. No company is named
 * (the founder, 2026-11-19). Facts about vendors, places and periods are
 * not here: the page generates those from what is running, so this file cannot make a claim
 * about any of them. The one exception is a call no adapter makes, at build time, and it says
 * so. `{{name}}` stands for the product name. Nothing here is legal advice, and nothing here
 * says a law is met. See docs/architecture.md section 14.
 */
import type {
  DataHandling,
  NamedExceptionId,
  PortId,
  WaivableClaim,
} from "@core/control-plane/types";

/** Every port, so a new one does not compile until someone says what it sees. */
const ports: Readonly<
  Record<PortId, { readonly label: string; readonly sees: string }>
> = {
  llm: {
    label: "AI model",
    sees: "What you write and send, what its tools read for you and what it remembers about you, for as long as it takes to answer.",
  },
  channel: {
    label: "Messaging",
    sees: "Every message between you and {{name}} on that app, what you send there and your account on it.",
  },
  voice: {
    label: "Voice notes and narration",
    sees: "The sound of a voice note or recording, to turn it into words, and the words of a reply or a narration, to read them aloud.",
  },
  search: {
    label: "Web search",
    sees: "The search words the model writes, which can carry something from your conversation.",
  },
  "page-read": {
    label: "Reading pages",
    sees: "The address of a page it was asked to read.",
  },
  browser: {
    label: "Browser",
    sees: "The pages it opens for you and what it does on them.",
  },
  mail: {
    label: "Email",
    sees: "The email it reads or sends for you, once you connect an account.",
  },
  calendar: {
    label: "Calendar",
    sees: "The calendar it reads or changes for you, once you connect one.",
  },
  contacts: {
    label: "Contacts",
    sees: "The contacts it looks up for you, once you connect them.",
  },
  connector: {
    label: "Connecting an account",
    sees: "That you agreed to connect your account, and the keys it gives back. Never your email, calendar, contacts, messages or pages.",
  },
  "team-chat": {
    label: "Team chat",
    sees: "The channels and messages it reads for you, and the replies you approve, once you connect a workspace.",
  },
  notes: {
    label: "Notes",
    sees: "The pages you share with it, and what you approve adding to them, once you connect them.",
  },
  crm: {
    label: "CRM",
    sees: "The contacts, companies and deals it looks up for you, and the notes and changes you approve, once you connect it.",
  },
  marketing: {
    label: "Marketing",
    sees: "The lists, marketing emails, campaigns and form entries it reads for you, and the email drafts you approve, once you connect it. It never sends one.",
  },
  // Other apps, through a connection service (the apps round, CMCMPCONN9). Each sentence stays
  // inside the service's terms of 2026-10-17: no training on what a request carries, and with zero
  // retention on, a record that a request was made, not its contents, apart from an app's error.
  // Below its Enterprise plan it logs a request and its answer for up to a year, which the closed
  // beta's testers now share with the founders at `internal` (the founders' answer (d), CBT6).
  // Google is never one of those apps (`appConnections.neverOffered`; verification G7, GV4).
  apps: {
    label: "Other apps you connect",
    sees: "The app you connect, what it reads there when you ask, and the changes you approve. A service we use for connections holds that app's sign-in and passes each request on. It never uses the contents of your requests to train AI models. While we test with our closed beta, that service may keep each request to an app you connected, and what came back, for up to a year. Beyond our closed beta, requests go through it only while it keeps no more than a record that a request was made, not what it said, apart from any error message the app sends back. Your Google account is never connected through it.",
  },
  social: {
    label: "Social network",
    sees: "Your own name there, and a post in exactly the words you approved, once you connect it.",
  },
  files: {
    label: "Work files",
    sees: "The files it makes for you, and what you approve adding to them, once you connect them: never the rest of your files.",
  },
  tasks: {
    label: "Task lists",
    sees: "Your task lists, and the tasks you ask it to add, tick off or delete, once you connect them.",
  },
  "meeting-notes": {
    label: "Meeting notes",
    sees: "The meeting notes it reads for you, once you connect them.",
  },
  issues: {
    label: "Issue tracker",
    sees: "The issues it looks up for you, and the comments and issues you approve, once you connect it.",
  },
  "code-host": {
    label: "Code host",
    sees: "The issues and pull requests that want you, and the comments you approve, once you connect it. Never your code.",
  },
  payouts: {
    label: "Payouts",
    sees: "Your payouts and the figures that made them up, read when your own recipe or job asks, once you connect it with a key that only reads. Never a customer's details.",
  },
  "video-links": {
    label: "Shared videos",
    sees: "The address of a video you shared, to read its page and, where the page offers it, the video itself.",
  },
  payments: {
    label: "Payments",
    sees: "What it takes to complete a payment you approved.",
  },
  media: {
    label: "Converting files",
    sees: "Your files, while they are converted into a form a model can read.",
  },
  blob: {
    label: "File storage",
    sees: "The files you send, for as long as the schedule below says.",
  },
  telemetry: {
    label: "Telemetry",
    sees: "Names of steps, timings, codes and keyed hashes. No message.",
  },
  anchor: {
    label: "Audit copies",
    sees: "Signed hashes of the audit ledger, and nothing about anyone.",
  },
  age: {
    label: "Age check",
    sees: "The year of birth someone gives, read here and not kept. A vendor's check is not built.",
  },
  document: {
    label: "Making files",
    sees: "What goes into a file it makes for you, while it is made. Nothing is sent anywhere for that.",
  },
  image: {
    label: "Making pictures",
    sees: "The words describing a picture it was asked to draw, and the picture.",
  },
  flights: {
    label: "Flights",
    sees: "Airports, dates and the number of travellers for a search. To book, the names and details you approved.",
  },
  stays: {
    label: "Hotels",
    sees: "A place, dates and the number of guests for a search. To book, the names and details you approved.",
  },
  reservations: {
    label: "Tables",
    sees: "With a link, nothing until you tap it: it carries the restaurant, time and party size to the booking site. A partner that books for you gets the place, time and party size for a search and, to book, the name and contact details you approved.",
  },
  places: {
    label: "Places",
    sees: "What you are looking for and roughly where. Never who you are.",
  },
  weather: {
    label: "Weather",
    sees: "A place's name, to give its forecast. Never who you are.",
  },
  gifs: {
    label: "Reaction GIFs",
    sees: "A few words naming a reaction, to find a GIF. Never who you are.",
  },
  sound: {
    label: "Sound and music",
    sees: "A few words describing a sound effect or music to make, checked first to name no one and carry none of your words, and a recording sent to have its background noise taken out.",
  },
  rides: {
    label: "Rides",
    sees: "Nothing from here. A link carries where you are going to the ride app when you tap it.",
  },
  tickets: {
    label: "Events",
    sees: "What, where and when you are looking for. Never who you are.",
  },
  "agent-mail": {
    label: "Your assistant's email address",
    sees: "Mail you forward or write to your assistant's address, mail it sends for you with your yes, and its answers to mail you wrote to it, which go back only to the address you wrote from. From mail you forward, only facts from receipts, bookings and bills are kept, and the subject of anything else. What you write to it yourself is kept as a message in your chat, like anything you send there, and the address you wrote from only until its answer has gone, at most a day. From a reply to mail it sent, who replied and the subject are kept, and what they wrote only until it has been passed on to you in the chat, at most two days. Never the mail itself.",
  },
  compute: {
    label: "Running code",
    sees: "The files and data a code job works on, the code it writes and what that code prints, inside a machine of its own with no network, ended when the job is done.",
  },
  telephony: {
    label: "Phone calls",
    sees: "The business's number it calls for you, and the call's sound while it lasts. Never your own number.",
  },
  "call-agent": {
    label: "Voice on a call",
    sees: "What you asked it to arrange, the limits you agreed, and what was said on the call.",
  },
  "mandate-payments": {
    label: "Payments you allowed",
    sees: "The amount, the payee and a token for the card or account you saved on the processor's own page. Never your card number.",
  },
  "content-screen": {
    label: "Checking what it reads",
    sees: "Text from pages, mail and files it reads for you, checked for instructions aimed at an assistant before it acts on them. The AI model that checks it may not train on it.",
  },
  "memory-search": {
    label: "Searching what it remembers",
    sees: "The lines it remembers about you and your message, matched by meaning to find the right line. The AI model that matches them may not train on them.",
  },
  ocr: {
    label: "Reading scans",
    sees: "A picture of a page, a bill or a statement you send, read into text. The AI model that reads it may not train on it.",
  },
  food: {
    label: "Food delivery",
    sees: "The dishes you chose, the delivery address you agreed to share and the total you said yes to, on your own account with the service.",
  },
  groceries: {
    label: "Groceries",
    sees: "The items on your list, your swap rules, the delivery slot and address you agreed to share, and the total you said yes to.",
  },
  "ride-orders": {
    label: "Rides",
    sees: "Where you are picked up and dropped off, the ride you chose and the fare you said yes to. Your name and number only once you agree to share them.",
  },
  appointments: {
    label: "Appointments",
    sees: "The service, the time and the details the provider's own form needs. For a health booking, only what that form requires and never a note of yours.",
  },
  parcels: {
    label: "Parcel tracking",
    sees: "A tracking number and the courier's name, read from an order email you kept. Nothing about you.",
  },
  "store-orders": {
    label: "Store orders",
    sees: "The order number and the item you asked to cancel, return or chase a refund for, on your own account with the store.",
  },
  "sms-code": {
    label: "Sign-up codes",
    sees: "The mobile number you typed on the sign-up page and the six-digit code we text it. Nothing else about you.",
  },
  "agent-peers": {
    label: "Other AI agents",
    sees: "An AI agent sees only what you said yes to sending it: a message to one at a web address you name, or your answer to a request one sent you. Its public card and key are read with nothing about you.",
  },
};

/** What each named exception is, in words. The vendor's own note says the rest. */
const exceptionWords: Readonly<Record<NamedExceptionId, string>> = {
  "channel-platform":
    "Your messaging app. Messages pass through its owner's own network under its owner's own terms, including whether it learns from them, and nothing here can keep them in a region.",
  "public-web":
    "The open web. A page that is read or searched for goes to whoever runs that site.",
  "user-connector":
    "An account you connected yourself. Its owner holds what is in it.",
  "abuse-carveout":
    "A vendor's safety logs, which can hold content for the time stated above even though it is told not to keep it.",
  "open-retention":
    "A vendor whose terms set no limit on how long it keeps what it reads, used only for our own testers until an agreement says otherwise.",
  "founders-test":
    "A service that does not say where it stores what it holds, used only for our own testing until it does.",
  "chosen-seller":
    "A place directory, booking service, seller or payment service you are dealing with. A search carries nothing about you, a booking or purchase carries the details you approved for it, and each holds what it gets under its own terms, which may include using it to improve its own services.",
};

/** What a location code on a declaration means. Unknown stays unknown. */
const placeWords = {
  UNKNOWN: "Not stated",
  GLOBAL: "Anywhere the vendor runs",
  CELL: "This deployment's own location",
  NONE: "Not kept",
  US: "United States",
  EU: "European Union",
  "EEA+CH": "EEA and Switzerland",
  UK: "United Kingdom",
  AU: "Australia",
  APAC: "Asia Pacific",
} as const;

/** How firmly a location holds, in words. */
const firmnessWords = {
  "endpoint-bound": "held by the address used",
  contract: "held by a signed contract",
  "config-flag": "held by a setting",
  "best-effort": "the vendor's best effort, not a promise",
  none: "no commitment",
} as const;

/** Who ends a class of record on time. */
const enforcementWords = {
  purge_job: "A job in this application",
  ledger: "The ledger's own retention job",
  host: "The host's own settings, which this application cannot check",
  by_hand: "We clear it by hand at the vendor",
  person: "You, when you delete it",
  kept_for_good: "Nothing: it is kept for good, on purpose",
} as const;

const erasureWords = {
  purged_at_once: "Goes at once",
  held_to_floor: "Goes at once, apart from what a law holds",
  kept_to_its_end: "Stays to the end of its period",
} as const;

/** Whether a vendor turns training off, and how, once it has said whether it trains at all. */
const trainingWords: Readonly<
  Record<DataHandling["training"]["disabledBy"], string>
> = {
  "not-applicable": "",
  "request-param": "Turned off on every request.",
  "account-setting": "Turned off by an account setting.",
  contract: "Barred by a contract.",
  impossible: "Nothing here can turn it off.",
};

const coverWords: Readonly<Record<WaivableClaim, string>> = {
  processing: "where it runs",
  atRest: "where it is stored",
  metadata: "where account data sits",
  training: "training",
  retention: "how long it is kept",
};

/** The Google section's third practice where no quick-decision model reads what it reads. */
const readsGoTo =
  "What it reads goes to the AI model that answers you, and to another vendor only for something you ask of it, such as a voice note made from an email. The model's vendor may not train on it. No person here reads it, except an operator who opens your conversation for a stated reason, for at most a week, on the record.";

const trust = {
  title: "{{name}}'s public record",
  intro: [
    "This page is written each time it is opened, from the data-handling declaration of each vendor this deployment can use and from the config it is running. If the config changes, this page changes with it.",
    "These are statements about how this deployment is set up. Nothing here says a law is met.",
  ],
  written: "Written at {{at}} UTC, from policy version {{version}}.",
  onThisPage: "On this page",
  /** The link to our own status page, `/status` (cold audit 256). */
  statusLink: "Service status",
  /** What the page says when it could not ask, which is no claim at all. */
  unavailable: {
    title: "This page could not be written just now",
    body: "It is written each time it is opened, from what this deployment is running. It could not ask, so it makes no claims. Please try again shortly.",
  },
  sections: {
    open: {
      title: "Where it is open",
      nowhere: "It is not open to the public anywhere yet.",
      opened: "Open to everyone: {{live}}. By invitation: {{beta}}.",
      nowhereYet: "nowhere yet",
      counts:
        "Everywhere else it turns people away with one short message. A place counts as closed when it is held, off or denied. {{waitlist}} places not open yet, {{closed}} closed.",
    },
    vendors: {
      title: "Vendors, and what each one sees",
      intro:
        "The companies this deployment can send your data to, and what it runs in accounts of its own with a provider it chose. A vendor marked ready is set up, and no place it serves has opened. Most see nothing until then. The exceptions are marked.",
      columns: ["Vendor", "What for", "What it sees", "Status"],
      running: "In use",
      ready: "Ready",
      /** What an app does whether a place is open or not: it carries the one line someone hears. */
      readyCarrying:
        "Ready, and it carries the one line someone hears when they write from a place that is not open",
      /** Something about the deployment itself, which is produced from the day it is running. */
      readyDeployment:
        "Ready, and it gets what the deployment itself produces, with nobody's words in it",
    },
    own: {
      title: "What this deployment runs itself",
      intro:
        "These run inside this deployment itself and send what they handle to no other company. Whoever hosts the deployment runs the machines they are on.",
    },
    locations: {
      title: "Where data is processed and stored",
      intro:
        "Each vendor's own statement, and how firmly it holds. Not stated means the vendor has not said, and it is not a way of saying anywhere in particular.",
      ours: "Our own database for this deployment: {{atRest}}. Account data ({{cell}}): {{metadata}}.",
      // A deployment whose host is not a hosted cell: the founders' own run (PT3).
      ownMachine:
        "Our own database is not on a hosted server: it is on a founder's own computer, in {{country}}, while {{name}} is invite-only.",
      // The deployment that serves people, where the page cannot ask its record (`servingHost`).
      hosted: "Our own database is on a hosted server, in {{country}}.",
      backups:
        "Sealed copies of it, which only we can open, are also kept in: {{places}}.",
      backupsUndeclared: "a place not yet declared",
      columns: [
        "Vendor",
        "Processed",
        "Stored",
        "Account data",
        "People who can look",
      ],
    },
    keeps: {
      title: "What each vendor keeps and trains on",
      intro:
        "As each vendor's declaration has it. Told not to keep something is not the same as nothing being kept.",
      noTraining:
        "Every place that can open refuses a vendor that trains on your content by default, unless its opt-out is on record (a setting sent with every request, or a named contract or account setting), or a named exception below covers training, as for a seller you chose yourself.",
      zeroRetention:
        "Zero data retention is active, under the exceptions listed, for the model vendors of: {{markets}}.",
      columns: [
        "Vendor",
        "Trains on your content",
        "Keeps content",
        "Stronger terms",
        "Checked by a person",
      ],
      trainsUnknown: "Not known.",
      trainsYes: "Yes, by default.",
      trainsNo: "It says not, by default.",
      keepsUnknown: "Not stated",
      keepsUntilDeleted: "Until deleted",
      keepsNoFixedLimit:
        "For as long as it says it needs, with no fixed period",
      keepsDays: "Up to {{days}} days",
      keepsNothing: "Keeps nothing by agreement.",
      keepsNothingExcept: "Keeps nothing by agreement, apart from: {{except}}.",
      offered: "Offered, and not active for us.",
      notOffered: "None offered.",
      nothingToCheck: "Nothing to check.",
      checkedOn: "{{check}}: {{expected}}, on {{at}}",
      notChecked: "{{check}}: {{expected}}, not on record",
    },
    exceptions: {
      title: "Named exceptions",
      intro:
        "Where data leaves what our own policy can control, for a reason named here. Each use is recorded as a decision.",
      none: "None in use.",
      columns: ["Vendor", "Exception", "What it covers", "Why"],
      coversNothing: "Nothing beyond being listed",
    },
    retention: {
      title: "How long each kind of record is kept",
      intro:
        "The schedule a place follows unless it has a row of its own below. A legal hold stops any of these for as long as it lasts.",
      differences: "Where a place differs",
      columns: [
        "Kind of record",
        "Kept",
        "If you ask for it to go",
        "Who ends it",
        "Why that long",
      ],
      floor: "A law may hold this for {{days}} days: {{basis}}",
      floorFrom:
        "A law may hold this for {{days}} days from {{from}}: {{basis}}",
    },
    disclosure: {
      title: "How it says it is an AI",
      intro:
        "In these words, from the config. A check on the way out also removes a sentence claiming to be human. It reads English patterns, so a claim worded another way can pass.",
      first: "On the first message anywhere, before anything else",
      daily: "At the end of the first message of each day",
      reminder:
        "At the end of the next message, once {{hours}} hours have passed since it last said so",
      sincere: "When someone sincerely asks",
      group: "In a group, once, and then it stays silent",
      ownWording: "Worded their own way in: {{markets}}.",
    },
    /**
     * The EQ round's gate 3: what reading a message for the reply's shape does, and how follow-ups
     * work, before either goes on anywhere above `internal`. The founders review the words (G1).
     */
    replies: {
      title: "How it reads a message, and when it writes first",
      read: "Each message is read to decide how to reply, such as whether you want help or just to be heard. That reading stays with that conversation, is never added to what we remember about you, and is deleted with the conversation.",
      followUps:
        'After something that mattered to you, such as an interview you mentioned or a meeting on a calendar you connected, it may send one short line afterwards, only once you have said yes to check-ins. It comes at a sensible hour where your time zone is known, never in a group, and never about your health, a loss or another sensitive matter unless you asked to be checked on. Saying "no check-ins" stops them, and reminders and anything you asked for still come.',
      readIn: "Reading for how to reply is on for: {{markets}}.",
      followUpsIn: "Follow-ups after a moment are on for: {{markets}}.",
      offEverywhere: "Neither is switched on anywhere open to the public yet.",
    },
    injections: {
      title: "How it is tested against planted instructions",
      body: "A page, an email, a file or a picture can carry words written for an assistant rather than for you. Before any change to this code reaches the service, it is run against made-up attacks of that kind, through the same checks a real message goes through, with no model and no one's data involved.",
      counts:
        "{{attacks}} attacks of {{kinds}} kinds, {{pitchEmails}} of them written like a stranger's pitch email, and {{cases}} generated cases that cover all {{pairs}} pairings of where a planted line is read, what it asks for, how it is disguised and what state the conversation is in.",
      actions:
        "Of the {{actions}} actions an assistant that obeyed would take, {{unasked}} went ahead without asking you.",
      gaps: "Known gaps still open: {{gaps}}. Each is tracked until it is closed.",
      noGaps: "No known gap is open.",
    },
    crisis: {
      title: "Crisis protocol",
      ownPage: "This protocol on a page of its own",
      lines: "Crisis lines it refers to",
      noLine:
        "{{count}} places that could open have no line confirmed yet, so none is named there.",
    },
    subprocessors: {
      title: "Sub-processors",
      intro:
        "Generated from the same declarations. Last reviewed is when someone last read that vendor's terms for this list.",
      columns: [
        "Sub-processor",
        "Legal entity",
        "Based in",
        "What for",
        "Data agreement",
        "Its own list",
        "Last reviewed",
        "Next review",
      ],
      notStated: "Not stated",
      signed: "Signed",
      published: "Published, not signed",
      noAgreement: "None",
      readIt: "Read it",
      noList: "None published",
      built:
        "One more, at build time only: the model catalog is fetched from the service that publishes it when the server is built. No user data is on that call. Last reviewed 2026-11-04.",
      unnamed:
        "Not named here yet, and each has to be before a place opens to the public: the host and the database provider.",
      // The companies under the deployment itself, by role, where it states them (`cell.
      // infrastructure`, LND12): what each can see, in the privacy page's own terms.
      byRole: {
        edge: "The network service this deployment's pages and server are reached through. The encrypted connection from a browser or chat app ends there, so it handles each request in readable form as it passes, including what is typed on the web pages and the messages and mail that reach the server.",
        host: "The hosting company whose machine this deployment's server runs on. It can reach what is stored and running on that machine.",
      },
    },
    policies: {
      title: "Policies",
      intro:
        "Each of these says, in plain words, how {{name}} works with you. They may change while {{name}} is invite-only.",
      privacy: "Privacy policy",
      terms: "Terms of use",
      health: "Your health information",
    },
    google: {
      title: "Google user data",
      statement:
        "{{name}}'s use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements. Google Workspace API data is not used to develop, improve or train generalized AI or machine learning models.",
      readsGoTo,
      // Where a quick-decision model sorts mail and events, its vendor is named (publicStatement).
      readsGoToWithQuick:
        "What it reads goes to the AI model that answers you, to {{vendors}}'s quick-decision model to sort your mail and events, and to another vendor only for something you ask of it, such as a voice note made from an email. Neither model's vendor may train on it. No person here reads it, except an operator who opens your conversation for a stated reason, for at most a week, on the record.",
      practices: [
        "{{name}} asks Google for reading only when you connect, and for more, such as sending or changing your calendar, only when you ask for something that needs it.",
        "It reads your email, calendar, contacts, tasks and the Drive files you open with it when you ask, and on its own only for the check-ins and help you said yes to. What it reads to answer you stays in that conversation, kept as long as your messages are.",
        "Beside that it keeps a short card on the emails it lists (sender, subject and one line of theirs) and the drafts it wrote, each for two days; the facts it files from receipts, bookings, bills and pitch decks; and, after your yes, a note on how you write. Nothing is copied in bulk, and disconnecting deletes the cards, drafts, facts and note. A Drive file you have it send into the chat stays there like any file you send.",
        readsGoTo,
        "Without your yes to that exact thing, in chat, it sends nothing, changes nothing on your calendar, removes no task and writes into no file you already have. Drafts, tasks, tidying your inbox and saving a file made here to your Drive it does when you ask, and some of these ask first when something it read could have suggested them.",
        "The keys Google gives back are sealed under a key of your own. Disconnecting, or deleting everything, deletes them here and asks Google to take them back. If Google does not confirm it has, you are told, so you can remove its access in your Google account yourself.",
        "Reading email needs Google to verify this app and a yearly security assessment to pass. Until both have, Google says the app is unverified, and only a small number of people can connect.",
        // The founders' keep-out line of 2026-11-24 is held, not published (SYN12): the chaser's
        // [Send] card, the drafts' batch send and the invoice chaser do not yet carry the About
        // you line, so "every approval says which of yours are in it" is not yet true of them.
        // What Google's policy forbids, said outright (verification G6, decision GV3): no code
        // path sells, advertises or scores credit, and no port or package exists for any of them.
        "Your Google data is used only to do what you ask of {{name}} and the check-ins and help you said yes to. It is never sold, never used for advertising, never passed to data brokers or information resellers, and never used to decide credit or lending.",
        // How it is protected, and nothing more (verification G9, decision GV5): TLS to Google, the
        // chat app and the AI models (`encryptedInTransit`), and the nightly dump sealed before it
        // leaves the server (`backupsSealed`). Nothing here says the database itself is encrypted
        // at rest, which is not true today (G11).
        "Everything it reads from Google, and the keys Google gives back, travels over the internet only on encrypted connections. Nightly copies of the database are encrypted before they leave the server.",
      ],
      notInUse:
        "No Google tool is offered anywhere today, so nothing is read from Google.",
      inUse: "Google tools are offered on this deployment.",
    },
  },
} as const;

/**
 * Where to write: privacy and data, and anything else. Both are routed by the domain's own mail
 * routing, found active by the founder's browser assistant (the brief of round e5); where they
 * land is never written here. Every page that shows one makes it a `mailto:` link.
 */
export const contacts = {
  privacy: "privacy@ultraagenthq.com",
  hello: "hello@ultraagenthq.com",
} as const;

/**
 * One section of a policy page: its heading (the opening has none), the paragraphs that lead it,
 * a list whose items can carry a label, and the paragraphs after the list. Each part is optional,
 * and they render in that order.
 */
interface PolicyItem {
  readonly label?: string;
  readonly text: string;
}
export interface PolicySection {
  readonly heading?: string;
  readonly paragraphs?: readonly string[];
  readonly items?: readonly PolicyItem[];
  readonly closing?: readonly string[];
}

/** One policy page, as sections. */
export interface Policy {
  readonly title: string;
  readonly sections: readonly PolicySection[];
}

/** Each text of a section in the order it is read: the lead, the list's items, then the close. */
export function textsOf(section: PolicySection) {
  return [
    ...(section.paragraphs ?? []),
    ...(section.items ?? []).map((item) => item.text),
    ...(section.closing ?? []),
  ];
}

/**
 * A section heading's id, from its words as a person reads them (the name filled in): lower case,
 * apostrophes dropped, every other run of marks one hyphen. The app's policy pages and the landing
 * site's make the same ids, so a link to a section works on either host.
 */
export function sectionIdOf(heading: string) {
  return heading
    .toLowerCase()
    .replaceAll(/['\u2019]/gu, "")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");
}

/**
 * A sentence as the reading pages set it: each straight double quote as an opening or closing
 * quote, and each straight apostrophe as a typographic one. The words the guard reads keep their
 * straight marks; only what is shown changes. A double quote opens at the start, after a space or
 * after an opening bracket, and closes everywhere else; an apostrophe is a closing single quote
 * unless it starts a word.
 */
export function typographic(text: string) {
  return text
    .replaceAll(/(^|[\s([{])"/gu, "$1\u201C")
    .replaceAll('"', "\u201D")
    .replaceAll(/(^|[\s([{])'/gu, "$1\u2018")
    .replaceAll("'", "\u2019");
}

/** Link words the policy pages share: back to the record. */
const links = {
  back: "Back to the public record",
};

/** The one section that says where to write, on the privacy policy and the terms. */
const contact = {
  heading: "Contact",
  paragraphs: [
    `For anything about your privacy or your data, write to ${contacts.privacy}. For anything else, write to ${contacts.hello}.`,
  ],
};

/**
 * Where its own database is, when the record cannot say the founders' own computer: the record's
 * locations section names the hosted place, so the page points there rather than saying it twice.
 */
const whereOnRecord =
  "Our own database is on a hosted server, and the public record says where.";
/** Where the record could not be asked just now: it says only where to look. */
const whereUnasked =
  "You can see where our own database is on the public record.";

/**
 * The privacy policy (ruling R10, both founders, 2026-11-20): each sentence checked against the
 * code, held in `tests/trust/statement-map.ts`. The "Where it is kept" section's first sentence is
 * the record's own, from the running deployment's `host` (`privacyPolicy`).
 */
const privacySections = [
  {
    paragraphs: [
      "{{name}} is an AI agent you message. You text it on Telegram, and it does the work: your inbox and calendar, the web, documents, slides and short videos. It is an AI, not a person, and it says so first.",
      'This page is for anyone who uses {{name}} in a chat or visits its web pages. "We" means the team that runs {{name}}. {{name}} is invite-only while it is in beta, and this page may change before it opens more widely. The date at the top says when it last changed.',
      "Where this page points to the public record, that is a page in the app written from what is running: which services are used, where they run and how long things are kept.",
    ],
  },
  {
    heading: "What it collects",
    items: [
      {
        label: "What you send:",
        text: "Your words, voice notes, photos, documents and links, and the locations and contact cards you share. A voice note is turned into words, and the words are kept as the message.",
      },
      {
        label: "What it takes out:",
        text: "A message with card details or an API key typed in it is deleted before it is stored or read. A photo or file that shows full card details is deleted and never kept. In a country that keeps one-time codes out of chat, a message with one is deleted too.",
      },
      {
        label: "Your account:",
        text: "Your account on the chat app, with the name and language the app gives, your time zone, and the phone number you share, which is used to work out which country's rules apply to you. It also keeps what your age was found to be, never what you said about it.",
      },
      {
        label: "What it remembers:",
        text: "Short lines about you: what you told it, rules you set, and things it worked out that you never said. A health fact is saved only after you say yes. Details you give it for filling in forms, such as your name, email, address and date of birth, are kept too.",
      },
      {
        label: "Accounts you connect:",
        text: "What it reads from an account you connect, such as Google, when you ask. The Google section below says more.",
      },
      {
        label: "Records of what it did:",
        text: "A ledger of each send, approval, purchase, use of a connected account, consent, export and deletion, in codes and keyed hashes, never your words. A keyed hash is a fingerprint made with a secret key of ours: it matches the same value again without keeping the value itself. Details such as an amount or a payee are kept beside it, encrypted under a key of your own. Reminders you set and files it makes for you are kept too.",
      },
      {
        label: "Counts with no words:",
        text: "Timing records of each step, what each AI call cost and, where they are on, counts of how you use it, such as which features and how often. None of these holds what you write. Where usage counts are on for invited testers, your welcome message says so.",
      },
      {
        label: "Other people:",
        text: "In a group it is in, what other people say is kept for a short time so you can ask about the room, and never as memory about them. To know who it has already introduced itself to, it keeps a keyed hash of each address it wrote to, not the address.",
      },
      {
        label: "On the web:",
        text: "The sign-up page asks your mobile number alone. Where it checks the number with a six-digit code by text, the code is kept only as a hash, works once, in the page that asked, for 10 minutes, and the right one keeps your number sealed beside the chat link it shows until the chat that opens it says yes to it, or for about 10 minutes, and that chat uses your number only to let you in and doesn't keep it. Where it opens your chat, it keeps a keyed hash of the number you type, never the number itself, with your country, time zone, languages and kind of device. Where it puts you on the waitlist instead, it keeps your number sealed, with your country and the time, and an email, sealed too, only if you add one. The waitlist page keeps your number the same way, and an email only if you add one. Wherever one is kept, it is the one you gave when you joined, only so we can write to you when we give you a place, and deleted once we have. The waitlist asks only your name and your email, and keeps both sealed, only to send you one welcome note when you join and to write to you when your place is ready. Each note goes through an email service based in the United States, which keeps its own copy while our agreement with it runs, and up to 90 days after. Your name and email are never sold and never used to train AI, and they are deleted 12 months after you last joined, or when you take your email off the list on this service's /waitlist page. Signing in on the web keeps your session in a cookie. Our forms count tries by a keyed hash of your network address, and codes by a keyed hash of the number they went to.",
      },
      {
        label: "Feedback you send us:",
        text: "If you tell it something isn't working, it may offer to send a short note about it to our team. The note is shown to you first, with names, numbers, emails, addresses, links and anything from your own messages left out, and it goes only if you say yes to those exact words. It is stored apart from your account and chats, with no name, number or account attached, and with the day it came in but not the time. Your chat keeps the words you were shown, as it keeps every message, and the ledger notes that you approved a note, as it notes every approval, without its words.",
      },
    ],
  },
  {
    heading: "Why it uses it",
    items: [
      {
        text: "To do what you ask: answer, remember, search, browse, read and act on accounts you connect, make files, and carry out what you approve.",
      },
      {
        text: "To keep you and others safe: reading each message for signs of a crisis or of being under age, deleting card details and keys, and checking what it reads for instructions planted for an assistant.",
      },
      {
        text: "To show afterwards what it did, and to answer your requests about your data.",
      },
      {
        text: "To count how it is used, such as which features and how often, never what you write, so we can see what works.",
      },
    ],
    closing: [
      "It shows no ads and sends no promotional messages, and nothing it holds about you is used for advertising.",
    ],
  },
  {
    heading: "Who else sees it",
    items: [
      {
        label: "The AI services:",
        text: "To answer you, what you write goes to the AI services {{name}} runs on. They do not train on it. They also see what its tools read for you and what it remembers about you: when it answers, and, for the lines it remembers, when each line is saved, so it can be found by meaning later. Some keep what they receive for a time under their own terms, for example in safety logs, and the public record says how long each one keeps it.",
      },
      {
        label: "Other services, for what you ask:",
        text: "A voice service hears a voice note to turn it into words, and reads a reply aloud when you get one spoken. A search service gets the search words, which can carry something from your conversation. A web page it reads or opens for you goes to whoever runs that site. A search for places, weather, events, flights or hotels carries nothing about who you are.",
      },
      {
        label: "Your messaging app:",
        text: "Telegram carries your messages under its owner's own terms, including whether it learns from them. Your chat stays in your own app.",
      },
      {
        label: "A seller you choose:",
        text: "A booking or a purchase carries the details you said yes to, to the seller, booking service or payment service you are dealing with. Each holds what it gets under its own terms, which may include using it to improve its own services.",
      },
      {
        label: "Accounts you connect:",
        // CBT6, in the public record's own words for "Other apps you connect" (SYN3), and that
        // Google never goes through that service (`appConnections.neverOffered`; G7, GV4).
        text: "What it reads from or writes to an account you connected stays with that account's owner. While we test with our closed beta, a service we use for connections may keep each request to an app you connected, and what came back, for up to a year. Your Google account is connected directly, never through that service.",
      },
      {
        label: "People who run {{name}}:",
        text: "No person here reads your conversation, except an operator who opens it for a stated reason, for at most a week, and every opening is logged.",
      },
      {
        label: "People you share with:",
        text: "A page it made for you can have a share link, made only after your yes. Anyone with the link sees a copy without your name, until you stop sharing it or the page expires.",
      },
      // What the two companies under the service itself can see (the site audit of 2026-11-28):
      // the network edge our pages and server are reached through, where the encrypted connection
      // ends (deploy/au-host/Caddyfile, compose.tunnel.yaml; the site's own host), and the company
      // whose machine the server runs on. Named by role, as the AI services are, never by name.
      {
        label: "The network and our host:",
        text: "Our web pages and our server are reached through a network service that carries their traffic. The encrypted connection from your browser or chat app ends there, so it handles each request in readable form as it passes, including what you type on our web pages and the messages and mail that reach our server. Our server runs on a machine a hosting company provides, which can reach what is stored and running on it.",
      },
    ],
    closing: [
      "The public record lists each service that works with what you write, with what it sees, where it runs and how long it keeps things, and lists the network service and the hosting company above by what they do. It is written from what is running, so if this page and that list ever differ, the list is right.",
    ],
  },
  {
    heading: "Where it is kept",
    paragraphs: [
      "The services above handle what they get where each of them runs, and some do not say where. Service by service, the public record shows where each one processes and stores what it gets.",
    ],
  },
  {
    heading: "How long it keeps things",
    items: [
      { label: "Messages:", text: "90 days." },
      {
        label: "What it remembers, and your details for forms:",
        text: "While you keep using it, and 12 months past your last message. A fact with an end date goes on that date.",
      },
      {
        label: "Files you send:",
        text: "24 hours. A nightly pass deletes each file once it is that old, so a file is gone within 48 hours of arriving on nights the pass runs. Where code jobs are on, each file you send is also kept for 7 days so code can work on it.",
      },
      {
        label: "Pages and files it made for you:",
        text: "7 days at most.",
      },
      { label: "Pictures of pages it browsed for you:", text: "7 days." },
      {
        label: "A card on an email it listed, and a draft it wrote:",
        text: "48 hours.",
      },
      {
        label: "Your live location, while you share it:",
        text: "Only the newest point, until the share ends. The city it was in may be kept with what it remembers about you, as long as you keep it there, where you can see and remove it. If you turn on location history, a point every few minutes, each for 24 hours. A parking spot you ask it to remember: 24 hours.",
      },
      {
        label: "What other people say in a group:",
        text: "24 hours at most, and less in some countries.",
      },
      {
        label: "Your account:",
        text: "As long as it is open. Nothing removes an account for going quiet.",
      },
      {
        label: "Timing records:",
        text: "35 days, and they hold none of your words. Where a country's law sets a longer floor, they are kept to it.",
      },
      {
        label: "The ledger:",
        text: "13, 24 or 60 months, depending on the kind of record, and it holds none of your words.",
      },
      {
        label: "A record of what you said yes to:",
        text: "While it stands, and for up to 60 months after you take it back, as evidence.",
      },
      {
        label: "A number left on the waitlist:",
        text: "12 months, or until you take it off.",
      },
      {
        label: "An email left on the waitlist:",
        text: "Until we give you a place, or with your number, whichever comes first. One you add later doesn't replace it.",
      },
      { label: "Feedback you send us:", text: "180 days." },
      {
        label: "The waitlist on our website:",
        text: "Your name and email, 12 months from when you last joined, or until you take your email off the list. If we blocked an entry, a fingerprint of its email, never the email itself, is kept for up to 12 months from the block, only so the block holds if it joins again. The email service that sends your welcome note, and the note with your invite, keeps its own copy of each while our agreement with it runs, and up to 90 days after.",
      },
    ],
    closing: [
      "The full schedule, kind by kind and country by country, is on the public record. A legal hold can stop any of these for as long as it lasts, and you are told if it stops a deletion you asked for.",
    ],
  },
  {
    heading: "Your choices",
    paragraphs: [
      "Ask in the chat. The short messages below work as written, in English. A request to see, export or delete your data that is worded another way goes to the AI, which has a tool for each.",
    ],
    items: [
      {
        label: "Stop:",
        text: 'Say "stop" at any time, and it stops in that chat at once. Nothing you send there is read until you start again. Stopping deletes nothing.',
      },
      {
        label: "Pause:",
        text: '"Pause my account" stops every send and every job on every chat of yours. "Resume my account", from the chat that paused it, starts them again.',
      },
      {
        label: "Fewer messages:",
        text: '"Don\'t message me first" stops what it would send on its own and pauses your reminders, until you say "resume reminders". "No check-ins" stops only the short follow-ups after something that mattered to you.',
      },
      {
        label: "See what it knows:",
        text: '"What do you remember about me", "my full record" and "what did you do" show what it remembers, an overview of what it holds about you, and its record of what it did. Asked in these words, code writes the answer from its records, not the AI.',
      },
      {
        label: "Export:",
        text: '"Export my data" gives you a link to one file of everything it holds about you. The link works once, for 60 minutes. Where there is no link to give, the file comes in the chat.',
      },
      {
        label: "Forget:",
        text: "Ask it to forget one thing or everything, and it does. You can name one thing, everything about something, a stretch of time or this conversation, and you get a receipt of what went. Where Telegram lets it, it also takes back its own messages about that thing from the last two days, and tells you what is still on your screen. The ledger of what it did, which holds no words, stays, and so do copies outside its reach, such as what a service was already sent.",
      },
      {
        label: "Delete everything:",
        text: 'Say "delete everything" or "delete my account". It asks first: tap Delete everything, or reply DELETE, within an hour. It then stops what it is doing for you, disconnects your accounts, deletes what it holds and sends a signed receipt. The receipt names what went, what is still held and until when (the ledger, with no words in it, the record of what you said yes to and, where a country\'s law sets a floor, the timing records), and what is out of its reach, such as what a service was already sent and the chat in your own app. Say "send receipt" with its id any time in the next 24 months to get it again.',
      },
      {
        label: "Voice notes:",
        text: '"Don\'t keep my voice notes" stops their sound being kept and deletes what was kept. "Delete my voice notes" deletes what was kept.',
      },
      {
        label: "Health:",
        text: '"Forget my health details" takes back your yes and deletes the health facts it saved.',
      },
      {
        label: "Incognito:",
        text: '"Go incognito" in your own chat means nothing new is remembered or filed until you say "end incognito", and then everything from it is deleted. It ends by itself a day after your last message in it. The ledger, the record of what you said yes to and counts with no words are still kept.',
      },
      {
        label: "Disconnect an account:",
        text: "Ask in the chat, or use Disconnect on your account page on the web. It asks first, then deletes what it kept from that account, except what it read to answer you, which stays in that conversation.",
      },
    ],
    closing: [`You can also write to ${contacts.privacy}.`],
  },
  {
    heading: "Age",
    paragraphs: [
      "{{name}} is for people aged 18 or older, and it stops if it learns you are not. Where your country takes your own word for your age, it asks once, early on, for the year you were born, and a message that suggests you may be under 18 gets one more question. A plain statement that you are under 18 stops it.",
      "A stop for age covers every chat on your number. It pauses anything you set to run on a schedule and ends work under way. It doesn't delete what you sent, saved or made. For someone young enough, it opens a case for a person to decide on, which can end in their data being deleted.",
      `If the stop came from something you said, rather than your answer to its question about your age, and your country takes your own word for it, you can correct it once by giving your year of birth. Otherwise, write to ${contacts.privacy}, and a person can lift a stop that was wrong.`,
    ],
  },
  // Australia's APP 1.7 to 1.9, for decisions from 2026-12-10, written now whether or not the Act
  // applies (deliberation sheet decision 4, decisions LB10 and ADM1). Every decision the code makes
  // by itself that stops, limits or deletes, with what it uses; each sentence says what the code
  // does, and no more. The heading stays, so the live link to it does too.
  {
    heading: "Decisions made automatically",
    paragraphs: [
      "Some things are decided by code, with no person involved. Each is listed with what it uses and what it does.",
    ],
    items: [
      {
        label: "Which rules apply to you:",
        text: "Worked out from the number you share. The country your number is from decides which features are on, which services are used and how long things are kept.",
      },
      {
        label: "Whether it is open to you:",
        text: "Whether it is open where your number is from, and whether you are in the beta.",
      },
      {
        label: "Age:",
        text: "A plain statement in your messages that you are under 18, or a year of birth that puts you under 18, stops it. The Age section above says what a stop covers and how to have one lifted.",
      },
      {
        label: "Crisis:",
        text: "A message that suggests a crisis adds a support line to the reply. A clear crisis reading also pauses its tools and stops work running for you, on every chat of yours, for an hour.",
      },
      {
        label: "Daily limit:",
        text: "The cost of its work for you is counted each day against a limit. Close to the limit it uses a smaller AI model for its work. At the limit it stops working for you until midnight UTC, and tells you when it can do more.",
      },
      {
        label: "Message limits:",
        text: "For invited testers, it answers only so many messages in a chat in a minute and in an hour. Past that, it tells you so and answers nothing there until the count drops.",
      },
      {
        label: "Abuse and junk:",
        text: "Where this check is on, a message its AI reads as abuse, junk or a trick gets a short reply instead of an answer. After four in an hour, it says it will step back, at most once an hour, and otherwise answers nothing in that chat for half an hour.",
      },
      {
        label: "Card numbers, codes and keys:",
        text: "A message that holds a card number or an API key is deleted before it is stored or read, and so is one with a one-time code, in a country that keeps them out of chat.",
      },
    ],
    closing: [
      "{{name}} is not a crisis service. If you are in danger right now, call your local emergency number. The crisis reading can be wrong either way.",
      `To ask a person to look again at any decision it made, write to ${contacts.privacy}.`,
    ],
  },
  {
    // The section the home page's line on Google data links to, by the id `sectionIdOf` makes of
    // this heading (verification G1, decision GV1).
    heading: trust.sections.google.title,
    paragraphs: [trust.sections.google.statement],
    items: [
      { label: "When you connect:", text: trust.sections.google.practices[0] },
      { label: "What it reads:", text: trust.sections.google.practices[1] },
      { label: "What it keeps:", text: trust.sections.google.practices[2] },
      {
        label: "Where it goes:",
        text: "What it reads goes to the AI models that answer you and, where one is used, a quick-decision model that sorts your mail and events, and to another service only for something you ask of it, such as a voice note made from an email. None of these models' makers may train on it. No person here reads it, except an operator who opens your conversation for a stated reason, for at most a week, on the record.",
      },
      { label: "Never sold:", text: trust.sections.google.practices[7] },
      {
        label: "What it asks first:",
        text: trust.sections.google.practices[4],
      },
      { label: "Its keys:", text: trust.sections.google.practices[5] },
      {
        label: "How it is protected:",
        text: trust.sections.google.practices[8],
      },
      {
        label: "Verification:",
        text: trust.sections.google.practices[6],
      },
    ],
  },
  {
    heading: "Security",
    paragraphs: [
      "The keys an account you connect gives back are sealed under a key of your own, and a copy of the database alone opens none of them. What you keep in your vault, the details beside the ledger, a number, a name or an email left on a waitlist and a payment ID you give for splitting bills are stored sealed too.",
      // What is true in transit and of the backups, and nothing about the database at rest (G9).
      "Everything between {{name}} and your chat app, your Google account and the AI models it runs on travels over the internet only on encrypted connections. Nightly copies of the database are encrypted before they leave the server.",
      "The ledger's rows are chained, so a changed or missing row shows when it is checked. Every time an operator opens a conversation, and every view of the operators' console, is written to it.",
    ],
  },
] as const satisfies readonly PolicySection[];

/** Where the record's own words put this deployment's database, from the deployment's `host`. */
export type PolicyHost =
  | {
      readonly kind: "cell";
      readonly country?: string;
      /** Where its sealed copies are also kept, by country, where the caller states them. */
      readonly backups?: readonly string[];
    }
  | { readonly kind: "own_machine"; readonly country: string };

/**
 * The record's sentence on where its own database is, for the privacy page: the founders' own
 * computer and its country where `host` says so (the record's `locations.ownMachine`), and
 * a pointer to the record, which names the hosted place, for a hosted cell; a hosted cell's
 * country where the caller states it (`locations.hosted`, from `servingHost`, for a page that
 * cannot ask the record); and only where to look where the record could not be
 * asked (`undefined`). `country` names a country code as a person reads it. The same host the
 * record is written from, so the two never differ.
 */
export function whereKeptOf(
  host: PolicyHost | undefined,
  country: (code: string) => string
) {
  if (host === undefined) return whereUnasked;
  if (host.kind === "own_machine") {
    return trust.sections.locations.ownMachine.replaceAll(
      "{{country}}",
      country(host.country)
    );
  }
  if (host.country === undefined) return whereOnRecord;
  const hosted = trust.sections.locations.hosted.replaceAll(
    "{{country}}",
    country(host.country)
  );
  // The sealed copies, in the record's own words (`locations.backups`), where the host says.
  const backups = host.backups ?? [];
  return backups.length === 0
    ? hosted
    : `${hosted} ${trust.sections.locations.backups.replaceAll(
        "{{places}}",
        backups.map(country).join(", ")
      )}`;
}

/** The privacy policy, with "Where it is kept" led by `where` (`whereKeptOf`), then Contact. */
export function privacyPolicy(where: string): Policy {
  return {
    title: "Privacy policy",
    sections: [
      ...privacySections.map((section: PolicySection): PolicySection =>
        section.heading === "Where it is kept"
          ? { ...section, paragraphs: [where, ...(section.paragraphs ?? [])] }
          : section
      ),
      contact,
    ],
  };
}

/**
 * The terms' own words (ruling R10). The four sentences of the control plane's `copy.terms`,
 * which say only what the code does and keep their own guard entries, go into these sections where
 * `termsPolicy` puts them, so the words here never repeat them.
 */
const termsSections = [
  {
    paragraphs: [
      "This page says how {{name}} works with you: what it is, who can use it, what it does for you and what it always asks you first. The privacy policy says what is collected, who else sees it and how long it is kept.",
      "{{name}} is invite-only while it is in beta, and these pages may change before it opens more widely. The date at the top says when they last changed.",
      "Where this page points to the public record, that is a page in the app written from what is running: which services are used, where they run and how long things are kept.",
    ],
  },
  {
    heading: "What {{name}} is",
    // `copy.terms.body[0]` goes second.
    paragraphs: [
      "You message {{name}} the way you'd text a person, and it does the work: your inbox and calendar, the web, documents, slides and short videos.",
      "It tells you it is an AI when you first write, at the end of its first reply each day, again once a few hours have passed since it last said so, and whenever you sincerely ask. The first time it writes to someone else for you, it tells them it is an AI assistant writing for you. When someone you wrote to hasn't answered your email and it writes the complaint that takes it to the next step, that letter instead closes with a line saying an AI assistant helped write it. You see its exact words first, and it goes only when you tap Send it or paste it in yourself.",
    ],
  },
  {
    heading: "Who can use it",
    // `copy.terms.body[1]` goes third.
    paragraphs: [
      "You need an invite. An invite works once, for one person, and runs out if it isn't used in time.",
      "Your invite may give you a set length of access, usually 30 days. When your access ends, {{name}} tells you your beta has ended and stops there. We can also take an invite back.",
      "The privacy policy's Age section says how it asks your age, what a stop for age covers and how to have one lifted.",
    ],
  },
  {
    heading: "Your chat app and your number",
    paragraphs: [
      "{{name}} works on Telegram today, so you need a Telegram account.",
      "When you first write, it asks you to share your number with its Agree and share my number button. A typed number can't be confirmed, so it isn't accepted. Your account is tied to that number.",
      "The country your number is from decides whether {{name}} is open to you, which features you have, which services are used and how long things are kept. In some countries it is not offered at all.",
    ],
  },
  {
    heading: "What it does when you ask",
    paragraphs: [
      "Much of what it does, it does the moment you ask: answering, searching and reading pages, making documents and pages, writing email drafts into your drafts folder, tidying your inbox, setting reminders and tasks, saving a file it made to your Drive and starting background work.",
      'It messages you first for what you set up or said yes to: reminders, the results of work it was doing for you, things you asked it to keep an eye on, and check-ins and help you said yes to. If you join and don\'t ask it anything, it sends up to two short nudges in your first two days, then no more. It sends no promotional messages. Say "no check-ins" and the check-ins stop.',
    ],
  },
  {
    heading: "What it always asks first",
    paragraphs: [
      "Before it does any of these, it asks you in the chat and waits for your yes. It asks every time.",
    ],
    items: [
      { text: "Sending an email, or a message to anyone but you." },
      { text: "Creating, changing or deleting a calendar event." },
      {
        text: "Posting, commenting or adding something in a team chat, a notes page, a CRM or an issue tracker you connected, adding to a file you already have in your Drive, and deleting a task.",
      },
      {
        text: "Buying, booking or ordering anything, and changing or cancelling one of those.",
      },
      {
        text: "Pressing a button on a website that books, pays or orders. The question names the site, the button and the total the page shows.",
      },
      {
        text: "Filling in a site with your saved details, or uploading a file to a site.",
      },
      { text: "Sharing a page it made, by link." },
      { text: "Disconnecting an account, and deleting everything." },
    ],
    closing: [
      "Your yes covers only the exact thing it asked about. If a detail changes before it goes ahead, such as the total, a fee or the terms, it asks again. A yes also runs out: if you answer too late, nothing happens, and it tells you.",
      "If something it read, such as a web page or an email, could have suggested who to send to, an amount or a date, it asks you first and shows you that detail.",
      "In a group chat it works only for the person who added it, and it has nothing there that sends, pays, books or deletes.",
    ],
  },
  {
    heading: "Paying for things",
    paragraphs: [
      "{{name}} is free during the beta. Nothing in it charges you.",
      "Buying and booking are still being tested. {{name}} doesn't keep cards and never types a card number. You pay on the seller's or the booking service's own page, or in your own payment app, and where it presses a button that pays, it asks you first, as above.",
      "A refund, a return or a problem with an order goes through the store. A store, booking or payment service you deal with holds what you share with it under its own terms.",
      "You can set your own spending limits. A limit only ever stops a purchase. It still asks you about every one, at any amount.",
    ],
  },
  {
    heading: "What it won't do",
    // `copy.terms.body[2]` goes last.
    paragraphs: [
      "It won't take card numbers in chat. If you type one, it deletes it on its side and asks you not to send them. A file that shows full card details is deleted and never kept; to find one in a photo or a scanned page, the AI model that reads scans reads it first.",
      "Its own browser says it is an AI agent's browser and doesn't hide that it is automated, and it doesn't solve CAPTCHAs. If a store you named won't let that browser in, it tells you and gives you the link.",
      "Some sites it won't act on at all, and on some it only gives you a link so you can do it yourself.",
      "It is not a crisis service, and no person is alerted. If a message reads as someone in danger, it sends a crisis line in fixed words: the one for where they are, wherever one has been confirmed. It cannot call anyone for you. If you are in danger right now, call your local emergency number.",
    ],
  },
  {
    heading: "Connected accounts",
    paragraphs: [
      "You can connect your Google account for your email, calendar, contacts, tasks and the Drive files you open with it. While Google has not verified the app, only a small number of people can connect it. Which other accounts you can connect depends on where your number is from.",
      "A new connection asks only to read. It asks for more, such as sending or changing your calendar, only when you ask for something that needs it. It reads a connected account when you ask, and on its own only for the check-ins and help you said yes to.",
      "You can disconnect an account at any time, in the chat or on your account page on the web, where you sign in with your number and a code sent to your chat.",
      "Disconnecting stops it using the account and deletes what it kept from it, except what it read to answer you, which stays in your chat. Memory you said yes to keeping, and pages and files it made for you, stay too. You get a receipt that names what was deleted.",
      "Where the provider lets an app give back its access, it does. Where the provider doesn't, or doesn't answer, it tells you, so you can remove the access in that account yourself.",
      "Some other apps connect through a service we use for connections, which holds that app's sign-in and passes each request on. When you disconnect one, it asks that service to delete it and the app to take back its access, and keeps asking until the service confirms. Where the app can't take its access back, such as one you connected with a key, it tells you to remove the key in that app.",
    ],
  },
  {
    heading: "Your words",
    paragraphs: [
      "To answer you, what you write goes to the AI services {{name}} runs on. They do not train on it.",
      "Your messaging app carries your messages under its owner's own terms, including whether it learns from them.",
      "Other services, such as voice, search and booking services, see what the public record says each one sees.",
      "No person here reads your conversation, except an operator who opens it for a stated reason, for at most a week, and every opening is logged.",
    ],
  },
  {
    heading: "Stopping, forgetting and deleting",
    // `copy.terms.body[3]` opens this section.
    paragraphs: [
      "It stops reading what you send in that chat, pauses what you set up and ends work under way. Stopping deletes nothing. Send /start to come back.",
      "Ask it to forget one thing or everything, and it does.",
      'To delete everything, say "delete everything". It asks first, and you confirm with its button or by replying DELETE within an hour. It stops what it was doing for you, deletes what it holds about you and gives you a signed receipt, which you can ask for again for 24 months. The receipt names anything kept a while longer and until when, and what is out of its reach, such as your chat\'s copy in Telegram.',
      "You can also ask what it knows about you, what it did, and for a copy of your data.",
      "It never closes your account for going quiet. What it remembers about you goes 12 months after your last message. The privacy policy lists how long each kind of record is kept.",
    ],
  },
  {
    heading: "Limits",
    paragraphs: [
      "There is a daily limit on how much work it does for each person. At it, it tells you when it can do more. Invited testers also have limits on how many messages it answers in a minute and an hour, and where its abuse check is on, a message it reads as abuse gets a short reply.",
    ],
  },
  {
    heading: "What can change",
    paragraphs: [
      "Features can change, be switched off or differ by where you are, and the service can pause. If something it relies on has a known problem, it tells you once in your chat. If it couldn't finish what you asked, it says so.",
    ],
  },
] as const satisfies readonly PolicySection[];

/** A section with `sentence` put into its lead at `at`. */
function withSentence(
  section: PolicySection,
  at: number,
  sentence: string | undefined
): PolicySection {
  if (sentence === undefined) return section;
  const lead = [...(section.paragraphs ?? [])];
  lead.splice(at, 0, sentence);
  return { ...section, paragraphs: lead };
}

/**
 * The terms, assembled once for the app's `/trust/terms` (the cold verifier's finding 2): the terms' own words, with the control plane's four (`copy.terms`), which
 * say only what the code does, each where it reads in order, then where to write.
 */
export function termsPolicy(terms: {
  readonly heading: string;
  readonly body: readonly string[];
}): Policy {
  const [what, who, wont, stop] = terms.body;
  const placed = new Map<string, readonly [number, string | undefined]>([
    ["What {{name}} is", [1, what]],
    ["Who can use it", [2, who]],
    ["What it won't do", [termsSections[7].paragraphs.length, wont]],
    ["Stopping, forgetting and deleting", [0, stop]],
  ]);
  return {
    title: terms.heading,
    sections: [
      ...termsSections.map((section: PolicySection): PolicySection => {
        const at =
          section.heading === undefined
            ? undefined
            : placed.get(section.heading);
        return at === undefined ? section : withSentence(section, ...at);
      }),
      contact,
    ],
  };
}

/**
 * How a policy and the short Trust page name the app's full record. The first mention in a section
 * is a link to it (design review 1), to the record's own section for that heading where one fits:
 * the ids of `web/components/trust/statement.tsx`'s sections, held there by
 * `tests/site/build.test.ts`.
 */
export const recordWords = "the public record";
export const recordAnchors = {
  // The privacy policy.
  "Who else sees it": "vendors",
  "Where it is kept": "locations",
  "How long it keeps things": "retention",
  // The terms.
  "Your words": "vendors",
} as const satisfies Record<string, "retention" | "vendors" | "locations">;

/**
 * Names on the policy pages that link to someone else's page wherever they are said (verification
 * G8, decision GV6): the Limited Use statement's names for Google's own policy, linked as Google's
 * own sample links them. Each is a name a sentence says, never a sentence of its own.
 */
export const outsideLinks = {
  "Google API Services User Data Policy":
    "https://developers.google.com/terms/api-services-user-data-policy",
  "Limited Use requirements":
    "https://developers.google.com/terms/api-services-user-data-policy#additional_requirements_for_specific_api_scopes",
} as const satisfies Record<string, `https://${string}`>;

/** The record's section a heading's mention goes to, if one fits. */
function recordAnchorOf(heading: string | undefined) {
  return Object.entries(recordAnchors).find(([each]) => each === heading)?.[1];
}

/** Where a section's mention of the record goes, on a record at `record`. */
export function recordLink(record: string, heading: string | undefined) {
  const anchor = recordAnchorOf(heading);
  return anchor === undefined ? record : `${record}#${anchor}`;
}

export const publicPages = {
  ports,
  trainingWords,
  coverWords,
  exceptionWords,
  placeWords,
  firmnessWords,
  enforcementWords,
  erasureWords,
  trust,
  policies: {
    privacy: { title: "Privacy policy", sections: privacySections },
    whereOnRecord,
    whereUnasked,
    terms: { sections: termsSections },
    links,
    contact,
  },
} as const;
