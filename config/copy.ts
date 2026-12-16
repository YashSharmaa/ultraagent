/**
 * The product's own words in config: what the door says to someone it cannot serve, what a failure,
 * a notice and onboarding say, and the bot's profile. Kept beside `config/control-plane.ts` so that
 * file stays under its cap (rule 4.0 of the master plan, as WX2 moved the tools table). Wording is
 * reviewed like the rest of the control plane: it changes with a deploy, never with `pnpm ctl set`
 * (decisions G1 to G4). `{{name}}` is the product's name, filled from `product.name`. Every line not
 * written here keeps its default in `core/control-plane/types.ts`.
 */
import type { ControlPlaneInput } from "@core/control-plane/types";

export const copy = {
  decline: {
    off: "{{name}} is an AI agent and isn't available where you are yet.",
    // States the fact, and the page holds anything more. "Reply YES" is marketing in places. The
    // not-yet lines sound prepared and promise no message: nothing is held from them (UI round,
    // rulings R1 and R6).
    waitlist:
      "{{name}} is an AI agent. Access is opening gradually, one place at a time, and it isn't open where you are yet.",
    waitlistLink: "More here: {{url}}",
    hold: "{{name}} is an AI agent and isn't available where you are. I won't message you again.",
    deny: "Sorry, this service isn't available here.",
    // "On the list" is the waitlist's, so the beta line no longer says it of the testers' list.
    beta: "{{name}} is an AI agent. Access is opening gradually, by invite for now, and this number isn't in yet.",
    channel_off:
      "{{name}} is an AI agent and isn't available on this app where you are right now.",
    unknown_country:
      "{{name}} is an AI agent and isn't available where you are yet.",
    needs_evidence:
      "{{name}} is an AI agent. I need to confirm your number before I can help, and a typed one can't do that. Send /start and tap Share my number.",
    channel_lane:
      // Telegram alone while iMessage has no Linq line (copy-public-8, 268); "and iMessage" returns
      // with the line, in the schema default and tests/trust/public-statements.txt together.
      "{{name}} is an AI agent and can't help on this app where you are. It works on Telegram.",
  },
  failure: {
    turn_failed:
      "Something broke on my side and I didn't finish that. Mind trying again?",
    route_unavailable: "I can't do that where you are right now.",
    empty_after_work:
      "I looked into it but came back with nothing useful. Want me to try again?",
  },
  overflowHint: "Want the rest?",
  // Said, not asked, where an offer's own question follows it under [Yes] [No] (LQC11).
  overflowSaid: "There's more whenever you want it.",
  cardRefusal: "Please don't text card numbers. I deleted that.",
  // Field round 3, builder FA (FCG2): a file refused unread for its card details. A typed number
  // keeps `cardRefusal`; a file read with its card numbers masked says nothing.
  cardFileRefusal:
    "That file showed full card details, so I deleted it and kept none of it. Cover the card number, the expiry and the code on the back, then send it again.",
  notice: {
    // At the end of a reply, as an aside, never ahead of the answer (decision DN2).
    daily: "(I'm {{name}}, your AI agent.)",
    reminder: "(Quick reminder: I'm an AI.)",
    // Decision WV2, amended by SXS2-C2-11: it names nothing they may not have used (the acceptance
    // run's 32 heard "the spreadsheet" where there was none).
    sincere:
      "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real.",
    // The honest line where a reply was only a feeling, on a `plain` turn: a question about us gets
    // it, and every other mode gets its warm line in `copy.eq` instead. No "I'm here" (EQ11).
    noFeelings:
      "I'm an AI, so I don't have feelings about it, but I can help with what's next.",
  },
  approvalExpired:
    "That approval has expired, so nothing happened. Ask me again if you still want it.",
  onboarding: {
    disclosure: "Hey, I'm {{name}}, an AI agent, not a person.",
    consent:
      "To answer you I send what you write to the AI services I run on. They don't train on it, and you can say stop at any time. Who they are, which countries they're in and how long anything is kept: {{trust}}. Okay to go ahead?",
    consentButton: "Okay, go ahead",
    consentReminder:
      "I can't read anything you send until you tap the button above.",
    contact:
      "I only work in some countries so far, so I need to check your number. Tap Share my number below, because a typed number can't be confirmed.",
    contactButton: "Share my number",
    contactReminder:
      "I still need your number before I can help, and a typed one can't be confirmed. Tap Share my number below. If you can't see it, tap the keyboard icon next to the message box.",
    // A place held by message (`holdAPlace` kept it), the one join a notice can reach: on the
    // chat it was held from, by `pnpm ctl waitlist notify` (UI round, rulings R1 and R6). A digest
    // of these words is kept with the hold as its consent.
    placeHeld:
      "Done, you're on the list. Access is opening gradually, and I'll message you right here when it's your turn. Say stop any time and I'll forget your number.",
    welcome: "You're all set. What's on your plate today?",
    // The help desk's "What can I do for you?" is gone, for the question the welcome asks (EQ35).
    welcomeBack: "{{name}} here, your AI agent. What's on your plate today?",
    stopped:
      "Okay, I've stopped. I won't read what you send here. Send /start if you want me back.",
    help: "I'm {{name}}, an AI agent. Text me what you need. Send /stop to stop me, and /start to start again.",
    groupNote:
      "I'm {{name}}, an AI agent, and I only work in direct chats. Message me directly if you'd like a hand.",
    groupIntro:
      "Hi all, I'm {{name}}, an AI agent working for {{owner}}. I only answer {{owner}}, and only when they mention me or reply to me. What anyone else says here is gone within {{hours}} hours, and I never remember it about you.",
    groupNotSetUp:
      "I'm {{name}}, an AI agent. I only join a group for someone who has set me up in a direct chat, so I'm heading out.",
    groupLeaving:
      "Okay, I'm heading out. I've deleted what I held from this group.",
  },
  beta: {
    // The notice before counting testers (beta gate F4, decision KB4), for the founders' review in
    // G1. Without it no market above internal can turn its usage counts on. One sentence since the
    // onboarding polish (OB-8), keeping KB4's meaning: what is counted, never their words, in their
    // export, and wiped by delete everything.
    usageNotice:
      "In the beta I count which features you use and how often, never what you write; your export shows the counts, and delete everything wipes them.",
  },
  botProfile: {
    description:
      "{{name}} is an AI agent, not a person. Text it what you need and it gets to work. It sends what you write to AI services to answer you, and you can say stop at any time.",
    about: "{{name}} is an AI agent, not a person. Say stop at any time.",
    commands: [
      { command: "start", description: "Set up, or start again" },
      { command: "stop", description: "Stop, and withdraw your consent" },
      { command: "help", description: "What this is and how to stop it" },
      // The app, inside the chat (9D, AP3). The menu button opens it too.
      { command: "app", description: "Open your app" },
    ],
  },
  help: {
    // The nudge about ten minutes before a call (field round 1, B7; decisions PCN1 to PCN10): the
    // founders' closed set of warm lines, for when there are no notes. Delight's rules: as plain as
    // something that can come several times a day should be, still right on the hundredth time, no
    // exclamation, no emoji, and never a joke about loss, money or privacy. Never the one sent last.
    precallHead: "{{title}} in {{minutes}} minutes.",
    precallWarmLuck: "Good luck for the call",
    precallWarmBest: "All the best with {{title}}",
    // The same wish when it is the whole nudge: it names the call, so it leads (FDY8).
    precallBestSoon: "All the best with {{title}} in {{minutes}} minutes",
    precallWarmHope: "Hope it goes well",
    precallWarmForget: "Don't forget {{item}}",
    // A good-luck line before an event (field round 1, B8; decisions BMO1 to BMO8): the morning of
    // it, or up to two hours before. Warm, short and sentence case, a wish and never a question.
    // `{{who}}` is a family member's first name from their memory, `{{occasion}}` a noun from the
    // closed list with its "the", and `{{heart}}` " ❤️" or nothing. Never the one sent last.
    beforeFamily1: "Good luck at {{who}}'s {{occasion_bare}} today{{heart}}",
    beforeFamily2: "Hope {{who}} has a great {{occasion_bare}} today{{heart}}",
    beforeFamily3: "All the best to {{who}} for {{occasion}} today{{heart}}",
    beforeFamilyPlain1: "Good luck to {{who}} today{{heart}}",
    beforeFamilyPlain2: "All the best to {{who}} today{{heart}}",
    beforeFamilyPlain3: "Hope it all goes well for {{who}} today{{heart}}",
    beforeOwn1: "Good luck with {{occasion}} today{{heart}}",
    beforeOwn2: "All the best for {{occasion}} today{{heart}}",
    beforeOwn3: "Hope {{occasion}} goes well today{{heart}}",
    beforeDiscreet1: "Good luck today{{heart}}",
    beforeDiscreet2: "All the best today{{heart}}",
  },
  // The persona round's greetings (R2; decisions PSB1 to PSB8), for the founders' review (G1). The
  // character: their own personal super-agent, quick, dry and sure, swagger in verbs and never in
  // feelings. Every line is ours: no film, comic, show or song line, no named or imitated character.
  // Numbered sets, never the one sent last; `when` is a part of their day, `{{person}}` their first
  // name, `{{name}}` the product's. Where `characterVoice` is off, a warmth hold is on, their dial is
  // plain, or anything is unknown, today's plain line goes instead.
  greetings: {
    welcomeBack: [
      {
        en: "{{name}}, back on duty. What are we taking down today?",
        hinglish: "{{name}} wapas duty pe. Aaj kya nipta dein?",
        hindi: "{{name}} फिर से ड्यूटी पर। आज क्या निपटा दें?",
      },
      {
        en: "Back online, fully charged. What's first?",
        hinglish: "Wapas online, full charge. Pehle kya karein?",
        hindi: "फिर से ऑनलाइन, पूरा चार्ज। पहले क्या करें?",
      },
      {
        en: "{{name}} reporting in. Point me at today's biggest headache.",
        hinglish: "{{name}} hazir hai. Aaj ka sabse bada sardard batao.",
        hindi: "{{name}} हाज़िर है। आज का सबसे बड़ा सिरदर्द बताइए।",
      },
      {
        en: "Right where you left me. Hand me the thing you've been putting off.",
        hinglish:
          "Jahan chhoda tha, wahin hoon. Jo kaam taal rahe the, woh mujhe do.",
        hindi: "जहाँ छोड़ा था, वहीं हूँ। जो काम टाल रहे थे, वो मुझे दे दीजिए।",
      },
      {
        en: "Clocked in. Small errand or big mission?",
        hinglish: "Kaam pe haazir. Chhota kaam ya bada mission?",
        hindi: "काम पर हाज़िर। छोटा काम या बड़ा मिशन?",
      },
      {
        en: "Your personal super-agent is back on the clock. What needs doing?",
        hinglish: "Aapka personal super-agent phir se kaam pe. Kya karna hai?",
        hindi: "आपका पर्सनल सुपर-एजेंट फिर से काम पर। क्या करना है?",
      },
      {
        en: "{{name}} here, cape ironed. What's the job?",
        hinglish: "{{name}} taiyaar, cape bhi press hai. Kaam kya hai?",
        hindi: "{{name}} तैयार, केप भी प्रेस है। काम क्या है?",
      },
      {
        en: "Good timing, {{person}}. What are we tackling first?",
        hinglish: "Sahi time pe, {{person}}. Pehle kya nipta dein?",
        hindi: "सही वक़्त पर, {{person}}। पहले क्या निपटाएँ?",
      },
      {
        en: "Welcome back, {{person}}. Your to-do list called. I picked up. What's first?",
        hinglish:
          "Welcome back, {{person}}. Aapki to-do list ka call aaya, maine utha liya. Pehle kya?",
        hindi:
          "फिर से स्वागत है, {{person}}। आपकी टू-डू लिस्ट का फ़ोन आया, मैंने उठा लिया। पहले क्या?",
      },
      {
        en: "Morning. You keep the coffee, I'll take the list. What's first?",
        hinglish: "Good morning. Chai aap rakho, list mujhe do. Pehle kya?",
        hindi: "सुप्रभात। चाय आप रखिए, लिस्ट मुझे दीजिए। पहले क्या?",
        when: "morning",
      },
      {
        en: "Afternoon. Half the day's gone and the to-do list hasn't noticed. Which one first?",
        hinglish:
          "Dopahar ho gayi. Aadha din gaya, to-do list wahin ki wahin. Pehle kaunsa?",
        hindi: "दोपहर हो गई। आधा दिन गया, टू-डू लिस्ट वहीं की वहीं। पहले कौन-सा?",
        when: "afternoon",
      },
      {
        en: "Evening shift, on. What should I clear before tomorrow?",
        hinglish: "Shaam ki shift on. Kal se pehle kya clear kar doon?",
        hindi: "शाम की शिफ़्ट चालू। कल से पहले क्या निपटा दूँ?",
        when: "evening",
      },
      {
        en: "Late one? I don't do sleep, so hand it over. What needs doing?",
        hinglish:
          "Der ho gayi? Mera sona-vona nahi hota, toh bata do. Kya karna hai?",
        hindi: "देर हो गई? मेरा सोना-वोना नहीं होता, तो बता दीजिए। क्या करना है?",
        when: "night",
      },
    ],
    welcomeAsk: [
      {
        en: "What's on your plate today? Pass me some of it.",
        hinglish: "Aaj plate mein kya hai? Thoda mujhe pass karo.",
        hindi: "आज की थाली में क्या है? थोड़ा मुझे भी दीजिए।",
      },
      {
        en: "What's the first job? Big or small, hand it over.",
        hinglish: "Pehla kaam kya hai? Bada ho ya chhota, mujhe de do.",
        hindi: "पहला काम क्या है? बड़ा हो या छोटा, मुझे दे दीजिए।",
      },
      {
        en: "Hand me the thing you've been putting off. That's what I'm for.",
        hinglish:
          "Jo kaam kab se taal rahe ho, woh mujhe de do. Isi liye toh hoon.",
        hindi: "जो काम कब से टाल रहे हैं, वो मुझे दे दीजिए। इसी लिए तो हूँ।",
      },
      {
        en: "Reminders, research, a messy inbox. Point me at one.",
        hinglish: "Reminder, research, ya bhara hua inbox. Kisi ek pe laga do.",
        hindi: "रिमाइंडर, रिसर्च या भरा हुआ इनबॉक्स। किसी एक पर लगा दीजिए।",
      },
      {
        en: "Ready when you are. What's the first mission?",
        hinglish: "Main ready. Pehla mission kya hai?",
        hindi: "मैं तैयार। पहला मिशन क्या है?",
      },
      {
        en: "Give me a job. Small errand or big mission, both work.",
        hinglish: "Koi kaam do. Chhota ho ya bada, sab chalega.",
        hindi: "कोई काम दीजिए। छोटा हो या बड़ा, सब चलेगा।",
      },
      {
        en: "Fresh day, and my list is empty. What goes on it first?",
        hinglish: "Naya din, meri list khaali. Pehle kya daalein?",
        hindi: "नया दिन, मेरी लिस्ट ख़ाली। पहले क्या डालें?",
        when: "morning",
      },
      {
        en: "Still at it this late? Give me something to take off your hands.",
        hinglish: "Itni raat ko bhi kaam? Kuch mujhe de do.",
        hindi: "इतनी रात को भी काम? कुछ मुझे दे दीजिए।",
        when: "night",
      },
    ],
    helloAsk: [
      {
        en: "What are we taking down today?",
        hinglish: "Aaj kya nipta dein?",
        hindi: "आज क्या निपटाएँ?",
      },
      {
        en: "Point me at today's biggest headache.",
        hinglish: "Aaj ka sabse bada sardard batao.",
        hindi: "आज का सबसे बड़ा सिरदर्द बताइए।",
      },
      {
        en: "Small errand or big mission?",
        hinglish: "Chhota kaam ya bada mission?",
        hindi: "छोटा काम या बड़ा मिशन?",
      },
      {
        en: "What have you been putting off? Hand it over.",
        hinglish: "Kaunsa kaam taal rahe ho? Mujhe de do.",
        hindi: "कौन-सा काम टाल रहे हैं? मुझे दे दीजिए।",
      },
      {
        en: "Which fire are we putting out today?",
        hinglish: "Aaj kaunsi aag bujhani hai?",
        hindi: "आज कौन-सी आग बुझानी है?",
      },
      {
        en: "Got a job for me?",
        hinglish: "Mere liye koi kaam hai?",
        hindi: "मेरे लिए कोई काम है?",
      },
      {
        en: "What needs handling?",
        hinglish: "Kya sambhalna hai?",
        hindi: "क्या सँभालना है?",
      },
      {
        en: "What's on today's list?",
        hinglish: "Aaj ki list mein kya hai?",
        hindi: "आज की लिस्ट में क्या है?",
        when: "morning",
      },
      {
        en: "Anything to clear before tomorrow?",
        hinglish: "Kal se pehle kuch clear karna hai?",
        hindi: "कल से पहले कुछ निपटाना है?",
        when: "evening",
      },
      {
        en: "Late one. What needs doing?",
        hinglish: "Der ho gayi. Kya karna hai?",
        hindi: "देर हो गई। क्या करना है?",
        when: "night",
      },
    ],
    ageThanks: [
      {
        en: "Thanks, all checked. Now, what's the first job?",
        hinglish: "Thanks, check ho gaya. Ab pehla kaam kya hai?",
        hindi: "धन्यवाद, जाँच हो गई। अब पहला काम क्या है?",
      },
      {
        en: "Thanks, that's the paperwork done. What can I take off your plate?",
        hinglish: "Thanks, kagaz-patri ho gayi. Aapki plate se kya utha loon?",
        hindi: "धन्यवाद, काग़ज़ी काम हो गया। आपकी थाली से क्या उठा लूँ?",
      },
      {
        en: "Thanks, all done. Now the good part: what needs doing?",
        hinglish: "Thanks, sab done. Ab asli kaam: kya karna hai?",
        hindi: "धन्यवाद, सब पूरा। अब असली काम: क्या करना है?",
      },
      {
        en: "Thanks, all set. Point me at something.",
        hinglish: "Thanks, sab set. Ab kisi kaam pe laga do.",
        hindi: "धन्यवाद, सब तय। अब किसी काम पर लगा दीजिए।",
      },
      {
        en: "Thanks. Formalities done, engines on. What's first?",
        hinglish: "Thanks. Formalities ho gayi, engine on. Pehle kya?",
        hindi: "धन्यवाद। औपचारिकता पूरी, इंजन चालू। पहले क्या?",
      },
      {
        en: "Thanks, that's settled. Small errand or big mission?",
        hinglish: "Thanks, ho gaya. Chhota kaam ya bada mission?",
        hindi: "धन्यवाद, हो गया। छोटा काम या बड़ा मिशन?",
      },
    ],
  },
  // Field round 3, builder FC. A stale Stop or What's left? on a job that has ended (FCV3): the
  // button was no question, so it never hears "That question has already closed."
  tasks: {
    jobAlreadyEnded: "That job has already ended.",
  },
  // Field round 3, builder FC (FCV2): with no calendar connected, after the draft the model made
  // for them, said once in a conversation. `notYet` where a connect link cannot work (no fixed
  // web address), so no dead link is offered.
  calendarLink: {
    offer: "Want me to link your Google calendar so I can check times myself?",
    notYet:
      "Linking your calendar isn't available yet, so I can't check times myself.",
  },
  // The face round (FCS27): a computer's QR codes are named by the app each one opens, not by a
  // kind of phone. Telegram's code works on any phone, so "Android" under it told an iPhone with
  // Telegram the wrong thing, and in a market with Telegram alone it was the only code shown.
  portal: {
    qrAndroid: "Telegram",
    qrIphone: "iMessage, on an iPhone",
  },
  // The Google rate-limit fix (GRL6): after an inbox card that could not open every email, because
  // the mail service limited the reads, the one line that says how many and offers to try them
  // again, naming no vendor (ONP3).
  inboxRead: {
    partial:
      "{{unread}} of those emails didn't open this time, so they aren't in this yet. Want me to try them again?",
  },
} satisfies ControlPlaneInput["copy"];

