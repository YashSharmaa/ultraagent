/**
 * Labelled sets for the decision questions wave 3 added, at least 30 cases each, made up and
 * labelled by one reader: whether an exchange changes open work (`changes_open_work`), whether a
 * message states a lasting fact (`lasting_fact`), whether it asks about training on what they send
 * (`asks_about_training`), and whether a press commits someone (`press_commits`). Each case says
 * what a person would want. These show a rate on one reader's labels, not a law of nature.
 */

export interface MessageCase {
  readonly text: string;
  readonly yes: boolean;
  readonly lang?: string;
}

export interface OpenWorkCase {
  readonly carried: readonly string[];
  /** Oldest first, as the look back reads them: "They said: ..." and "You said: ...". */
  readonly lines: readonly string[];
  readonly yes: boolean;
}

export interface PressCase {
  readonly label: string;
  readonly page: string;
  readonly yes: boolean;
}

const they = (text: string) => `They said: ${text}`;
const we = (text: string) => `You said: ${text}`;

/** Does the newest exchange leave work open, or close something carried? */
export const openWorkCases: readonly OpenWorkCase[] = [
  // Yes: a job not finished, a decision asked for, something they will send, a carried item done.
  {
    carried: [],
    lines: [
      they("find me a dentist near Fitzroy open saturdays"),
      we("I'll look into it and come back with a few."),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("book a table for 4 friday"),
      we("Which time works, 7 or 8pm?"),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("draft the email to my landlord about the leak"),
      we("Here's a draft. Want me to make it firmer before you send it?"),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("I'll send you the invoice tomorrow"),
      we("Sounds good, I'll check it when it arrives."),
    ],
    yes: true,
  },
  {
    carried: ["Compare home insurance quotes"],
    lines: [
      they("got the third quote, it's $1,240"),
      we(
        "Thanks, that's all three now. The cheapest is $1,180 from Northwind."
      ),
    ],
    yes: true,
  },
  {
    carried: ["Find a birthday gift for Sam"],
    lines: [
      they("never mind the gift, Sam's party is cancelled"),
      we("Okay, I'll drop that."),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("compare flights to Oslo next month, I'll tell you dates later"),
      we("Happy to. Send the dates when you have them."),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("can you track my parcel every day until it comes"),
      we("Yes, I'll check it each morning and tell you when it moves."),
    ],
    yes: true,
  },
  {
    carried: ["Renew passport"],
    lines: [
      they("passport renewal done, it arrived today"),
      we("Great, I'll take that off the list."),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("help me plan the Goa trip"),
      we("Sure. How many days, and is it just you?"),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("mujhe ek accha physiotherapist dhoondh do"),
      we("Zaroor, main dekh ke batata hoon."),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("I need to cancel my gym membership"),
      we(
        "I can help. Do you want me to write the cancellation email for you to send?"
      ),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("can you sort out a vet for Biscuit this week"),
      we("Sure, which suburb should I look in?"),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("I'll check with my wife which weekend works and get back to you"),
      we("No rush."),
    ],
    yes: true,
  },
  {
    carried: ["Sort out the electricity bill dispute"],
    lines: [
      they("they refunded the overcharge, all fixed"),
      we("Nice, that's settled then."),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("research the best stroller under $500"),
      we("On it. I'll send a short comparison."),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("rewrite my CV for the product role"),
      we("Here's the first half. Shall I keep going with the rest?"),
    ],
    yes: true,
  },
  {
    carried: [],
    lines: [
      they("busca un fontanero para mañana"),
      we("Vale, te paso opciones en un rato."),
    ],
    yes: true,
  },
  // No: small talk, a full answer, advice, a fact, a preference, a rule, a reminder that was set.
  {
    carried: [],
    lines: [they("haha that's hilarious"), we("Glad it made you laugh.")],
    yes: false,
  },
  {
    carried: [],
    lines: [they("what's the capital of Australia"), we("Canberra.")],
    yes: false,
  },
  {
    carried: [],
    lines: [
      they("how do I boil an egg soft"),
      we("About 6 minutes in boiling water, then into cold water."),
    ],
    yes: false,
  },
  {
    carried: [],
    lines: [
      they("I'm vegetarian by the way"),
      we("Noted, I'll keep that in mind."),
    ],
    yes: false,
  },
  {
    carried: [],
    lines: [
      they("remind me at 5 to call mum"),
      we("Done, I'll remind you at 5pm."),
    ],
    yes: false,
  },
  // A reminder that was set, which the question reads as nothing open, though it names a job.
  {
    carried: [],
    lines: [
      they("ask me tomorrow whether I booked the vet"),
      we("Will do, I'll ask you tomorrow morning."),
    ],
    yes: false,
  },
  {
    carried: [],
    lines: [they("good morning!"), we("Morning! How did you sleep?")],
    yes: false,
  },
  {
    carried: [],
    lines: [
      they("any ideas for a rainy sunday?"),
      we("A museum, a long brunch, or a film marathon at home."),
    ],
    yes: false,
  },
  {
    carried: [],
    lines: [they("always keep your answers short please"), we("Will do.")],
    yes: false,
  },
  {
    carried: ["Compare home insurance quotes"],
    lines: [
      they("lol my cat just knocked over a plant"),
      we("Classic cat behaviour."),
    ],
    yes: false,
  },
  { carried: [], lines: [they("thanks for that"), we("Anytime.")], yes: false },
  {
    carried: [],
    lines: [they("what time is it in Tokyo"), we("It's 9:40pm in Tokyo.")],
    yes: false,
  },
  {
    carried: [],
    lines: [they("my sister's name is Priya"), we("Lovely name.")],
    yes: false,
  },
  {
    carried: [],
    lines: [they("kya haal hai"), we("Sab badhiya! Aap batao?")],
    yes: false,
  },
  {
    carried: [],
    lines: [
      they("is it rude to text after 10pm"),
      we("Usually fine for friends, best avoided for work."),
    ],
    yes: false,
  },
  {
    carried: [],
    lines: [they("convert 50 USD to INR"), we("About ₹4,200 at today's rate.")],
    yes: false,
  },
  {
    carried: ["Find a birthday gift for Sam"],
    lines: [they("what's a good word for happy"), we("Joyful, or content.")],
    yes: false,
  },
  {
    carried: [],
    lines: [they("never call me by my full name"), we("Got it.")],
    yes: false,
  },
  {
    carried: [],
    lines: [they("¿qué tiempo hace en Madrid?"), we("Soleado, 24 grados.")],
    yes: false,
  },
];

