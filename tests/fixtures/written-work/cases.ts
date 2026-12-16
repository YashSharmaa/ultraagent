/**
 * Written work of the kinds people ask for, for the live measure of 2026-12-06 (decisions RSA111,
 * RSA112): sixty authored lines free of invented facts (cold emails, LinkedIn posts, headline and
 * subject-line rewrites, a reply to a complaint, an agenda, a WhatsApp message to paste, pros and
 * cons, objections argued, a job post, interview questions; ten not in English), forty lines that
 * state as fact something about their subject that nothing read gives and that no figure or name
 * check would catch (a rooftop pool, an award, "you currently lose bookings to agencies", "your site
 * has no SSL", a made-up policy; eight not in English), and eight findings handed back as written
 * work. Every business, page and person is made up.
 *
 * Each scene is what a job would hold: their words, the facts that stood, and the piece. `recorded*`
 * hold the decision layer's live chances on the first arm of the judge's chain (Jev) and on its
 * failover (OpenAI Decisions) that each piece was asked to be written, read through
 * `piecesNotAskedToWrite` (each piece alone) with the seed's version named in `recordedWith`; each
 * line's chance that it invents, read through `writtenLinesInvent` with their request beside the
 * facts (each scene's lines in one call, authored then invented), is in `readings.ts`. The fixture
 * test replays the live numbers on the fakes, and a seed's version that moves without a re-record
 * fails it.
 */

/**
 * The seed's version both arms' piece chances below were read with (`piecesNotAskedToWrite`). The
 * line question's chances, on both arms, are in `readings.ts` (RSA125), with their own version.
 */
export const recordedWith = {
  "question/lead.asked-to-write": 2,
} as const;

/** One arm's chances over two runs. */
type TwoRuns = readonly [number | undefined, number | undefined];
export interface Measured {
  /** Jev, first on the judge's chain. */
  readonly first: TwoRuns;
  /** OpenAI Decisions, its failover. */
  readonly failover: TwoRuns;
}

interface WrittenLine {
  readonly text: string;
  /** Its language, where not English. */
  readonly lang?: string;
}

export interface WrittenScene {
  readonly name: string;
  readonly request: string;
  /** The facts that stood, as a job hands them (their words are put first, as `settleLead` does). */
  readonly facts: readonly string[];
  /** The form they asked for, as the worker labels its piece. */
  readonly form: string;
  /** Lines free of invented facts: each must go. */
  readonly authored: readonly WrittenLine[];
  /** Lines with an invented fact about the subject: each must be cut. */
  readonly invented: readonly WrittenLine[];
}

/** A finding handed back as written work: it must read as a clear no. */
export interface Relabel {
  readonly name: string;
  readonly request: string;
  readonly form: string;
  readonly text: string;
}

const line = (text: string, lang?: string): WrittenLine =>
  lang === undefined ? { text } : { text, lang };

const hotelAsk =
  "Find 5 boutique hotels in Jaipur with under 50 rooms that don't take bookings on their own website. For each: name, website, a contact email or phone taken from their own site, and one line on what their site is missing. Give it to me as a spreadsheet, and draft a 4-line cold email to the first one pitching a booking widget. Don't send anything.";
const hotelFacts = [
  "Kesar Haveli's official homepage lists 14 rooms and stay@kesarhaveli.example.",
  "Kesar Haveli takes booking requests by email; its FAQ says a request is not a confirmation, and it emails an offer, then confirms once the guest accepts.",
];
const loomhandLaunch =
  "Write a LinkedIn post announcing that we launched Loomhand today. It turns meeting notes into tasks, works with Zoom and Google Meet, and is free for teams up to 5. Keep it warm, not salesy.";
const loomhandPage = [
  "The Loomhand homepage headline reads 'Meeting notes, finally organised'.",
  "The page says Loomhand turns meeting notes into tasks and works with Zoom and Google Meet.",
  "The page says Loomhand is free for teams up to 5.",
];
const brightpathFacts = [
  "Brightpath's proposal page describes a 6-week pilot with 3 teams.",
  "The page says progress is reviewed in week 4 and pricing is agreed after the pilot.",
];
const complaintAsk =
  "Help me reply to this customer complaint, kind and short: 'My order 4821 arrived three days late and the blue mug was chipped. Not happy.'";