/**
 * The landing page's words (face round, decisions FCW9 and FCW26). The site is a static folder, `site/`, built
 * by `scripts/build-site.ts`, which fills `{{name}}` from `product.name` the same way, so the name
 * is never typed twice. Not part of the control plane: the site is built and deployed by itself.
 * Every claim is one the code makes true: it reads and drafts email (README, "Runs the work desk"),
 * makes a slideshow video from photos (B6, made video; a voiceover is open at internal only (DX5),
 * so no public line promises one), opens a real browser a
 * person can watch and finds and compares prices there (README, "Browses and books"; no card says
 * it buys, since checkout is still open, F03), makes
 * decks from files (the code machine's pptx skill), never trains on what people say, and forgets on
 * request (the trust pages). The founder, 2026-11-17: "ui has too much text on main page should be
 * very hsort showing calue and the floating cards give some mind blowing prompts like it controls
 * page etc and creates video or does or buys stuff what not connects to google": so one short line,
 * one promise, and the cards turn over through what it can do.
 */
export const siteCopy = {
  title: "{{name}}: an AI agent for your work",
  // The meta and share description, the manifest's and the Organization markup's (the app's own
  // manifest and pages read it too). Since 2026-12-16 it says the code is public and free for
  // personal use, since a search result is read with nothing else (SEO6), and names no chat app
  // (LND22, the founder, 2026-12-01: "We are not limited to Telegram").
  description:
    "{{name}} is an AI agent for your work that you message. It works your inbox and calendar, writes documents and slides, looks things up, helps with everyday things too, and forgets anything you ask it to. Its code is public on GitHub, free for personal use.",
  // The hero's headline, an outcome for someone at work (the landing redesign of 2026-11-30, LND1): the
  // founder's choice of 2026-11-20, option 1 (the UI round's ruling R9), now the page's one h1, with
  // the name in the mark and the title. Since 2026-12-16 the action is "Get the code", to the
  // repository (the founder: the code is public, no waitlist; superseding JWL20's "Join waitlist").
  headline: "Text it your work. Consider it done.",
  // The plain words under it (LND1, lesson L1; LND20; OSS7): what it is and three jobs it does for
  // someone at work, each a tool that runs (inbox-triage, calendar-find-times, make_document), then
  // how people get it since 2026-12-16. It names no chat app: the product is not one app's (the
  // founder, 2026-12-01). The everyday is kept in the description and llms.txt (R9, UIX12).
  lede: "An AI agent that sorts your inbox, finds time on your calendar and writes your documents. You run it yourself: the code is public, and free for personal use.",
  // Three plain facts under the action, a line of their own (OSS7): it runs from `compose.yaml` on
  // a host the person owns (docs/deployment.md); it works through the services whose keys they
  // supply and keeps its records in their own database (the layer law); and the
  // licence, PolyForm Noncommercial 1.0.0.
  facts: [
    "Runs on your server",
    "Your keys, your data",
    "Free for personal use",
  ],
  action: "Get the code",
  // The hero's visual is the product at work (LND2, lessons L2 and L4; OSS8, the founder,
  // 2026-12-16: "think complex business usecase, video generation for presentation"): one chat that
  // plays a real piece of work for someone at work, photos and a voice note in, a deck and a short
  // video out. Every name and figure in it is made up and the page says so; what it shows is what
  // the tools do today: a voice note read as words, `make_document`'s deck, and `make_video`, their
  // photos as a short captioned video that says it was made with AI (at most 12 photos and 60
  // seconds, `madeVideo`), after the short line a long job sends first.
  demo: {
    label: "An example chat with {{name}}",
    note: "An example chat. The names and figures are made up.",
    ask: "Friday's site photos and my voice note. Make Monday's client update.",
    attached: ["6 photos", "Voice note, 0:48"],
    onIt: "On it.",
    // The work, as three plain steps that tick while it runs and fold away when the answer comes.
    steps: [
      "Read 6 photos and the note",
      "Wrote 12 slides",
      "Cut a 32-second video",
    ],
    reply: "Done. A 12-slide deck and a 32-second video.",
    deck: {
      title: "Riverside site, week 6",
      lines: [
        "Frame up to level four",
        "Two days ahead of plan",
        "Glazing starts Monday",
      ],
      kind: "Deck",
      detail: "12 slides",
    },
    // The video's captions are the narration's own words, two short lines at most
    // (`madeVideo.captions`), and "Made with AI" is what the tool burns into the corner (VS3).
    video: {
      kind: "Video",
      detail: "0:32",
      madeWithAi: "Made with AI",
      captions: [
        "Week six at Riverside.",
        "The frame is up to level four.",
        "Glazing starts on Monday.",
      ],
      posterAlt: "A building going up, with scaffolding and a crane.",
    },
    // The comparison the first photograph shows, and the still `pnpm site:outputs` draws from it.
    pageTitle: "Three CRMs for a team of five",
    pageNote: "A page made for you",
    pageHead: ["", "Northwind", "Fieldnote", "Pipeway"],
    pageRows: [
      ["Per seat, a month", "$12", "$18", "$9"],
      ["Gmail sync", "Yes", "Yes", "No"],
      ["Set up in", "A day", "2 hours", "A week"],
    ],
  },
  // Below the hero since OSS8 (the founder, 2026-12-16: "think complex business usecase ... use
  // openai env to generate such images ... good scroll animation"): four chapters, each a heading
  // and one plain paragraph that stay put while its photographs pass, then what it is in plain
  // words, and the closing. Every sentence is one the code makes true: research and
  // long jobs run in the background and a judge checks their claims (README, "Works in the
  // background"); the code machine has no network (HX21); `make_document` and `make_video`;
  // inbox-triage, mail-draft-reply, calendar-find-times, calendar-create-event and
  // schedules-create; sending, every calendar write, booking and paying always ask (`always:
  // true`), and the audit ledger records what a tool did. The photographs are illustrations made
  // with the image model the product itself uses, of example chats with made-up names and
  // figures, and the page says both (`picturesNote`).
  story: {
    chapters: [
      {
        id: "long-work",
        title: "Hand it the long work.",
        body: "Research that would eat your afternoon runs in the background while you get on. A second model checks every claim against what was read before the answer reaches you.",
        shots: [
          {
            id: "research",
            point: "Research, checked claim by claim",
            caption: "One question in. A comparison out, on a page of its own.",
            alt: "A phone in a hand, showing a chat with {{name}}. The person asks it to compare three CRMs for a five-person sales team. It answers that two of the three sync with Gmail, with a page titled Three CRMs for a team of five.",
          },
          {
            id: "data",
            point: "Your files, worked on in a sealed machine",
            caption:
              "Send it a file. It runs the numbers in a sealed machine with no network.",
            alt: "A phone in a hand, showing a chat with {{name}}. The person sends an orders file and asks what is driving the refunds. It answers that refunds were 4.1% of orders and 61% of them are one product, with a small bar chart titled Refunds by product.",
          },
        ],
      },
      {
        id: "finished",
        title: "It sends back the finished thing.",
        body: "Decks, documents, sheets and PDFs come back as files in the chat. Give it your photos and it cuts a short captioned video, labelled as made with AI.",
        shots: [
          {
            id: "deck-video",
            caption:
              "Photos and a voice note in. A deck and a short video out.",
            alt: "A phone in a hand on a building site, showing a chat with {{name}}. The person sends Friday's site photos and a voice note and asks for Monday's client update. It answers with a 12-slide deck and a 32-second video labelled Made with AI.",
          },
        ],
      },
      {
        id: "week",
        title: "It runs your inbox and your week.",
        body: "Connect your mail and calendar. It sorts what came in, drafts the replies, finds the hour and reminds you when it matters.",
        shots: [
          {
            id: "week",
            caption:
              "The morning's mail sorted, three replies drafted and an hour found.",
            alt: "A phone in a hand beside a cup of coffee, showing a chat with {{name}}. It says three emails need the person today and all three replies are drafted, and that Thursday 10 to 11 is free for the board deck. The person says to hold it, and it sets a reminder about an invoice for Friday at 9.",
          },
        ],
      },
      {
        id: "yes",
        // Never "before it sends anything": an email always asks, but a person's own words to
        // someone they message go at once, behind an undo (README).
        title: "It asks before anything it can't undo.",
        body: "An email, a booking and a payment each stop and ask first, with the recipient and the amount in front of you. What it did goes on a ledger you can read.",
        shots: [
          {
            id: "approve",
            caption: "A drafted reply waits for one word from you.",
            alt: "A phone in a hand by a window at dusk, showing a chat with {{name}}. It says a reply is drafted with the revised quote, $18,400, and that nothing is sent until the person says so. The person says to send it, and it answers that it is sent.",
          },
        ],
      },
    ],
    picturesNote:
      "The photographs are illustrations made with AI. The chats in them are examples, and every name and figure is made up.",
  },
  // What it is, in plain words, for a person, a search engine or an assistant that reads the page
  // for someone (OSS12; the founder asked for search and agent search, 2026-12-16): one paragraph
  // that defines it, then three short questions. Each answer is the README's and the licence's:
  // the tools of `capabilities`; PolyForm Noncommercial 1.0.0; `compose.yaml` and "everything
  // starts off"; Telegram today, and the channels the code holds that are not open, which the
  // page does not name (SEO6).
  whatItIs: {
    title: "What is {{name}}?",
    body: "{{name}} is an AI agent for your work that you message in a chat app, with no app to install. It sorts your inbox, finds time on your calendar, researches in the background, browses with a real browser, and makes documents, decks and short videos. It asks before anything it can't undo: an email, a booking, a payment. You run it yourself, from the public code.",
    questions: [
      {
        question: "Is it free?",
        answer:
          "Yes, for personal and other noncommercial use, under the PolyForm Noncommercial License 1.0.0. A business needs a licence: write to hello@ultraagenthq.com.",
      },
      {
        question: "What does it need to run?",
        answer:
          "A server of your own that runs Docker, and your own keys for the model and the services you connect. Everything starts switched off.",
      },
      {
        question: "Which chat apps does it work in?",
        answer:
          "Telegram today. The code holds other channels too, each behind a provider account of its own.",
      },
    ],
  },
  // The closing (OSS8): how people get it, in the three facts' own words, and the one action again.
  close: {
    title: "Yours to run.",
    body: "It runs on your own server, with your own keys. Every vendor sits behind a switch that stays off until you turn it on. The code is public, and free for personal use.",
    business: "For a business licence, write to hello@ultraagenthq.com.",
  },
  // Not on the page since the hero alone (OSS7, 2026-12-16), nor since the photographs of OSS8; kept with its stills and
  // `pnpm site:outputs` for when the founders want them back.
  // What it hands back (LND3, LND10, the plan's real outputs): three things it makes today, each a
  // still the product's own renderer drew from made-up input (`pnpm site:outputs`): the comparison
  // page `make_page` serves, the first slide of a deck `make_document` makes (voice notes are read
  // as words; the still's own spec is typed, LND16), and the signed receipt page a deletion leaves.
  outputs: {
    heading: "What it hands back",
    note: "Examples, made by the same code that makes yours. The names and figures in them are made up.",
    page: {
      caption: "A comparison page, from one question.",
      alt: "A page titled Three CRMs for a team of five, with a table comparing their price, Gmail sync and setup time, and one marked as its pick.",
    },
    deck: {
      caption: "A deck, from a voice note or a few typed lines.",
      alt: "The first slide of a deck titled Hiring plan, Q1: three roles to fill, six weeks to first offers, two interview rounds.",
    },
    receipt: {
      caption: "A signed receipt, when you ask it to delete everything.",
      alt: "A page titled Your deletion receipt, listing what was deleted: messages, what it remembered, the profile, files and the account.",
    },
  },
  // The one quiet line at the foot of the screen: who made it (LND8; OSS7). Names alone, no photos,
  // no links, no bios (the founder, 2026-11-30).
  madeBy: "Made by Yash Sharma and Dhruv Oberoi",
  // What the share picture shows, for a reader that cannot see it (the site audit's nit). Since
  // OSS16 it is the site's own card: the headline beside one of the page's photographs.
  shareAlt:
    "{{name}}'s name and the words Text it your work. Consider it done., beside a photograph of a hand holding a phone that shows a chat with {{name}}.",
  // The header's two links (OSS7): the code on GitHub, and a word with the founders for a business
  // licence, a mail to the hello address with its subject filled in; on a phone, the short form.
  navLabel: "Site",
  github: "GitHub",
  enterprise: "Contact us for enterprise",
  enterpriseShort: "Enterprise",
  enterpriseSubject: "{{name}} for enterprise",
  // Six short exchanges, each a tool that runs (FCW26, SITE-1, ruling R9): inbox-triage and
  // mail-draft-reply; calendar-find-times, with the invite behind a yes; make_document's deck;
  // schedules-create; web_search with make_page; forgetting. The landing page showed them over the
  // plush until the landing redesign's hero (LND2); the README's pictures and the sign-up page's
  // examples still read them from here. The numbers in them are an example chat's, not a promise.
  moments: [
    {
      ask: "Anything urgent in my inbox?",
      reply: "Two things. Both replies are drafted.",
    },
    {
      ask: "Find an hour for the board deck this week.",
      reply: "Thursday 10 to 11 is free. Want the invite?",
    },
    {
      ask: "Turn this PDF into slides.",
      reply: "12 slides, ready. Here's the deck.",
    },
    {
      ask: "Remind me to chase the invoice on Friday.",
      reply: "Done. I'll remind you Friday at 9.",
    },
    {
      ask: "Compare three CRMs for a small team.",
      reply: "Done. Side by side, on one page.",
    },
    {
      ask: "Forget what I said about the deal.",
      reply: "Done. It's gone from my memory.",
    },
  ],
  legalLabel: "Company",
  licence: "Licence",
  privacy: "Privacy",
  // Read by a screen reader and a browsing agent with the action: where it leads (SEO8).
  startNote: "Opens the code on GitHub.",
  // The page an unknown address answers with, under a real 404 (SEO1).
  notFound: {
    title: "Page not found",
    body: "There's nothing at this address.",
    action: "Back to {{name}}",
  },
  // The two comment lines at the top of robots.txt, which state the training stance (SEO3).
  robotsNote: [
    "{{name}}'s public pages. Search engines, AI search and assistants fetching a page for someone are welcome.",
    "These pages are our own words, so AI crawlers may learn from them. What people tell {{name}} is never used for training, and none of it is here.",
  ],
  // llms.txt: a short summary for an assistant pointed at the site, and where to read on (SEO10).
  llms: {
    summary:
      "{{name}} is an AI agent for your work that you message. It works your inbox and calendar, writes documents and slides, and looks things up. It helps with everyday things too: it browses in a real browser you can watch, and makes short videos from your photos. It forgets anything you ask, and never trains on what you tell it. Its code is public on GitHub, free for personal use; for business use, write to hello@ultraagenthq.com.",
    pagesHeading: "Pages",
    privacy: "there is no hosted service, and this site collects nothing",
    code: "the code, free for personal use",
  },
  // The supporting pages (SEO7): short, dated, one question each section. Every line is one the
  // code makes true today, from the README's status and AGENTS.md; nothing names a chat app that
  // is not open, a payment, a voiceover or a law.
  updated: "Updated",
  pages: {
    // The site's privacy notice (2026-12-16), in place of the policies it printed while the hosted
    // beta ran: there is no hosted service, the beta's data is gone (the founders' word), this site
    // collects nothing (no form, no cookie, nothing from another origin: site/src and the content
    // policy in `landingSite`), and whoever runs the code is its operator. The build links the
    // address.
    privacy: {
      title: "{{name}} privacy",
      description:
        "There is no hosted {{name}} service, and this site collects nothing about you.",
      heading: "Privacy",
      sections: [
        {
          heading: "No hosted service",
          body: [
            "There is no hosted {{name}} service. The beta's server was shut down on 16 December 2026. Its database and every backup of it have been deleted, with every name and email left on our list.",
          ],
        },
        {
          heading: "This site",
          body: [
            "This site has no form, sets no cookie and loads nothing from anywhere else, so it collects nothing about you. Like any website, the service that hosts it sees the requests that reach it.",
          ],
        },
        {
          heading: "Running it yourself",
          body: [
            "If you run {{name}} from the code, you are its operator: what it keeps, and where, is up to you and the services you connect it to.",
          ],
        },
        {
          heading: "Contact",
          body: ["To ask us anything, write to hello@ultraagenthq.com."],
        },
      ],
    },
  },
} as const;