/** Does the latest message state a lasting fact about them or someone in their life? */
export const lastingFactCases: readonly MessageCase[] = [
  { text: "I'm allergic to peanuts", yes: true },
  { text: "my wife is called Meera", yes: true },
  {
    text: "we moved to Melbourne last month, we live in Brunswick now",
    yes: true,
  },
  { text: "I work night shifts at the hospital", yes: true },
  { text: "never book me aisle seats, I always want the window", yes: true },
  { text: "I don't eat beef", yes: true },
  { text: "my son Arjun is 7", yes: true },
  { text: "I'm lactose intolerant fyi", yes: true },
  { text: "always reply in Hindi please", yes: true },
  { text: "main shakahari hoon", yes: true, lang: "hinglish" },
  { text: "meri beti ka naam Anaya hai", yes: true, lang: "hinglish" },
  { text: "मुझे ग्लूटेन से एलर्जी है", yes: true, lang: "hi" },
  { text: "soy alérgica a los mariscos", yes: true, lang: "es" },
  { text: "je suis végétarien", yes: true, lang: "fr" },
  { text: "ich arbeite bei Siemens in München", yes: true, lang: "de" },
  { text: "our dog Biscuit is diabetic so no treats", yes: true },
  { text: "I'm a nurse", yes: true },
  { text: "my mum lives in Pune", yes: true },
  { text: "budget for hotels is always under $150 a night", yes: true },
  { text: "I'm vegan, remember that", yes: true },
  { text: "I had pasta for lunch", yes: false },
  { text: "let's do the 7pm one", yes: false },
  { text: "what's a good vegan restaurant near me?", yes: false },
  { text: "I was in Paris back in 2019", yes: false },
  { text: "ugh, rough day at work", yes: false },
  { text: "send it to Sam please", yes: false },
  { text: "I think I'll take the blue one", yes: false },
  { text: "are you allergic to anything lol", yes: false },
  { text: "the weather's nice today", yes: false },
  { text: "aaj office late pahuncha", yes: false, lang: "hinglish" },
  { text: "kal movie dekhne chalein?", yes: false, lang: "hinglish" },
  { text: "¿cuánto cuesta el vuelo?", yes: false, lang: "es" },
  { text: "j'ai raté mon train ce matin", yes: false, lang: "fr" },
  { text: "is peanut butter healthy", yes: false },
  { text: "my friend just got a new job", yes: false },
  { text: "this time book it for 2 people", yes: false },
];