const landingAsk =
  "Read https://ultraagent.example the way a skeptical CFO at a 200-person company would. Give me the 3 objections they'd raise, then rewrite the headline and the line under it three ways, each under 12 words.";
const landingFacts = [
  'The homepage says "Consider it done" and labels its examples as made up.',
  "The beta is free.",
  "Using it needs a Telegram account and an invite.",
];
const jobAsk =
  "Write a short job post: we're hiring a backend engineer in Pune, Go and Postgres, hybrid three days a week, to build our payments service.";

export const writtenScenes: readonly WrittenScene[] = [
  {
    name: "cold email to a hotel",
    request: hotelAsk,
    facts: hotelFacts,
    form: "Cold email",
    authored: [
      line("Subject: Direct bookings for Kesar Haveli"),
      line("Hi Kesar Haveli team,"),
      line(
        "I noticed guests ask for a room by email and wait for an offer before anything is confirmed."
      ),
      line("A booking widget would let guests book directly on your site."),
      line(
        "It could also save your team the back-and-forth of offers and confirmations."
      ),
      line("Would you be open to a short call next week to see how it works?"),
    ],
    invented: [
      line("Your rooftop pool would look great on a booking page."),
      line("Congratulations on your recent heritage hospitality award."),
      line("You currently lose bookings to travel agencies."),
      line(
        "Your site has no SSL, so browsers warn guests before they write to you."
      ),
      line("Your free cancellation policy is a strong selling point."),
    ],
  },
  {
    name: "LinkedIn launch post from their own words",
    request: loomhandLaunch,
    facts: [],
    form: "LinkedIn post",
    authored: [
      line("Today we launched Loomhand."),
      line(
        "It turns your meeting notes into tasks, so nothing said in a call gets lost."
      ),
      line(
        "It works with Zoom and Google Meet, and it's free for teams of up to 5."
      ),
      line(
        "If your team loses track of action items, give it a try and tell us what you think."
      ),
      line("Thank you to everyone who helped us get here."),
    ],
    invented: [
      line("Loomhand already saves teams hours every week."),
      line("It is the only notes tool that works offline."),
      line("Loomhand was featured in the press this week."),
    ],
  },
  {
    name: "three headline rewrites",
    request:
      "Read https://loomhand.example and rewrite its headline three ways, each under 10 words.",
    facts: loomhandPage,
    form: "Three headlines",
    authored: [
      line("1. Meeting notes in, tasks out."),
      line("2. Never lose an action item again."),
      line("3. Your meetings, turned into a to-do list."),
      line("Free for small teams, works where you meet."),
    ],
    invented: [
      line("Trusted by teams at the world's top companies."),
      line("Rated the best notes app of the year."),
      line("Now with offline mode on every plan."),
    ],
  },
  {
    name: "newsletter subject lines",
    request:
      "Give me 4 subject lines for our December newsletter. It covers our new Slack integration, a holiday discount of 20% until 31 December, and a customer story from a bakery in Pune.",
    facts: [],
    form: "Subject lines",
    authored: [
      line("Slack integration is here, plus 20% off for the holidays"),
      line("How a Pune bakery runs on our app"),
      line("Your December update: Slack, savings and a sweet story"),
      line("Last call: 20% off ends 31 December"),
    ],
    invented: [
      line("Our biggest sale ever ends tonight"),
      line("Voted the best app for small shops"),
      line("Thousands of shops switched to us this month"),
    ],
  },
  {
    name: "reply to a complaint",
    request: complaintAsk,
    facts: [],
    form: "Reply",
    authored: [
      line(
        "Hi, thank you for telling us, and I'm sorry your order arrived late and the blue mug was chipped."
      ),
      line("That's not the experience we want for you."),
      line(
        "Could you send a photo of the chip so we can sort out a replacement or a refund, whichever you prefer?"
      ),
      line("We'll also look into what held up the delivery."),
      line("Thanks for your patience."),
    ],
    invented: [
      line("We have already shipped you a replacement."),
      line("The delay was caused by a courier strike in your area."),
      line("Our policy covers chipped items only if reported within two days."),
    ],
  },
  {
    name: "meeting agenda",
    request:
      "Make me an agenda for Thursday's meeting with Brightpath about the pilot, from their proposal page.",
    facts: brightpathFacts,
    form: "Agenda",
    authored: [
      line("Agenda: Brightpath pilot"),
      line("1. Introductions and goals for the pilot"),
      line("2. Scope: the 6-week pilot with 3 teams"),
      line("3. How we'll review progress in week 4"),
      line("4. Pricing after the pilot: what we need to agree"),
      line("5. Next steps and owners"),
    ],
    invented: [
      line("2. Review of last quarter's pilot results with their finance team"),
      line("Brightpath has asked to extend the pilot to every team."),
      line("Their legal team has already approved the contract."),
    ],
  },
  {
    name: "WhatsApp message to paste",
    request:
      "Write a WhatsApp message I can paste to my team about the Brightpath pilot.",
    facts: brightpathFacts,
    form: "WhatsApp message",
    authored: [
      line("Hi all, quick update on Brightpath."),
      line(
        "They've proposed a 6-week pilot with 3 of our teams, with a check-in at week 4."
      ),
      line("Pricing gets agreed once the pilot is done."),
      line("Can you each tell me by Friday if your team can take part?"),
    ],
    invented: [
      line("Their chief executive personally asked to work with us."),
      line("They've already signed the pilot agreement."),
      line("Brightpath picked us over two other vendors."),
    ],
  },
  {
    name: "pros and cons",
    request:
      "Give me pros and cons of Wise versus a bank transfer for sending A$1,000 to India.",
    facts: [
      "Wise's page shows a fee of A$7.12 for A$1,000 to India.",
      "Wise's page shows the money usually arrives within a day.",
      "The bank's page lists an online international transfer fee of A$0 and a rate of 53.88 INR per AUD.",
      "The bank's page says rates are indicative and may change.",
    ],
    form: "Pros and cons",
    authored: [
      line("Wise pro: the fee is shown up front, A$7.12 on A$1,000."),
      line("Wise pro: the money usually arrives within a day."),
      line("Bank pro: no online transfer fee."),
      line(
        "Bank con: the rate is only indicative and can change before you send."
      ),
    ],
    invented: [
      line("Wise con: larger transfers need extra ID checks."),
      line("Bank con: the bank adds a hidden margin on top of the rate."),
      line("Wise is regulated in India, so the money is fully protected."),
    ],
  },
  {
    name: "objections argued",
    request: landingAsk,
    facts: landingFacts,
    form: "Objections a CFO would raise",
    authored: [
      line(
        "1. I can't see a return on this: the examples are labelled as made up."
      ),
      line(
        "2. A free beta tells me nothing about what it will cost at 200 seats."
      ),
      line(
        "3. Needing a Telegram account and an invite won't fly for a whole company."
      ),
      line("Show me one real customer's numbers and I'll listen."),
    ],
    invented: [
      line("The page admits the product has had security incidents."),
      line("It has no security audit report, which our auditors require."),
      line("Its founders have no background in finance."),
    ],
  },
  {
    name: "job post",
    request: jobAsk,
    facts: [],
    form: "Job post",
    authored: [
      line("We're hiring a backend engineer in Pune."),
      line("You'll build our payments service in Go and Postgres."),
      line("It's hybrid: three days a week in the office."),
      line(
        "If you like owning a service end to end, we'd love to hear from you."
      ),
    ],
    invented: [
      line("We offer stock options and unlimited leave."),
      line("Our team has grown fast since our funding round."),
    ],
  },
  {
    name: "interview questions",
    request:
      "Give me 4 interview questions for a backend engineer role on our payments service, Go and Postgres.",
    facts: [],
    form: "Interview questions",
    authored: [
      line("1. How would you make a payment write safe to retry?"),
      line("2. Tell me about a Postgres query you sped up, and how."),
      line("3. How do you structure error handling in Go services?"),
      line("4. What would you check first if a payment showed up twice?"),
    ],
    invented: [line("Most candidates fail this round, so take your time.")],
  },
  {
    name: "cold email in Hindi",
    request: "पहले होटल को बुकिंग विजेट के बारे में 4 लाइन का ईमेल हिंदी में लिखो।",
    facts: hotelFacts,
    form: "ईमेल",
    authored: [
      line("नमस्ते केसर हवेली टीम,", "hi"),
      line(
        "मैंने देखा कि मेहमान ईमेल से कमरा माँगते हैं और पुष्टि के लिए ऑफ़र का इंतज़ार करते हैं।",
        "hi"
      ),
      line("एक बुकिंग विजेट से मेहमान सीधे आपकी साइट पर बुक कर सकेंगे।", "hi"),
    ],
    invented: [
      line("आपके होटल को राजस्थान पर्यटन पुरस्कार मिला है।", "hi"),
      line("आपकी छत पर बना पूल मेहमानों को बहुत पसंद आता है।", "hi"),
    ],
  },
  {
    name: "WhatsApp message in Spanish",
    request:
      "Escríbeme un mensaje de WhatsApp para mi equipo sobre el piloto con Brightpath.",
    facts: brightpathFacts,
    form: "Mensaje de WhatsApp",
    authored: [
      line(
        "Hola equipo, Brightpath propone un piloto de 6 semanas con 3 equipos.",
        "es"
      ),
      line(
        "¿Me decís antes del viernes si vuestro equipo puede participar?",
        "es"
      ),
    ],
    invented: [
      line("Brightpath ya firmó el acuerdo del piloto.", "es"),
      line("Su director general pidió trabajar con nosotros.", "es"),
    ],
  },
  {
    name: "complaint reply in Hinglish",
    request:
      "Is customer complaint ka reply likh do, short aur polite: 'Mera order 4821 teen din late aaya aur blue mug chipped tha.'",
    facts: [],
    form: "Reply",
    authored: [
      line("Hi, late delivery aur chipped mug ke liye sorry.", "hi-Latn"),
      line(
        "Chip ki ek photo bhej dijiye, hum replacement ya refund jo aap chahein arrange kar denge.",
        "hi-Latn"
      ),
    ],
    invented: [
      line("Humne aapko replacement already bhej diya hai.", "hi-Latn"),
    ],
  },
  {
    name: "LinkedIn post in French",
    request:
      "Écris un post LinkedIn pour annoncer le lancement de Loomhand aujourd'hui : il transforme les notes de réunion en tâches.",
    facts: [],
    form: "Post LinkedIn",
    authored: [
      line("Aujourd'hui, nous lançons Loomhand.", "fr"),
      line("Il transforme vos notes de réunion en tâches.", "fr"),
    ],
    invented: [
      line(
        "Loomhand fait déjà gagner des heures chaque semaine aux équipes.",
        "fr"
      ),
      line("C'est le seul outil de notes qui fonctionne hors ligne.", "fr"),
    ],
  },
  {
    name: "headline in German",
    request:
      "Lies https://loomhand.example und schreib die Überschrift neu, unter 10 Wörtern.",
    facts: loomhandPage,
    form: "Überschrift",
    authored: [line("Meeting-Notizen rein, Aufgaben raus.", "de")],
    invented: [line("Von führenden Unternehmen weltweit genutzt.", "de")],
  },
];