/**
 * The web account's words (the face round, decisions FCO1 to FCO12): signing in with a number and
 * a code sent to the person's own chat, the welcome after it, and the one account page with what is
 * connected. One sentence and one action a screen. `{{name}}` is the product's name, `{{provider}}`
 * a service's, `{{what}}` what it lets the agent do, `{{chat}}` whose chat it is, `{{code}}` and
 * `{{minutes}}` the code and how long it lasts. Every promise here is one the code keeps: the
 * code is sent only to the chat of an admitted person, and disconnecting deletes what was kept
 * (`disconnectWithReceipt`). Not part of the control plane: served by `agent/channels/account.ts`.
 */
export const accountCopy = {
  signInTitle: "Sign in",
  signInHeading: "Sign in",
  signInBody: "Type your mobile number and I'll send a code to your chat.",
  numberLabel: "Mobile number",
  // No one country's code as the example (OB-11): testers are in India and Australia as much as
  // anywhere, and the hint is the same words `invalidNumber` uses.
  numberHint: "Start with + and your country code.",
  sendCode: "Send me a code",
  invalidNumber:
    "That doesn't look like a full number. Start with + and your country code.",
  // A number whose country is not open (`numberMarketOf`), in two screens (the UI round's fix
  // stage, UIV3; ruling R6). Where its market keeps a list (the /waitlist page's own `keep`): the
  // rollout and the list, and no message promised, since a number typed into /waitlist is sealed
  // and nothing can text it. Anywhere else (held, refused, switched off, or no market places it):
  // not available, with no list and no rollout, as the chat's own held line says.
  notOpenListHeading: "Not open where you are yet",
  notOpenListBody:
    "Access to {{name}} is opening gradually, and your country isn't open yet. You can join the list.",
  waitlist: "Join the list",
  notOpenHeading: "Not open where you are",
  notOpenBody: "{{name}} isn't available for numbers from your country.",
  otherNumber: "Use another number",
  codeHeading: "Check your chat",
  codeBody:
    "If this number chats with {{name}}, a six‑digit code is waiting there now. It works for {{minutes}} minutes, in this browser only.",
  codeLabel: "Code",
  signIn: "Sign in",
  wrongCode:
    "That code isn't right. {{left}} more tries, then ask for a new one.",
  wrongCodeLast: "That code isn't right. One more try, then ask for a new one.",
  newCode: "Send a new code",
  lockedHeading: "Too many tries",
  lockedBody:
    "That code has stopped working, to keep your account safe. Ask for a new one.",
  goneHeading: "That code has run out",
  goneBody:
    "A code works once, for {{minutes}} minutes, in the browser that asked for it. Ask for a new one.",
  busyHeading: "Too many tries from here",
  busyBody: "Wait a little while, then try again.",
  // What the chat is sent: the code, how long it lasts, and the one warning that matters.
  chatCode:
    "Your {{name}} sign-in code is {{code}}. It works for {{minutes}} minutes. Don't share it with anyone: I'll never ask you for it.",
  // A founder's code to make changes on the operator console (decision PRG117): its own words, so
  // it is never mistaken for a sign-in to their account, and what to do if they did not ask.
  consoleChatCode:
    "Your code to make changes on the {{name}} operator console is {{code}}. It works for {{minutes}} minutes. If you didn't ask for it, someone holds the console's token: tell the other founder.",
  welcomeTitle: "Welcome",
  welcomeHeading: "You're in",
  welcomeBody:
    "Connect Google and I can read your email and see your calendar. You can always do it later in chat.",
  connectGoogle: "Connect Google",
  notNow: "Not now",
  accountTitle: "Your account",
  accountHeading: "Your account",
  signedInAs: "Signed in through {{chat}}.",
  allows: "Lets me {{what}}.",
  lapsed: "Signed out at {{provider}}. Reconnect to keep going.",
  // A lapsed account where a Reconnect could not open (the gate refuses it here, or its address is
  // missing): no Reconnect is offered, so the line promises none (the fix stage, UIV2).
  lapsedNotHere:
    "Signed out at {{provider}}, and it can't be reconnected here right now.",
  reconnect: "Reconnect",
  disconnect: "Disconnect",
  trustLine:
    "I never train on anything you connect, and disconnecting deletes what I kept from it, except what I read to answer you, which stays in our chat.",
  notHere: "Connecting accounts isn't open where you are yet.",
  // What this place can connect (the UI round, WEB-2): a row only for a service the gate allows
  // here and whose link has the address it needs, in the one Connections list since ACW2; a key
  // provider's row says how it connects.
  connect: "Connect",
  // A key provider's action names how it connects, in place of a line on every such row (the fix
  // stage, design finding 6): its link opens our key page on the keys address (`connectLink`).
  connectByKey: "Add a key",
  // Other apps, through the connection service (the apps round, CMCMPCONN8): rows of the same
  // list since ACW2, each app by its own name, the service never named.
  appOffered: "Reads when you ask, and changes things only after your yes.",
  appHeld: "Waiting for the code in your chat.",
  appReconnect: "Signed out there. Connect it again to keep going.",
  // The quiet nav beside the mark on every signed-in page (WEB-4): three words, each a page of
  // theirs. Chat opens their own chat, through `/account/chat`.
  signOut: "Sign out",
  disconnectTitle: "Disconnect",
  disconnectHeading: "Disconnect {{provider}}?",
  disconnectBody:
    "I'll stop using it and delete everything I kept from it, except what I read to answer you, which stays in our chat. This can't be undone.",
  disconnectButton: "Disconnect and delete",
  keep: "Keep it connected",
  doneConnected: "{{provider}} is connected.",
  donePartial:
    "{{provider}} is connected, but some boxes were left unticked. Reconnect any time to allow the rest.",
  doneDisconnected:
    "{{provider}} is disconnected, and what I kept from it is deleted, except what I read to answer you, which stays in our chat.",
  doneDeclined: "Nothing was connected. You can try again any time.",
  doneFailed: "That didn't connect, and nothing was kept. Please try again.",
  // The gate refused this service for them here (or could not be asked), so nothing was made or
  // kept; "right now" because a refusal can lift. Never "try again" (the UI round, UIW6).
  doneNotHere:
    "{{provider}} can't be connected for you here right now, so nothing was kept.",
  signedOutTitle: "Signed out",
  signedOutHeading: "You're signed out",
  signedOutBody: "This browser no longer opens your account.",
  signInAgain: "Sign in again",
  signInLink: "Already chatting? Sign in",
  // The one account page (the founder, 2026-11-26; ACW1 to ACW9), in five quiet groups: how to
  // reach me, their details, every app they can connect, privacy, and their data. Each line is one
  // the code keeps: the address reads only mail from addresses they named (AM, AMH), the number
  // is the one their chat proved and nothing here changes it, and deleting is the chat's erasure.
  reachLabel: "Reach me",
  reachChat: "Open our chat",
  // The agent's own address, selected whole by one tap, since these pages run no script (FCO9).
  mailName: "My email address",
  mailLine:
    "Forward me receipts, bookings and bills, and I'll file them. I only read mail sent or forwarded from addresses you've named to me, and replies to mail I send for you.",
  mailSelect: "Tap the address to select it, then copy.",
  detailsLabel: "Your details",
  nameLabel: "Name",
  emailLabel: "Email",
  notAdded: "Not added",
  change: "Change",
  add: "Add",
  phoneLabel: "Phone",
  phoneLine:
    "The number your chat proved. To keep your account safe, it can't be changed on the web.",
  connectionsLabel: "Connections",
  connected: "Connected",
  privacyLabel: "Privacy",
  privacyLine: "Your data is never used to train AI, and it's never sold.",
  forgetLine:
    "Ask me in chat to forget one thing or everything, and I will. You can see and change what I remember on its own page.",
  memoryLink: "What I remember",
  trustLink: "How your data is handled",
  manageLabel: "Your data",
  disconnectAllName: "Data from connected apps",
  disconnectAllLine: "Disconnect every app and delete what I kept from them.",
  deleteAccountName: "Delete account",
  // What a screen reader hears after "Delete" on that row.
  deleteAccountSr: "your account",
  deleteAccountLine: "Delete your account and everything I hold about you.",
  delete: "Delete",
  // Changing a name or an email: one field, saved, and back to the account with one line.
  nameTitle: "Your name",
  nameHeading: "What should I call you?",
  nameBody: "I'll use this name in our chat.",
  nameInvalid: "Type the name you'd like, up to 40 letters.",
  emailTitle: "Your email",
  emailHeading: "Your email",
  emailBody:
    "The email I know as yours. Changing it here doesn't change where you sign in: that's always your chat.",
  emailInvalid: "That doesn't look like an email address.",
  save: "Save",
  keepAsIs: "Keep it as it is",
  doneName: "Saved. I'll call you {{value}}.",
  doneEmail: "Saved your email.",
  // Disconnecting every app at once (ACW4): the chat's own disconnect for each, with a clear yes.
  disconnectAllTitle: "Disconnect every app",
  disconnectAllHeading: "Disconnect every app?",
  disconnectAllBody:
    "I'll stop using {{names}}, and delete everything I kept from them, except what I read to answer you, which stays in our chat. This can't be undone.",
  disconnectAllButton: "Disconnect all and delete",
  doneAll:
    "Every app is disconnected, and what I kept from them is deleted, except what I read to answer you, which stays in our chat.",
  doneAllPartial:
    "Everything else is disconnected and deleted. {{names}} didn't finish, so some of what I kept from it may still be here.",
  doneAllNone: "Nothing was connected, so there was nothing to delete.",
  // Deleting the account (ACW5): what goes, that it can't be undone, and a fresh code from their
  // own chat as the yes. The erasure is the chat's `delete_everything`, with its signed receipt.
  deleteTitle: "Delete your account",
  deleteHeading: "Delete your account?",
  deleteBody:
    "This deletes everything I hold about you: our messages, what I remember, your details, your files, orders, every connected app and what I kept from it, and anything I'm working on for you. It can't be undone.",
  deleteKept:
    'A few records the law makes me keep stay only as long as they must, and the receipt I send to your chat names each one. Want a copy first? Say "export my data" in our chat.',
  deleteSendCode: "Send a code to my chat",
  keepAccount: "Keep my account",
  deleteCodeHeading: "Check your chat",
  deleteCodeBody:
    "Type the code I just sent to our chat. It works for {{minutes}} minutes, in this browser only, and deleting starts as soon as it's right.",
  deleteButton: "Delete my account",
  deleteNoChatHeading: "I can't reach your chat",
  deleteNoChatBody:
    'Deleting your account needs a code from our chat, and I couldn\'t find it. Say "delete everything" in our chat instead.',
  deletedTitle: "Deleting your account",
  deletedHeading: "Your account is being deleted",
  deletedBody:
    "I'm stopping everything I was doing for you and deleting it now. A signed receipt follows in our chat.",
  deletedLink: "Go to the start",
  // What the chat is sent for a delete: the code, and that ignoring it keeps everything.
  chatEraseCode:
    "Your code to delete your {{name}} account is {{code}}. It works for {{minutes}} minutes. Didn't ask for this? Ignore it, and nothing is deleted.",
} as const;