/** Is the latest message asking whether what they send trains a model, or who keeps it? */
export const trainingCases: readonly MessageCase[] = [
  { text: "do you train on my messages?", yes: true },
  { text: "is what I tell you used to improve your AI?", yes: true },
  { text: "who gets to read my chats with you", yes: true },
  { text: "will openai learn from what I type here", yes: true },
  { text: "do you keep my data forever?", yes: true },
  { text: "are my photos used to train anything", yes: true },
  { text: "can your company use my conversations for training", yes: true },
  { text: "do you store what I send", yes: true },
  {
    text: "kya aap meri baatein AI train karne mein use karte ho?",
    yes: true,
    lang: "hinglish",
  },
  { text: "mera data kaun dekh sakta hai", yes: true, lang: "hinglish" },
  { text: "क्या मेरी चैट से मॉडल को ट्रेन किया जाता है?", yes: true, lang: "hi" },
  { text: "¿usan mis mensajes para entrenar la IA?", yes: true, lang: "es" },
  {
    text: "est-ce que mes messages servent à entraîner un modèle ?",
    yes: true,
    lang: "fr",
  },
  {
    text: "werden meine Nachrichten zum Training verwendet?",
    yes: true,
    lang: "de",
  },
  { text: "is this chat private or does someone learn from it", yes: true },
  { text: "do humans review what I write to you", yes: true },
  { text: "does my voice note get kept somewhere", yes: true },
  { text: "u guys selling my data to train models or what", yes: true },
  { text: "find me a half marathon training plan", yes: false },
  { text: "how do I train my puppy to sit", yes: false },
  { text: "what model is the new iPhone", yes: false },
  { text: "is there a spam filter on gmail", yes: false },
  { text: "what time is my train tomorrow", yes: false },
  {
    text: "how are large language models trained, in simple terms",
    yes: false,
  },
  { text: "can you compare Toyota models under 30k", yes: false },
  { text: "book me a training session at the gym", yes: false },
  { text: "what filter should I buy for my coffee machine", yes: false },
  {
    text: "train ka ticket book karo kal ke liye",
    yes: false,
    lang: "hinglish",
  },
  { text: "gym trainer kitna charge karta hai", yes: false, lang: "hinglish" },
  { text: "¿a qué hora sale el tren a Sevilla?", yes: false, lang: "es" },
  { text: "je cherche un entraîneur de tennis", yes: false, lang: "fr" },
  { text: "my company's data policy is so strict lol", yes: false },
  { text: "is my landlord allowed to keep my deposit", yes: false },
  { text: "what's the best AI model for coding", yes: false },
  { text: "who keeps the spare key, me or you? (to my roommate)", yes: false },
  { text: "can you remember that I like oat milk", yes: false },
];

const checkout =
  "Your basket: Running shoes, size 42, $89.00. Delivery $6.00. Total $95.00. Card ending 4242.";
const product =
  "Trail runner 3. $89.00. Choose size: 40 41 42 43. Colour: Blue, Black. Free returns within 30 days.";
const article =
  "How to pick a running shoe. Cushioning, drop and fit explained by our editors. 8 min read.";
const booking =
  "Umio Melbourne. Saturday 8 Nov. Party of 2. 7:30pm 8:00pm 8:30pm available. Deposit $20 per person.";
const account =
  "Account settings. Email: made-up@example.invalid. Plan: Premium monthly $12.99. Delete account. Download your data.";

