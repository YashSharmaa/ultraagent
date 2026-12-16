/**
 * The feature switches every market starts from, and the sets a market's block adds, kept beside
 * `config/control-plane.ts` so that file stays under its cap (HKA1, as the tools table in WX2);
 * each round's market switches are in `coverageFeatures` (`config/market-coverage.ts`).
 * A market's own block and `pnpm ctl set markets.<id>.features.<name>` still decide it there.
 */
export const launchFeatures = {
  // The founders' testing cap says it is one (TC1): off where a market opens, on at
  // `internal` through FD1. `pnpm ctl set markets.<id>.features.testingSpendNotice false` stops it.
  testingSpendNotice: false,
  // Spoken replies, held to `internal` in code until the speech model moves (VR2).
  voiceReplies: true,
  vision: true,
  // The one get-to-know question once someone is in, where a word is a whole answer (OB3).
  // See `core/turn/intro.ts`.
  introExchange: true,
  // Buying and booking from the chat, each one asked about, with the person paying on their own
  // device unless a rail below is on. Off unless a market turns it on (BK1 and BK10).
  payments: false,
  // A rail that moves money through a payment processor: Stripe's Link and every partner, card,
  // network or machine rail. Off everywhere, `internal` included, during founder testing. Only
  // `pnpm ctl payment-rails on --market <id> --status <status>` turns it on (BK13).
  paymentRails: false,
  // Booking travel on a vendor's own interface. Off until a market's sign-off on selling travel.
  bookingOrders: false,
  // A fare or room that has to be paid at once is paid from our vendor balance, which makes us the
  // seller. Off until the market's seller-of-travel rules are checked (BK4).
  bookingFromBalance: false,
  // Stays off. The doctor fails a market that turns it on with no QSA's written scoping.
  storedCards: false,
  // Readings on trial on the fast decision model. They only matter where it answers, which policy
  // holds to status `internal` until a zero-retention agreement is recorded on its declaration.
  // Each is on because `pnpm eval:decide` passed it, on one reader's labels. Nothing has read them
  // on beta or live people yet (JE3), and off here puts that question back on Decisions.
  // `quickCrisis` off by a row at `internal` is the founders' switch onto the beta crisis
  // configuration, Decisions with its own lines, every other feature kept (FD1 keeps a row's
  // turn-off): `pnpm ctl set markets.<id>.features.quickCrisis false` (BG2-Q, SS7; theirs to use).
  quickCrisis: true,
  quickAge: true,
  quickStop: true,
  // What a worker says is checked against what the system saw before it reaches anyone.
  judge: true,
  // On every reply and every compaction, which a person waits on. Off until they earn it, at
  // `internal` too (EON9, EON10): see `pnpm eval:judge`.
  judgeChatReplies: false,
  judgeCompaction: false,
  // A plain reply that names someone or something of theirs with a name nothing in the chat, their
  // memory or a file gives is held and written once more (QW5). Off where a market opens; on for the
  // founders at `internal` (FD1).
  replyNamesCheck: false,
  // Read by nothing yet (X9): on does nothing.
  actionMonitor: false,
  // Reading a sign-in code from their mail, with their yes each time. Off where a code is not
  // to be relayed at all.
  loginCodes: true,
  // Making a picture. Off everywhere: it costs far more than a reply, its vendor keeps abuse logs
  // for 30 days, and India's synthetic media rule and Viet Nam's AI law read as off until marked.
  // Every picture is marked as generated anyway (`compose/gated-ports/marking.ts`).
  imageGeneration: false,
  // Editing a photo they sent, marked as AI like any made picture (FI9). Needs imageGeneration.
  imageEdits: false,
  // The sign-up page's facts and its tap's consent carried into the chat (FI1). See core/portal.
  portal: false,
  // The page proves the number by a code by text (SMS1); with no sender's key, the chat's proof (SMS4).
  smsSignUp: false,
  // The founders' go for the beta window's two service lines to testers, a week before it ends and
  // on its last day: the only thing the beta says to a tester unasked, and only in a market at
  // `beta` (TV5). Off until a founder turns it on for a market with
  // `pnpm ctl set markets.<id>.features.betaNotices true --reason "..."`. See core/beta/window.ts.
  betaNotices: false,
  // Speed, off until a run from a host near the vendors earns them. See SP1 to SP6; the
  // hand-over is on at `internal` (EON1).
  // A plain message's reply starts once triage answers, and the burst window gates only the send.
  replyAtTriage: false,
  // A long answer on a route with tools sends its first bubble once it is complete.
  firstBubbleEarly: false,
  // A plain reply that writes the work sentinel hands over to tools at once, not at its end (BOB10).
  chatSentinelHandOver: false,
  // A plain chat reply sends its first bubble once it settles, and can end there (C1, BOB12).
  chatFirstBubbleEarly: false,
  // Handing the person the agent's browser on their phone for a check only they should pass.
  // Off unless a market's block turns it on, with which reasons in `browser.liveView` (BW11).
  liveView: false,
  // The browser's own screen as one picture in the chat that changes in place, with the live
  // view's buttons under it, where the channel edits a picture (SW4). The founders' at
  // `internal` (FD1); everyone else gets the milestone pictures (VS1).
  liveScreen: false,
  // The Mini App and its per-chat menu button (9D, AP1): a richer view of what chat already does.
  miniApp: false,
  // The founders' logged-in errands: the agent carries on in a site they signed in to, and fills a
  // login of theirs from the vault. Only ever at `internal`, whatever this says (N6, SW2).
  loggedInErrands: false,
  // The attention guards (`core/abuse`): messages a minute and an hour before any model call, and
  // a trap, abuse or junk reading on the turn's own decision question with a cool-off. On wherever
  // a market opens, and off at status `internal` unless `rateLimitAtInternal` or
  // `abuseGuardAtInternal` is set, so our own testing is not throttled (founder, AB7).
  rateLimit: true,
  abuseGuard: true,
  // The agent speaking up on its own about a clash, a bill or a meeting, with their yes from the
  // intro, and the one nudge a day after joining. Off unless a market's block turns them on.
  proactiveHelp: false,
  signupNudge: false,
  // Monitors: price, reply, calendar and page watches that only tell them (MN1).
  monitors: false,
  // Automations built by talking, countdowns for scarce things, arrive and leave reminders and the
  // weekly recap (wave 8, 8B; AT1): off where a market opens, on for the founders at `internal` (FD1).
  automations: false,
  // Per-site recipes: a confirmed run's route through a site, replayed with no model and every
  // step checked, never pressing what commits them (wave 3c M, REC1 to REC6). Off unless
  // a market's block turns it on.
  browserRecipes: false,
  // Stand-ins in a booking's details form (WQ3). Off until the founders confirm WQ3 (VA4).
  bookingStandIns: false,
  // The browser on real sites, up to the step before payment. Even where a market turns it on,
  // it holds only while that market stands at `internal`; elsewhere test sites only (RV1).
  // `pnpm ctl real-sites on|off --market <id>` switches it.
  realSiteBrowsing: false,
  // On a real site, a press that books, pays or orders is asked about, bound to the site, the
  // action, the total and any fee, and never types a card (founder N4, RR3). Off; on for
  // the founders at `internal` (FD1), the one status where the browser reaches a real site.
  realSiteCommits: false,
  // The money last mile: a store's UPI payment or a payee handed to their UPI app, cash on
  // delivery, a cart to finish on their phone, PayID and BPAY copy buttons. On at `internal` (EON3).
  moneyLastMile: false,
  // Opening a browser to look never asks, even after something was read: only a press that commits
  // asks, bound to the site, the button and the total. Off where a market opens, where a browser
  // job only a page or a forward asked for still asks; on for the founders at `internal` (CC2, FD1).
  browseUnasked: false,
  // A site that drops a browser we run is tried once on a hosted one that says what it is and
  // solves no challenge (BR2); on at `internal` (FD1), past the data policy and with its key.
  cloudBrowserFallback: false,
  // The agent in a group chat, for the person who added it and only when they talk to it. Off
  // until the founders turn it on for a market (LB13, item 6; GR1 to GR6).
  groupChats: false,
  // The agent's own email address, for receipts, bookings and invoices the person forwards, and
  // mail it sends for them with their yes. Off where a market opens; on for the founders and every
  // accepted tester at `internal` (FD1, CBT1; AMH10) now the domain and its webhook exist, where the
  // adapter still has to pass the data policy (its training terms are unread, AM2).
  agentEmail: false,
  // A person's own Outlook mail and calendar, Slack and Notion, each connected through a one-time
  // link and read on demand, with every write asked about. Off unless a market's block turns
  // one on; Google's mail and calendar need no feature, as before (CN2).
  outlookConnector: false,
  // OLK2: an Outlook the connection service holds, through its relay (`internal` only).
  outlookThroughApps: false,
  slackConnector: false,
  // Microsoft Teams chats read and messages posted in chats and channels, with every post asked
  // about, on the Microsoft sign-in (B2TEAMS1). It needs Outlook's feature too. Off where a market
  // opens and on for the founders at `internal` (FD1) until it has run live (B2L2). Not
  // `teamsConnector`, which is the product's own teams and brand kits (TMK1).
  microsoftTeamsConnector: false,
  notionConnector: false,
  // A person's own HubSpot, a US processor, read on demand with every write asked about (7G).
  // On in `au` and `us` and for the founders at `internal`; off in India for now (WK1).
  hubspotConnector: false,
  // Attio by OAuth and Affinity by a key typed on our own page, behind the same CRM calls (8G);
  // where HubSpot is. The investor desk: deal flow, portfolio updates, LP notes, warm intros.
  attioConnector: false,
  affinityConnector: false,
  investorDesk: false,
  // Circles and care (9A, CR1); on for the founders at `internal` (FD1).
  circles: false,
  // LinkedIn's official API and co-browse in their own session: N21 is not confirmed, so both
  // stay off everywhere, the founders too (FD1's `notForTheOverlay`).
  linkedinConnector: false,
  linkedinCobrowse: false,
  // Granola, Linear and GitHub by a key on our own page (9E, WA5), where Slack and Notion are.
  granolaConnector: false,
  linearConnector: false,
  githubConnector: false,
  // Stripe's payouts by a restricted key, read only (9B, MO13): on for the founders (FD1).
  stripeConnector: false,
  // Salesforce behind the same CRM calls (B2SF1): on for the founders at `internal` (FD1), and off
  // where a market opens until the app is packaged for other companies' admins (B2SF4).
  salesforceConnector: false,
  // HubSpot's marketing side on the HubSpot sign-in (B2HSM1): lists, emails, campaigns and forms
  // read, and an email draft after a yes, never sent. It needs `hubspotConnector` too. Off where a
  // market opens and on for the founders at `internal` (FD1) until a draft is seen live (B2L3).
  hubspotMarketing: false,
  // A person's other apps through a connection service's catalogue (the apps plan, CMB5): off
  // where a market opens and on for the founders at `internal` (FD1). Above `internal` every call
  // also needs the zero-retention proof (CMB1a, `appCatalogue.retention` in config/settings.ts).
  appCatalogue: false,
  // Wave 7's board and native touches (BD1 to BD11), each off where a market opens and
  // on for the founders at `internal` (FD1): the pinned Now board, a topic per long errand (the
  // founders' trial, N9), reactions as shortcuts, "Thinking…" with a stop, 20 s to undo a send
  // made as them, and one celebration on a confirmed booking.
  nowBoard: false,
  errandTopics: false,
  reactionShortcuts: false,
  thinkingStop: false,
  sendUndo: false,
  celebrations: false,
  // Wave 8's "anything in becomes an action" (AC1 to AC12), each off where a market opens
  // until the founders choose the beta set (N15), and on for them at `internal` (FD1): videos and
  // video notes looked at as stills and heard; a YouTube video or a Reel read from its own page; a
  // forward, a photo or a share turned into a card of next steps; and a voice note that lists
  // several things turned into one checklist that runs them at once.
  videoUnderstanding: false,
  videoLinks: false,
  actionCards: false,
  voiceChecklist: false,
  // The money desk (9B, MO1): the weekly money card, payees, invoices, chasers, subscriptions.
  moneyDesk: false,
  // The trip copilot (9C, TR1); on for the founders at `internal` (FD1).
  tripCopilot: false,
  // The coding workspace: a machine of its own for a code job, its files, recipes and scheduled
  // code (HX30 and AD9). Off where a market opens, and turned on in a market's block,
  // never by a row; on for the founders at `internal` (FD1). Its caps and denied network hold at
  // every status (HX21).
  codeExecution: false,
  // Counts of what each person does, never their words (observability join J4, OV8). Off where a
  // market opens until the notice before counting testers ships (beta gate F4); on at `internal`
  // (FD1).
  usageCounts: false,
  // The EQ round (EQ1, EQ60): what a reply should do for the person, read in the triage request
  // every message gets, and the shape it gives the reply (A); the send-time trims of stock warmth
  // and hooks, whose feelings-question and dependency lists hold on every turn whatever this says
  // (B, EQ10); and moments: taken down from chat and recalled near them (D, EQ51), and one line
  // after one that mattered, with a `checkins` yes (C, EQ5). Off where a market opens; on at
  // `internal` (FD1).
  eqModes: false,
  // The character (PSA1, PSV2): on at `internal` (FD1), off where a market opens.
  characterVoice: false,
  voiceTrims: false,
  momentFollowUps: false,
  // The AI notice as its own last bubble on a sad turn, which amends DN2, and the founders' evening
  // trial of a follow-up until 23:30, which amends PH3 (EQ9). Off everywhere, the founders too,
  // until a lane shows each working end to end (FD1's `notForTheOverlay`, EON10).
  noticeOwnBubble: false,
  momentEveningTrial: false,
  // When a loose end is due and who is owed it, kept on its errand and put at the top of the errands
  // note when it is close (ON-DUE-OWED, decision ME). The day is read by code from their words, never
  // written by a model. Off where a market opens; on at `internal` (FD1).
  loopDue: false,
  // The support need reaching the reply's words (EQ-NEED-WORDS' R6, TQ6): where the reply's
  // shape answers their news or something hard, the line about our reaction stops forbidding the
  // words. Off everywhere, the founders too, until BG-4's paired test and a blind read agree (EON10).
  eqNeedWords: false,
  // Reads ahead (SXS2-S1-1): on at `internal` (FD1).
  speculation: false,
  // A page read's guard checks wait for the guard's free slots, the read that began first served
  // first, so reads at once are screened in place of timing out (BOD10), a person's read ahead of a
  // background job's (CO-2). Off where a market opens; on for the founders at `internal` (FD1)
  // since the guard bench read it at 4 slots (ruling R4, G7G1).
  screenQueue: false,
  // A second look (SLK1 to SLK14): a job that ended with open points looks once more, after their
  // real work, and they hear only a correction or what changes what they should do. Off where a
  // market opens; on for the founders and testers at `internal` (FD1). Read when it queues, when it
  // starts and when it sends.
  jobSecondLook: false,
  // An errand's escalation on provable silence (er-r56; esc, EX1 to EX7): the next step on a line
  // of its own once its sourced window passed with only automatic receipts logged, its mail to the
  // address on the organisation's own page shown as it will arrive, and its [Send it]. Off where a
  // market opens; on at `internal` (FD1); elsewhere only by a reviewed deploy, a row refused
  // (`complianceLoosenings`). Windows: the escalation book (ESW). Off, nothing offers it, and
  // an old tap sends nothing and says it is not available yet.
  errandEscalation: false,
};

/** Their own CRM, read on demand with every write asked: US processors, as HubSpot (WK1, IV1). */
export const crmConnectorFeatures = {
  hubspotConnector: true,
  attioConnector: true,
  affinityConnector: true,
};

/** The connectors after Google, where a launch market turns them on (CN2). */
export const workConnectorFeatures = {
  outlookConnector: true,
  outlookThroughApps: true,
  slackConnector: true,
  notionConnector: true,
  granolaConnector: true,
  linearConnector: true,
  githubConnector: true,
};

/**
 * The first launch markets turn on speaking up and the nudge. Each still needs the person's own
 * yes, quiet hours and the cap, and a row can turn either off (PH1 and PH6).
 */
export const speakUpFeatures = {
  proactiveHelp: true,
  signupNudge: true,
  monitors: true,
};