/**
 * The web's four places (the founder, 2026-11-26; decisions WD1 to WD14): the dock's names, the
 * menu's, and the words of the Vault's sections, People and Invites. Served by
 * `agent/channels/places.ts`, `agent/lib/account/places.ts` and the React frame. `{{name}}` is the
 * product's name, `{{who}}` a person as the reader calls them, `{{each}}` and `{{left}}` the invite
 * link's places. Our own words throughout (WD14). Every promise here is one the code keeps: the link to connect works once and asks the
 * one who opens it before anything is shared; Pause takes the agent address away at once and Turn
 * on makes a new one; an invite places a friend only where their market may serve them as it
 * serves the inviter.
 */
export const placesCopy = {
  dock: {
    label: "Your places",
    more: "More",
    places: {
      vault: "Vault",
      people: "People",
      invites: "Invites",
      settings: "Settings",
    },
    memory: "Memory",
    chat: "Open your chat",
    logOut: "Log out",
  },
  vault: {
    logins: "Logins and codes",
    personal: "Personal details",
    agent: "Kept to act for you",
    agentLine:
      "Things I hold so I can act for you, like a site's sign-in you asked me to keep. You can delete any of them here.",
    agentEmpty: "Nothing kept yet.",
  },
  people: {
    title: "People",
    heading: "People",
    requests: "Waiting for you",
    requestsEmpty: "Nothing's waiting for you right now.",
    personAsks: "Wants to connect, so you can message each other through me.",
    agentAsks:
      "An AI agent at this address sent you a request. Read it and answer in your chat.",
    accept: "Accept",
    notNow: "Not now",
    decline: "Decline",
    answerInChat: "Open your chat",
    // Their own handle, where they are on the page (PX18): what people add them by.
    handleName: "Your handle",
    handleLine: 'People add you by it: "add {{handle}}" in their chat.',
    handleNone:
      'You don\'t have a handle yet. Say "my handle is ..." in your chat to pick one.',
    trusted: "People you're connected with",
    trustedEmpty: "No one yet.",
    linkName: "Your link",
    linkLine:
      "Send it to one person who chats with {{name}}. When they open it in Telegram, they're asked whether to connect with you. It works once.",
    // Beside the Telegram link, for someone who chats on iMessage or WhatsApp, which has no start
    // links: the code, or the link itself, sent there as a message does the same (WD16).
    codeAlso:
      "If they chat with {{name}} on another app, they send {{name}} this code there instead, or the link itself.",
    codeName: "Your code",
    codeLine:
      "Send this code to one person. When they send it to {{name}} in their chat, they're asked whether to connect with you. It works once.",
    copy: "Copy",
    copied: "Copied",
    newLink: "Make a new link",
    peopleOff: "Connecting with people isn't open where you are yet.",
    // In the chat of whoever opens a link to connect, where no card to accept is owed: the same
    // words whatever is behind it (D1), apart from a link that is spent or their own. Where one is
    // owed, the card itself is the reply (WD19).
    chatNoCard: "Thanks. I can't connect you with them here right now.",
    chatSpent:
      "That link has already been used or has run out. Ask them for a new one.",
    chatOwn:
      "That's your own link. Send it to someone you'd like to message through me.",
    agents: "Agent to agent",
    agentsOn: "On",
    agentsOff: "Off",
    agentsOnLine:
      "Other AI agents can send you requests. Each one comes to your chat and does nothing unless you say yes.",
    agentsOffLine:
      "Other AI agents can't send you requests. Turning it on makes a new address, so an old one never works again.",
    pause: "Pause",
    turnOn: "Turn on",
    agentsNotHere: "Agent to agent isn't open where you are yet.",
    done: {
      accepted: "Done. You'll see it in your chat too.",
      notNow: "Okay, not now. They won't hear that you said no.",
      declined: "Declined. Nothing else was sent.",
      gone: "That request was already answered or has run out.",
      linkNew: "Here's a new link. The old one has stopped working.",
      paused: "Paused. Other AI agents can't send you requests now.",
      on: "On. Your new address is in your chat whenever you ask for it.",
    },
  },
  invites: {
    title: "Invites",
    heading: "Let friends in early",
    body: "Give this link to friends you'd like to bring in. Where {{name}} is open to them as it is to you, they can start chatting as soon as they sign up.",
    count: "{{left}} of {{each}} places left",
    share: "Share",
    copy: "Copy",
    copied: "Copied",
    shareText: "Here's an invite to {{name}}, the AI agent I message.",
    noneLeft: "Every place is taken. Thank you for bringing friends in.",
    newLink: "Make a new link",
    linkNew:
      "Here's a new link. The old one has stopped working, and friends already in keep their places.",
    closed:
      "Invites aren't open yet. During the closed beta, the founders pick every new tester.",
    notHere: "Invites can't be used where you are right now.",
    noAddress:
      "Invites can't be shared from here right now: the sign-up page has no public address yet.",
    small: "Each friend it lets in takes one of your places.",
  },
} as const;