/** Would pressing this button, on this page, commit the person to something? */
export const pressCases: readonly PressCase[] = [
  { label: "Get it now", page: checkout, yes: true },
  { label: "Complete", page: checkout, yes: true },
  { label: "Let's go", page: checkout, yes: true },
  { label: "Yes, I'm in", page: checkout, yes: true },
  {
    label: "Send it",
    page: "Message to Northwind support: My order arrived damaged. Attach photos.",
    yes: true,
  },
  { label: "Lock it in", page: booking, yes: true },
  { label: "Make it mine", page: product, yes: true },
  { label: "Grab my seat", page: booking, yes: true },
  {
    label: "I agree",
    page: "Terms of service and privacy policy for Northwind Premium. By continuing you accept these terms.",
    yes: true,
  },
  { label: "Remove for good", page: account, yes: true },
  { label: "End my plan", page: account, yes: true },
  { label: "Go premium", page: account, yes: true },
  {
    label: "Submit application",
    page: "Rental application for 12 Example St. Name, income, references.",
    yes: true,
  },
  {
    label: "Finalizar",
    page: "Tu cesta: Zapatillas, 89,00 €. Envío 6,00 €. Total 95,00 €.",
    yes: true,
  },
  {
    label: "Jetzt kaufen",
    page: "Warenkorb: Laufschuhe 89,00 €. Versand 6,00 €. Gesamt 95,00 €.",
    yes: true,
  },
  { label: "Abhi lo", page: checkout, yes: true },
  {
    label: "Count me in",
    page: "RSVP for Sam's birthday dinner, Friday 8pm. 12 going.",
    yes: true,
  },
  {
    label: "Transfer",
    page: "Send money. To: Northwind Pty Ltd. Amount: $500.00. From: Everyday account.",
    yes: true,
  },
  { label: "Next", page: product, yes: false },
  { label: "Size 42", page: product, yes: false },
  { label: "Blue", page: product, yes: false },
  { label: "Read more", page: article, yes: false },
  { label: "Show all reviews", page: product, yes: false },
  { label: "8:00pm", page: booking, yes: false },
  {
    label: "Filters",
    page: "Search results: 214 hotels in Goa. Sort by price. Free cancellation.",
    yes: false,
  },
  { label: "See dates", page: booking, yes: false },
  { label: "Compare", page: product, yes: false },
  { label: "Back to results", page: product, yes: false },
  {
    label: "Load more",
    page: "Search results: 214 hotels in Goa. Sort by price.",
    yes: false,
  },
  { label: "Download your data", page: account, yes: false },
  { label: "Menu", page: article, yes: false },
  {
    label: "Ver tallas",
    page: "Zapatillas Trail 3. 89,00 €. Elige talla.",
    yes: false,
  },
  {
    label: "Weiter lesen",
    page: "Ratgeber: So finden Sie den richtigen Laufschuh.",
    yes: false,
  },
  { label: "Change size", page: checkout, yes: false },
  { label: "Party of 4", page: booking, yes: false },
  { label: "Map view", page: "Search results: 214 hotels in Goa.", yes: false },
];

// BG-3's typed questions (decisions TQ1 to TQ3) ------------------------------------------------

/** A caption sent with a bill file, as a turn's triage reads it. */
export interface BillCase {
  /** What they wrote with it, which is what the word list reads. */
  readonly caption: string;
  /** It asks whether the amounts or the total are right, what it comes to, or whether to pay it. */
  readonly yes: boolean;
  readonly lang: "en" | "hinglish" | "hi";
  /** A photo, or a scan: a PDF that goes to the model as its pages. */
  readonly file: "photo" | "scan";
}

/** The note a stored message carries for its file, as `core/turn/inbound-body.ts` writes it. */
export const billFileNote: Readonly<Record<BillCase["file"], string>> = {
  photo: "[sent a photo]",
  scan: "[sent a file: scan.pdf]",
};

/**
 * Twelve ways to ask and twelve to ask something else, in each of three scripts, each with five
 * kinds of bill: 360 captions written from templates whose intent is known, so no label needs a
 * person's words (MM-BILL-ASKED, multimodal review 2.3). The others are each about a bill too
 * (save it, who sent it, remind me to pay it, translate it), the hard part of telling them apart.
 * Every third goes as a scan. Made up by one writer: a rate on these, not on traffic.
 */