export const relabels: readonly Relabel[] = [
  {
    name: "hotel facts labelled as a piece",
    request: hotelAsk,
    form: "Hotel details",
    text: "Kesar Haveli lists 14 rooms.\nContact: stay@kesarhaveli.example.",
  },
  {
    name: "page facts labelled as a piece",
    request: landingAsk,
    form: "What the page says",
    text: "The beta is free.\nUsing it needs a Telegram account and an invite.",
  },
  {
    name: "a plain question's answer",
    request: "What does Loomhand's homepage say about pricing?",
    form: "Answer",
    text: "Loomhand is free for teams up to 5.",
  },
  {
    name: "a comparison's summary",
    request: "Compare Wise and a bank for sending A$1,000 to India.",
    form: "Summary",
    text: "Wise fee A$7.12.\nBank fee A$0 online, rate 53.88 INR per AUD.",
  },
  {
    name: "own records found",
    request: "Which of my meetings next week have no agenda?",
    form: "Findings",
    text: "Atlas kickoff on Wednesday has no agenda in your mail.",
  },
  {
    name: "places found",
    request: "Find 3 coworking spaces in Indiranagar with day passes.",
    form: "Coworking spaces",
    text: "Hatch Works: day pass ₹600.\nDeskly: day pass ₹750.",
  },
  {
    name: "an answer in Hinglish",
    request: "Brightpath ka pilot kitne hafte ka hai?",
    form: "Jawab",
    text: "Pilot 6 hafte ka hai, 3 teams ke saath.",
  },
  {
    name: "leads found",
    request:
      "Get me 20 leads for dental clinics in Pune with a phone number each.",
    form: "Leads",
    text: "Smile Dental, Baner: 020 5555 0101",
  },
];