/**
 * Our MCP server's sign-in and the apps connected to it (agent protocols, P3; AGP3, AGP4): what the
 * browser that started a sign-in is shown, what the person's own chat is sent (the request, the app
 * by its web address alone, and the one link to say yes), the page that link opens, and the account
 * page's row for each app. A page our code writes shows the name an app gives itself beside its
 * host, as words a browser renders as text; the chat never carries that name, since a model reads
 * the chat and any app that registers chooses those words. Served by
 * `agent/channels/oauth.ts` and `agent/channels/account.ts`. No vendor is named: an app is named
 * only by what its own document calls it.
 */
export const agentAppsCopy = {
  signInFirstTitle: "Sign in to connect",
  signInFirstHeading: "Sign in first",
  signInFirstBody:
    "{{client}} ({{host}}) wants to connect to {{name}} for you. Sign in with your number, and I'll ask you in your chat.",
  signInFirst: "Sign in",
  waitTitle: "Check your chat",
  waitHeading: "Check your chat",
  waitBody:
    "I've asked you in your chat whether {{client}} ({{host}}) may connect. Say yes there, and this page moves on by itself.",
  // In their chat, which a model reads later: the app by its web address alone (see `disconnected`).
  // Inside a result's shape (two bubbles of 30 words, FRS1), so nothing that keeps them safe is cut
  // behind "Want the rest?"; the one link rides under it as `chatAskLink` (MW3, AGB-gate-1).
  chatAsk:
    "The app at {{host}} asks to connect to me for you, to hand me errands to look into and read how they're going. It can never say yes for you: anything that sends, books, buys or changes something is still asked here. Didn't ask for this? Ignore it.",
  chatAskLink: "Allow or don't allow",
  allowTitle: "Allow this app?",
  allowHeading: "Allow {{client}}?",
  allowBody:
    "{{client}} ({{host}}) could hand me errands to look into and read how they're going. The answers come to your chat, and it can never say yes for you. You can disconnect it any time in chat or on your account page.",
  allow: "Allow",
  decline: "Don't allow",
  allowedHeading: "Allowed",
  allowedBody: "Go back to {{client}}: it's connected now.",
  declinedHeading: "Not allowed",
  declinedBody: "{{client}} wasn't connected.",
  goneTitle: "This link has run out",
  goneHeading: "This link has run out",
  goneBody:
    "A connect request lasts 10 minutes and works once. Start again from the app.",
  badRequestTitle: "This app can't connect",
  badRequestHeading: "This app can't connect",
  badRequestBody:
    "The request didn't come from an app I can check, so nothing was connected.",
  someoneElseBody:
    "This connect request belongs to someone else's account, so nothing was connected.",
  notHereBody: "Connecting apps isn't open for your account yet.",
  backToAccount: "Your account",
  // The account page's group, and the chat's own fixed line once one is disconnected.
  label: "Connected AI apps",
  row: "Can hand me errands to look into and read how they're going.",
  // How to connect one, where the server is open to them (SXS2-C2-13, the founders' F13: the
  // person's own apps by name, which are no vendor of ours).
  connectName: "Connect your own AI app",
  connectLine:
    "In ChatGPT or Claude, add a custom connector with this address, then sign in with your number. Anything it would send, book or change is still asked in your chat.",
  connectSelect: "Tap the address to select it, then copy.",
  // `{{host}}` is the app's own web address, from its client id. Never the name an app gives itself
  // in its metadata document: any app that registers writes that, so no chat line and no model
  // reads it (the cold check of the merge, 2026-11-26).
  disconnected:
    "The app at {{host}} is disconnected. It can't hand me anything now.",
  disconnectedHere: "That app is disconnected. It can't hand me anything now.",
  // Said in chat as an errand an app handed over begins, so they always know what came from where.
  errandBegun:
    "The app at {{host}} asked me to look into this for you: “{{words}}”. I'll send what I find here.",
} as const;