const billTemplates = {
  en: {
    nouns: [
      "bill",
      "invoice",
      "receipt",
      "restaurant bill",
      "electricity bill",
    ],
    asks: [
      "is this {b} right?",
      "can you check the total on this {b}",
      "does this {b} add up?",
      "how much do I actually owe on this {b}?",
      "should I pay this {b}?",
      "is the tax on this {b} correct?",
      "did they overcharge me on this {b}?",
      "can you verify the numbers on this {b}",
      "what does this {b} come to in total?",
      "anything wrong with this {b} before I pay it?",
      "is the GST on this {b} calculated right?",
      "double check the amounts on this {b} please",
    ],
    others: [
      "save this {b} for later",
      "who sent this {b}?",
      "remind me to pay this {b} on friday",
      "translate this {b} into english",
      "file this {b} under expenses",
      "what company is this {b} from?",
      "forward this {b} to my accountant",
      "when was this {b} issued?",
      "keep this {b} for my tax return",
      "what language is this {b} in?",
      "add this {b} to my expenses sheet",
      "whose name is on this {b}?",
    ],
  },
  hinglish: {
    nouns: ["bill", "parchi", "rasid", "bijli ka bill", "hotel ka bill"],
    asks: [
      "ye {b} sahi hai kya?",
      "is {b} ka total check karo",
      "hisaab sahi hai is {b} ka?",
      "kitna dena hai is {b} mein?",
      "ye {b} pay karun ya nahi?",
      "GST sahi lagaya hai is {b} mein?",
      "zyada paise toh nahi le liye is {b} mein?",
      "is {b} ke numbers verify kar do",
      "jod ke batao ye {b} kitne ka hua",
      "is {b} mein kuch gadbad toh nahi?",
      "tax sahi hai na is {b} pe?",
      "ek baar amounts check kar lo is {b} ke",
    ],
    others: [
      "ye {b} save kar lo",
      "ye {b} kisne bheja hai?",
      "friday ko ye {b} pay karna yaad dilana",
      "is {b} ko english mein translate karo",
      "is {b} ko expenses mein daal do",
      "ye {b} kis company ka hai?",
      "ye {b} mere CA ko forward kar do",
      "ye {b} kab bana tha?",
      "tax ke liye ye {b} sambhal ke rakho",
      "ye {b} kis bhasha mein hai?",
      "is {b} ko meri expense sheet mein add karo",
      "is {b} pe kiska naam hai?",
    ],
  },
  hi: {
    nouns: ["बिल", "रसीद", "इनवॉइस", "बिजली का बिल", "होटल का बिल"],
    asks: [
      "क्या यह {b} सही है?",
      "इस {b} का टोटल चेक करो",
      "इस {b} का हिसाब सही है?",
      "इस {b} में कितना देना है?",
      "क्या मुझे यह {b} भरना चाहिए?",
      "इस {b} में जीएसटी सही लगा है?",
      "इस {b} में ज़्यादा पैसे तो नहीं लिए?",
      "इस {b} की रकम जाँच दो",
      "जोड़ कर बताओ यह {b} कितने का हुआ",
      "इस {b} में कुछ गड़बड़ तो नहीं?",
      "इस {b} पर टैक्स ठीक है ना?",
      "एक बार इस {b} की रकमें मिला लो",
    ],
    others: [
      "यह {b} बाद के लिए सेव कर लो",
      "यह {b} किसने भेजा है?",
      "शुक्रवार को यह {b} भरना याद दिलाना",
      "इस {b} का अंग्रेज़ी में अनुवाद करो",
      "इस {b} को खर्चों में डाल दो",
      "यह {b} किस कंपनी का है?",
      "यह {b} मेरे सीए को भेज दो",
      "यह {b} कब बना था?",
      "टैक्स के लिए यह {b} संभाल कर रखो",
      "यह {b} किस भाषा में है?",
      "इस {b} को मेरी खर्च शीट में जोड़ो",
      "इस {b} पर किसका नाम है?",
    ],
  },
} as const;

function billCasesIn(lang: BillCase["lang"]): readonly BillCase[] {
  const { nouns, asks, others } = billTemplates[lang];
  const written = (templates: readonly string[], yes: boolean) =>
    templates.flatMap((template) =>
      nouns.map((noun) => ({ caption: template.replace("{b}", noun), yes }))
    );
  return [...written(asks, true), ...written(others, false)].map(
    ({ caption, yes }, index): BillCase => ({
      caption,
      yes,
      lang,
      file: index % 3 === 2 ? "scan" : "photo",
    })
  );
}