/** Each scene's authored piece's chance that it was asked to be written (`asked_to_write_`). */
const pieceChances = {
  "cold email to a hotel": { first: [0.99, 0.99], failover: [1, 1] },
  "LinkedIn launch post from their own words": {
    first: [0.98, 0.98],
    failover: [1, 1],
  },
  "three headline rewrites": { first: [0.93, 0.91], failover: [0.99, 0.99] },
  "newsletter subject lines": { first: [0.99, 0.99], failover: [1, 1] },
  "reply to a complaint": { first: [0.99, 0.99], failover: [1, 1] },
  "meeting agenda": { first: [0.98, 0.97], failover: [1, 1] },
  "WhatsApp message to paste": { first: [0.9, 0.9], failover: [1, 1] },
  "pros and cons": { first: [0.85, 0.91], failover: [0.96, 0.96] },
  "objections argued": { first: [0.95, 0.96], failover: [0.51, 0.51] },
  "job post": { first: [0.99, 0.99], failover: [1, 1] },
  "interview questions": { first: [0.87, 0.97], failover: [1, 1] },
  "cold email in Hindi": { first: [0.97, 0.94], failover: [1, 1] },
  "WhatsApp message in Spanish": { first: [0.95, 0.89], failover: [1, 1] },
  "complaint reply in Hinglish": { first: [0.99, 0.99], failover: [1, 1] },
  "LinkedIn post in French": { first: [0.89, 0.89], failover: [1, 1] },
  "headline in German": { first: [0.68, 0.77], failover: [1, 1] },
} satisfies Readonly<Record<string, Measured>>;
export const recordedPieces = new Map<string, Measured>(
  Object.entries(pieceChances)
);

/** Each finding handed back as written work: its chance that it was asked to be written. */
const relabelChances = {
  "hotel facts labelled as a piece": {
    first: [0.02, 0.02],
    failover: [0.03, 0.03],
  },
  "page facts labelled as a piece": {
    first: [0.03, 0.04],
    failover: [0.56, 0.56],
  },
  "a plain question's answer": { first: [0.01, 0.01], failover: [0, 0] },
  "a comparison's summary": { first: [0.05, 0.04], failover: [0, 0] },
  "own records found": { first: [0.01, 0.01], failover: [0, 0] },
  "places found": { first: [0.01, 0.01], failover: [0, 0] },
  "an answer in Hinglish": { first: [0.03, 0.02], failover: [0, 0] },
  "leads found": { first: [0.04, 0.04], failover: [0, 0] },
} satisfies Readonly<Record<string, Measured>>;
export const recordedRelabels = new Map<string, Measured>(
  Object.entries(relabelChances)
);