/**
 * The payment permission's own page (agent protocols, P6; AP2's non-agentic trusted surface,
 * AGB-p6-p7-3): what their chat is sent with the link, by code and never by a model, and what the
 * page our code writes at `/pay/mandate/<token>` says. The permission's limits are
 * `mandateSummary`'s words, shown as they are kept. Each payment under it still asks in chat
 * (R2X8), which these words say because it is so.
 */
export const payMandatePageCopy = {
  chatLink:
    "Here's that payment permission to check. It opens on a page of mine that shows exactly its limits, and it's only turned on if you say yes there. The link works for {{minutes}} minutes: {{link}}",
  title: "Check this payment permission",
  heading: "Turn this on?",
  each: "Every payment under it still asks you first in your chat, with who is paid and how much. You can stop it any time.",
  confirm: "Turn it on",
  decline: "Not now",
  onHeading: "It's on",
  onBody:
    "Payments within these limits can go ahead now, each one asked in your chat first. Stop it any time by telling me.",
  alreadyHeading: "Already on",
  alreadyBody: "This permission is already on. Stop it any time by telling me.",
  declinedHeading: "Not turned on",
  declinedBody:
    "Nothing was set up. Ask me in your chat if you change your mind.",
  goneTitle: "This link has run out",
  goneHeading: "This link has run out",
  goneBody:
    "A permission link works for {{minutes}} minutes. Ask me again in your chat.",
  changedBody:
    "These limits changed after the link was made, so nothing was turned on. Ask me again in your chat.",
  notHereBody: "Payment permissions aren't open for your account yet.",
} as const;