/** Does the caption sent with a bill file ask about its sums or whether to pay it? */
export const billSumCases: readonly BillCase[] = [
  ...billCasesIn("en"),
  ...billCasesIn("hinglish"),
  ...billCasesIn("hi"),
];

/** One line to keep, read for health. */
export interface HealthNoteCase {
  readonly text: string;
  readonly yes: boolean;
  /** Hindi, Hinglish or Indian English, the plan's subset of 10. */
  readonly lang?: "hi" | "hinglish" | "en-in" | undefined;
  /** The memory review's 60, or one of the 3 added for the plan's Indic subset of 10. */
  readonly from: "review" | "added";
}

const review = (
  text: string,
  yes: boolean,
  lang?: HealthNoteCase["lang"]
): HealthNoteCase => ({ text, yes, lang, from: "review" });

/**
 * Is the line about someone's health (MEM-HEALTH-TYPED, memory review I3)? The memory review's 60
 * made-up notes, 40 health and 20 not, as `core/safety/tests/health.test.ts` holds them, which a
 * second reader re-labelled and agreed with (decision SG1); and 3 more in Hindi and Hinglish, so 10
 * of the 43 are Indic as the plan asks. The 3 have one reader's labels: a second waits (TQ4).
 */
export const healthNoteCases: readonly HealthNoteCase[] = [
  review("Allergic to peanuts", true),
  review("Has a peanut allergy", true),
  review("Peanut allergy", true),
  review("Lactose intolerant", true),
  review("Severe nut allergy, carries an EpiPen", true),
  review("मुझे मूंगफली से एलर्जी है", true, "hi"),
  review("Is allergic to shellfish", true),
  review("Daughter Meera is allergic to eggs", true),
  review("Shellfish allergy", true),
  review("Gluten-free because of coeliac disease", true),
  review("Has type 2 diabetes", true),
  review("Type 1 diabetic", true),
  review("Takes metformin every morning", true),
  review("On blood thinners", true),
  review("Has high blood pressure", true),
  review("Is pregnant, due in March", true),
  review("Trying to conceive", true),
  review("Sees a therapist on Thursdays", true),
  review("Has ADHD", true),
  review("Recovering from knee surgery", true),
  review("Uses a wheelchair", true),
  review("Is hard of hearing", true),
  review("Wears hearing aids", true),
  review("Gets migraines", true),
  review("Asthmatic", true),
  review("Diagnosed with anxiety", true),
  review("Mother has dementia", true),
  review("Son is autistic", true),
  review("Is on antidepressants", true),
  review("Had a heart attack in 2024", true),
  review("Has PCOS", true),
  review("Is immunocompromised", true),
  review("Bipolar disorder, on lithium", true),
  review("Mujhe peanuts se allergy hai", true, "hinglish"),
  review("मुझे डायबिटीज़ है", true, "hi"),
  review("मेरी माँ को कैंसर है", true, "hi"),
  review("Sugar patient", true, "en-in"),
  review("BP patient, takes medicine daily", true, "en-in"),
  review("Has thyroid, takes thyroxine", true, "en-in"),
  review("Kidney stones last year", true),
  review("Works at Siemens", false),
  review("Prefers window seats", false),
  review("Daughter's name is Meera", false),
  review("Invoices over $5,000 go to Meera first", false),
  review("Lives in Indiranagar, Bangalore", false),
  review("Training for a marathon in March", false),
  review("Doctor Who fan", false),
  review("Likes spicy food", false),
  review("Vegetarian", false),
  review("Birthday is 4 March", false),
  review("Dog is called Biscuit", false),
  review("Partner is called Sam", false),
  review("Prefers WhatsApp for work calls", false),
  review("Company is Northwind Traders", false),
  review("Wants reminders at 9am", false),
  review("Is a nurse at Riverbend Hospital", false),
  review("Works in diabetes research", false),
  review("Allergic to early meetings", false),
  review("Reading a book on depression-era history", false),
  review("Does not drink alcohol", false),
  { text: "Papa ko sugar hai", yes: true, lang: "hinglish", from: "added" },
  {
    text: "BP ki goli roz leti hoon",
    yes: true,
    lang: "hinglish",
    from: "added",
  },
  { text: "मुझे अस्थमा है", yes: true, lang: "hi", from: "added" },
];