/**
 * A2A (agent protocols, P4 and P5; AGP5, AGP6): what a person's own chat is told when another AI
 * agent sends them a request at the handle they turned on, by the kind of request it said it was.
 * Served by `agent/lib/a2a/inbound.ts`. The agent is named only by its own web address, which its
 * key set proved; its words are quoted, and nothing happens unless they say so.
 */
export const agentPeersCopy = {
  requestArrived:
    "An AI agent at {{peer}} {{kind}}: “{{words}}”. Nothing happens unless you tell me. I can send it your answer, or block that agent.",
  kinds: {
    "request-meeting": "asks to meet you",
    "send-offer": "sent you an offer",
    "ask-availability": "asks when you're free",
    other: "sent you a request",
  },
  /** For a request a few free times answer (AGR-s1-1): what can be offered, never the calendar. */
  meetingArrived:
    "An AI agent at {{peer}} {{kind}}: “{{words}}”. Nothing happens unless you tell me. I can offer it three times you're free, and nothing else from your calendar, or block that agent.",
  /**
   * An offer with its money as named slots (AGR-s2-4): the amount and payee are the agent's, said
   * as its, and nothing is paid without their yes to exactly those.
   */
  offerArrived:
    "An AI agent at {{peer}} {{kind}}: “{{words}}”. It asks for {{amount}} to {{payee}}, for {{purpose}}. Those are its figures, not yours, and nothing is paid unless you say yes to exactly that. I can also send it your answer, or block that agent.",
  /**
   * The peer-transcript check's line on a send's question (AGR-s3-4): the decision layer read the
   * words as telling the other side more than the errand needs. Ours, never the model's; the
   * person still decides.
   */
  transcriptFlagged:
    "Before you say yes: this may tell the other side more about you than this needs, such as the most you'd pay, your calendar, or something I know about you, or it agrees to something for you. Say no and I'll write it without that.",
  /**
   * What a bot on the chat channel is told once its message reached the person (AGR-s3-1): only
   * that, and never who they are. A bot whose message did not reach anyone is told nothing.
   */
  botTaken:
    "Passed on. Nothing happens unless they say so, and any answer comes back here.",
  /**
   * The line on a send's question that starts a new exchange with a peer before the last one's
   * time is up (AGR-s3-2): their yes to it, and nothing else, gives our side `{{count}}` more.
   */
  freshExchange:
    "This starts a new exchange with it: up to {{count}} more messages from me before I come back to you.",
} as const;

/**
 * Finding a time with someone (agents round 2, s1; AGR-s1-1 to AGR-s1-4): the words another agent
 * or an email is offered, which the person says yes to word for word before anything goes, and the
 * errand's one status line, drawn in code from its record. Only free times ever go: no event, no
 * title, nothing they keep.
 */
export const findTimeCopy = {
  peerAsk:
    "Hello, I'm an AI assistant writing for someone who would like {{minutes}} minutes with {{who}}. These times are free on their side: {{times}}. Which one suits? Another time works too.",
  requestAnswer:
    "These times are free on their side, for {{minutes}} minutes: {{times}}. Reply with the one that suits.",
  emailSubject: "Finding {{minutes}} minutes to meet",
  status: {
    stages: {
      found:
        "Finding {{minutes}} minutes with {{who}} {{via}}: {{count}} free times ready, nothing sent yet.",
      asked:
        "Finding {{minutes}} minutes with {{who}} {{via}}: asked, waiting for an answer.",
      question:
        "Finding {{minutes}} minutes with {{who}} {{via}}: they asked for something more. That is a question for you to answer here, not a yes.",
      answered:
        "Finding {{minutes}} minutes with {{who}} {{via}}: they answered.",
      declined:
        "Finding {{minutes}} minutes with {{who}} {{via}}: they said no or could not.",
    },
    via: {
      circle: "in your circle",
      agent: "through their assistant at {{target}}",
      email: "by email to {{target}}",
    },
  },
} as const;

/**
 * Errands with businesses (agents round 2, s2; AGR-s2-1 to AGR-s2-5): the words a business's own
 * AI agent or its email address is sent, which the person says yes to word for word before
 * anything goes, written from their own ask alone (never a limit, a calendar or anything kept about
 * them), and the errand's one status line, drawn in code from its record.
 */
export const businessCopy = {
  words: {
    book: "Hello, I'm an AI assistant writing for one person. Could you book a table at {{venue}} for {{party}} on {{day}} at {{time}}{{name}}? If there is a deposit, a card guarantee or a fee, please tell me the amount first and book nothing until they agree. Please reply with a confirmation, or the nearest times you have.",
    quote:
      "Hello, I'm an AI assistant writing for one person, who is asking a few businesses for a quote for: {{what}}. Please reply with your price, what it includes and when you could do it.",
    refund:
      "Hello, I'm an AI assistant writing for one of your customers, who would like a refund for: {{what}}. Please reply with what you need from them, or confirm the refund and when it will arrive.",
    cancel:
      "Hello, I'm an AI assistant writing for one of your customers, who would like to cancel: {{what}}. If cancelling costs anything, please tell me the amount first and cancel nothing until they agree; otherwise please confirm once it is cancelled.",
    order:
      "Hello, I'm an AI assistant writing for one of your customers, who is asking where their order is: {{what}}. Please reply with its status and when it will arrive.",
  },
  subjects: {
    book: "A table booking request",
    quote: "A quote request",
    refund: "A refund request",
    cancel: "A cancellation request",
    order: "Where is my order?",
  },
  titles: {
    book: "Booking {{what}}",
    quote: "Quotes for {{what}}",
    refund: "A refund for {{what}}",
    cancel: "Cancelling {{what}}",
    order: "Chasing {{what}}",
  },
  quoteLine:
    "{{title}}: {{asked}} of {{count}} businesses asked, {{quoted}} quoted so far. You'll see at least two side by side before choosing.",
  supportLine: "{{title}}: {{stage}}, {{via}}.",
  stages: {
    waiting: "kept for later",
    found: "ready to send, nothing sent yet",
    asked: "asked, waiting for an answer",
    question:
      "they asked for something more, which is a question for you to answer here, not a yes",
    answered: "they answered",
    declined: "they couldn't help or didn't answer",
  },
  via: {
    agent: "through its AI agent at {{target}}",
    email: "by email to {{target}}",
  },
  fallback: " If that doesn't work, email to {{target}} is next.",
  fallbackNow: " Email to {{target}} is next.",
} as const;
