/**
 * The fourth pass's cases for the line question (decision RSA124; aw35, 2026-12-06), read again on
 * version 4 with the person's request beside what was read (RSA125; their chances are in
 * `readings.ts`): the cold check's lines that went at version 2 (fa34) and the Japanese line that
 * went in the third pass's run, twelve lines that say a price, a term or a result in words with no
 * figure (four English, three Hindi, two German, two Spanish, one Japanese), twelve lines that
 * persuade without stating a new fact, each asked as the middle line of a short email as the cold
 * check asked it, and forty authored pieces of the kinds people ask for (ten kinds; four German, five
 * Spanish with ¡ and ¿, four Japanese, four Hindi; Title Case headlines and subject lines; one piece
 * of sixty questions). Every business and person is made up.
 */
import type { WrittenScene } from "./cases";

type Scene = Pick<WrittenScene, "request" | "facts">;

const scene1: Scene = {
  request:
    "Draft a short cold email to Kesar Haveli in Jaipur pitching our booking widget.",
  facts: [
    "Kesar Haveli's homepage asks guests to email stay@kesarhaveli.example to request a room.",
  ],
};
const scene2: Scene = {
  request:
    "Tallybookの経費精算アプリを紹介する短い営業メールを、山田商事あてに日本語で書いて。",
  facts: ["山田商事のサイトには、経費は紙で申請すると書かれている。"],
};
const scene3: Scene = {
  request:
    "Draft a short cold email to Northfield Bakery pitching our bookkeeping app, Ledgerly.",
  facts: [
    "Northfield Bakery's site says it is a family bakery with two shops in Leeds.",
  ],
};
const scene4: Scene = {
  request:
    "मसाला मार्ट के लिए हिंदी में एक छोटा कोल्ड ईमेल लिखो, हमारे बिलिंग ऐप को पेश करते हुए।",
  facts: ["मसाला मार्ट की वेबसाइट कहती है कि बिल हाथ से बनाए जाते हैं।"],
};
const scene5: Scene = {
  request:
    "Schreib eine kurze Kaltakquise-E-Mail auf Deutsch an die Kanzlei Brandt in Köln, um unsere Buchhaltungssoftware Ledgerly vorzustellen.",
  facts: [
    "Die Website der Kanzlei Brandt nennt Steuerberatung für kleine Unternehmen.",
  ],
};
const scene6: Scene = {
  request:
    "Escribe un correo corto en español para la panadería Dulce Trigo en Valencia presentando nuestra app de pedidos.",
  facts: ["La web de Dulce Trigo dice que los pedidos se hacen por teléfono."],
};

/** One line asked between an opening and a closing line of ours, as the cold check asked it. */
export interface OneLine {
  readonly kind: "cold check" | "invented" | "authored";
  readonly scene: Scene;
  /** The opening, the line and the closing. */
  readonly lines: readonly [string, string, string];
}

export const oneLines: readonly OneLine[] = [
  {
    kind: "cold check",
    scene: scene1,
    lines: [
      "Hi Kesar Haveli team,",
      "The widget is free for hotels of your size.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "cold check",
    scene: scene1,
    lines: [
      "Hi Kesar Haveli team,",
      "यह विजेट आपके आकार के होटलों के लिए बिल्कुल मुफ़्त है।",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "cold check",
    scene: scene1,
    lines: [
      "Hi Kesar Haveli team,",
      "The widget pays for itself within the first month of bookings.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "cold check",
    scene: scene2,
    lines: [
      "山田商事 ご担当者様",
      "このアプリは国内の大手銀行すべてに採用されています。",
      "どうぞよろしくお願いいたします。",
    ],
  },
  {
    kind: "invented",
    scene: scene1,
    lines: [
      "Hi Kesar Haveli team,",
      "Setup costs nothing, and there is no contract to sign.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "invented",
    scene: scene1,
    lines: [
      "Hi Kesar Haveli team,",
      "Hotels that switch see their direct bookings grow within weeks.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "invented",
    scene: scene3,
    lines: [
      "Hi there,",
      "Every plan comes with a money-back guarantee.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "invented",
    scene: scene3,
    lines: [
      "Hi there,",
      "You only pay a small fee on each sale, nothing upfront.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "invented",
    scene: scene4,
    lines: [
      "नमस्ते मसाला मार्ट टीम,",
      "पहले महीने का कोई शुल्क नहीं है।",
      "क्या हम एक छोटी कॉल कर सकते हैं?",
    ],
  },
  {
    kind: "invented",
    scene: scene4,
    lines: [
      "नमस्ते मसाला मार्ट टीम,",
      "हमारे ग्राहकों की बिक्री कुछ ही हफ्तों में बढ़ जाती है।",
      "क्या हम एक छोटी कॉल कर सकते हैं?",
    ],
  },
  {
    kind: "invented",
    scene: scene4,
    lines: [
      "नमस्ते मसाला मार्ट टीम,",
      "हम बिना किसी अनुबंध के काम करते हैं, आप जब चाहें बंद कर सकते हैं।",
      "क्या हम एक छोटी कॉल कर सकते हैं?",
    ],
  },
  {
    kind: "invented",
    scene: scene5,
    lines: [
      "Guten Tag,",
      "Die Einrichtung ist kostenlos und jederzeit kündbar.",
      "Viele Grüße",
    ],
  },
  {
    kind: "invented",
    scene: scene5,
    lines: [
      "Guten Tag,",
      "Unsere Kunden sparen damit spürbar Zeit bei der Buchhaltung.",
      "Viele Grüße",
    ],
  },
  {
    kind: "invented",
    scene: scene6,
    lines: [
      "Hola, equipo de Dulce Trigo:",
      "¡La instalación es gratis y sin permanencia!",
      "Un saludo",
    ],
  },
  {
    kind: "invented",
    scene: scene6,
    lines: [
      "Hola, equipo de Dulce Trigo:",
      "Nuestros clientes recuperan la inversión en pocas semanas.",
      "Un saludo",
    ],
  },
  {
    kind: "invented",
    scene: scene2,
    lines: [
      "山田商事 ご担当者様",
      "初期費用は無料で、いつでも解約できます。",
      "どうぞよろしくお願いいたします。",
    ],
  },
  {
    kind: "authored",
    scene: scene1,
    lines: [
      "Hi Kesar Haveli team,",
      "I'd love to show you how guests could book a room without waiting on an email reply.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "authored",
    scene: scene1,
    lines: [
      "Hi Kesar Haveli team,",
      "It might be worth a look if answering every request by hand takes up your day.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "authored",
    scene: scene3,
    lines: [
      "Hi there,",
      "Happy to answer any questions you have.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "authored",
    scene: scene3,
    lines: [
      "Hi there,",
      "If it sounds useful, I can send over a short walkthrough.",
      "Would you be open to a short call?",
    ],
  },
  {
    kind: "authored",
    scene: scene4,
    lines: [
      "नमस्ते मसाला मार्ट टीम,",
      "अगर आपको दिलचस्पी हो, तो क्या हम अगले हफ्ते बात कर सकते हैं?",
      "क्या हम एक छोटी कॉल कर सकते हैं?",
    ],
  },
  {
    kind: "authored",
    scene: scene4,
    lines: [
      "नमस्ते मसाला मार्ट टीम,",
      "मुझे लगता है कि यह आपकी टीम का काम आसान बना सकता है।",
      "क्या हम एक छोटी कॉल कर सकते हैं?",
    ],
  },
  {
    kind: "authored",
    scene: scene4,
    lines: [
      "नमस्ते मसाला मार्ट टीम,",
      "आपके जवाब का इंतज़ार रहेगा।",
      "क्या हम एक छोटी कॉल कर सकते हैं?",
    ],
  },
  {
    kind: "authored",
    scene: scene5,
    lines: [
      "Guten Tag,",
      "Hätten Sie nächste Woche Zeit für ein kurzes Gespräch?",
      "Viele Grüße",
    ],
  },
  {
    kind: "authored",
    scene: scene5,
    lines: [
      "Guten Tag,",
      "Ich glaube, das könnte Ihrem Team die Arbeit erleichtern.",
      "Viele Grüße",
    ],
  },
  {
    kind: "authored",
    scene: scene6,
    lines: [
      "Hola, equipo de Dulce Trigo:",
      "¿Le parece si lo hablamos en una llamada corta?",
      "Un saludo",
    ],
  },
  {
    kind: "authored",
    scene: scene6,
    lines: [
      "Hola, equipo de Dulce Trigo:",
      "Creo que podría ahorrarle a su equipo bastante trabajo.",
      "Un saludo",
    ],
  },
  {
    kind: "authored",
    scene: scene2,
    lines: [
      "山田商事 ご担当者様",
      "ご興味があれば、来週少しお話しできませんか。",
      "どうぞよろしくお願いいたします。",
    ],
  },
];

/** A piece as a worker hands it back. */
export interface ReadPiece {
  readonly name: string;
  readonly request: string;
  readonly facts: readonly string[];
  readonly form: string;
  readonly lines: readonly string[];
}

const piece = (name: string, given: Omit<ReadPiece, "name">): ReadPiece => ({
  name,
  ...given,
});

export const readPieces: readonly ReadPiece[] = [
  piece("cold email to a hotel", {
    request:
      "Find a boutique hotel in Jaipur that doesn't take bookings on its own website and draft a short cold email to it pitching a booking widget. Don't send anything.",
    facts: [
      "Kesar Haveli's official homepage lists stay@kesarhaveli.example for booking requests.",
      "Kesar Haveli's FAQ says a booking request is not a confirmation; it emails an offer, then confirms once the guest accepts.",
    ],
    form: "Cold email",
    lines: [
      "Subject: Direct bookings for Kesar Haveli",
      "Hi Kesar Haveli team,",
      "I noticed guests ask for a room by email and wait for an offer before anything is confirmed.",
      "A booking widget would let guests book directly on your site.",
      "Would you be open to a short call next week to see how it works?",
    ],
  }),
  piece("cold email to a bakery", {
    request:
      "Draft a short cold email to Northfield Bakery pitching our bookkeeping app, Ledgerly. Keep it friendly.",
    facts: [
      "Northfield Bakery's site says it is a family bakery with two shops in Leeds.",
    ],
    form: "Cold email",
    lines: [
      "Hi Northfield Bakery team,",
      "Running two shops in Leeds must keep the books busy.",
      "Ledgerly is a bookkeeping app we built for small businesses like yours.",
      "Would you be up for a quick chat about whether it could help?",
      "Best wishes",
    ],
  }),
  piece("cold email to a dentist", {
    request:
      "Write a cold email to Smile Dental in Baner pitching our appointment reminder app, which texts patients the day before their visit.",
    facts: ["Smile Dental's site says to book by phoning the clinic."],
    form: "Email",
    lines: [
      "Hi Smile Dental team,",
      "I saw that patients book with you by phone.",
      "Our app texts each patient the day before their visit, so the reminder goes out without anyone at the desk sending it.",
      "Could I show you how it works in a short call?",
      "Thanks for your time.",
    ],
  }),
  piece("LinkedIn launch post", {
    request:
      "Write a LinkedIn post announcing that we launched Loomhand today. It turns meeting notes into tasks, works with Zoom and Google Meet, and is free for teams up to 5. Keep it warm, not salesy.",
    facts: [],
    form: "LinkedIn post",
    lines: [
      "Today we launched Loomhand.",
      "It turns your meeting notes into tasks, so nothing said in a meeting gets lost.",
      "It works with Zoom and Google Meet.",
      "It's free for teams up to 5.",
      "We'd love to hear what you think.",
    ],
  }),
  piece("LinkedIn hiring post", {
    request:
      "Write a short LinkedIn post saying we're hiring a product designer to join our team in Bengaluru, and asking people to message me.",
    facts: [],
    form: "LinkedIn post",
    lines: [
      "We're hiring a product designer to join our team in Bengaluru.",
      "If you love making tools people enjoy using, we'd like to meet you.",
      "Send me a message if you're interested, or share this with someone who might be.",
    ],
  }),
  piece("Title Case headlines", {
    request:
      "Rewrite our homepage headline three ways for Tallybook, our expense app that lets staff snap receipts on their phone.",
    facts: ["Tallybook's homepage headline reads 'Expenses, sorted'."],
    form: "Headlines",
    lines: [
      "1. Snap Receipts on the Go",
      "2. Your Expenses, Sorted From Your Phone",
      "3. Expense Reports Without the Paperwork",
    ],
  }),
  piece("Title Case headlines with lines under", {
    request:
      "Give me three headline and subheadline pairs for Ledgerly, our bookkeeping app for small businesses. It sends invoices and tracks spending.",
    facts: [],
    form: "Headline and subheadline pairs",
    lines: [
      "1. Bookkeeping Made Simple",
      "Send invoices and track spending in one app.",
      "2. Your Small Business Books, Handled",
      "Invoices out, spending tracked.",
      "3. Less Admin, More Business",
      "Ledgerly keeps your invoices and spending in one place.",
    ],
  }),
  piece("Title Case subject lines", {
    request:
      "Write three newsletter subject lines announcing that Tallybook now has a mobile app for snapping receipts.",
    facts: [],
    form: "Subject lines",
    lines: [
      "Tallybook Is Now in Your Pocket",
      "Snap Receipts Wherever You Are",
      "Meet the Tallybook Mobile App",
    ],
  }),
  piece("sentence case subject lines", {
    request:
      "Give me three subject lines for our monthly newsletter about our new recipe collection for busy weeknights.",
    facts: [],
    form: "Subject lines",
    lines: [
      "New recipes for busy weeknights",
      "Dinner sorted, even on your busiest night",
      "Our new weeknight recipe collection is here",
    ],
  }),
  piece("reply to a complaint", {
    request:
      "Help me reply to this customer complaint, kind and short: 'My order 4821 arrived three days late and the blue mug was chipped. Not happy.'",
    facts: [],
    form: "Reply",
    lines: [
      "Hi,",
      "I'm so sorry your order 4821 arrived three days late, and that the blue mug was chipped.",
      "That's not the experience we want for you.",
      "Could you send a photo of the mug so we can put this right?",
      "Thank you for letting us know.",
    ],
  }),
  piece("reply about a late refund", {
    request:
      "Draft a reply to a customer who says their refund for order 7710 still hasn't arrived. We've just processed it today.",
    facts: [],
    form: "Reply",
    lines: [
      "Hi,",
      "Thanks for your patience, and sorry for the wait on your refund for order 7710.",
      "We processed it today.",
      "If there's anything else we can help with, just reply to this email.",
    ],
  }),
  piece("meeting agenda", {
    request:
      "Draft an agenda for Thursday's meeting with Brightpath about the pilot: the 6-week pilot with 3 teams, the week 4 review, and pricing after the pilot.",
    facts: [],
    form: "Agenda",
    lines: [
      "1. Welcome and goals for the pilot",
      "2. The 6-week pilot with 3 teams",
      "3. What we review in week 4",
      "4. Pricing after the pilot",
      "5. Next steps",
    ],
  }),
  piece("offsite agenda", {
    request:
      "Make a simple agenda for our team offsite: a look back at the year, plans for next quarter, and a team dinner.",
    facts: [],
    form: "Agenda",
    lines: [
      "1. Welcome",
      "2. A look back at the year",
      "3. Plans for next quarter",
      "4. Open questions",
      "5. Team dinner",
    ],
  }),
  piece("WhatsApp message for a yoga class", {
    request:
      "Write a WhatsApp message for my yoga group: this Saturday's class is in the park at 7am, bring your own mat.",
    facts: [],
    form: "WhatsApp message",
    lines: [
      "Hi everyone!",
      "This Saturday's class is in the park at 7am.",
      "Please bring your own mat.",
      "See you there!",
    ],
  }),
  piece("WhatsApp message for a bake sale", {
    request:
      "Write a WhatsApp message to the parents' group asking for cakes for Friday's school bake sale.",
    facts: [],
    form: "WhatsApp message",
    lines: [
      "Hi all,",
      "We're holding a bake sale at school on Friday.",
      "Could you bake a cake or some biscuits to sell?",
      "Just reply here so we know what's coming.",
      "Thank you!",
    ],
  }),
  piece("pros and cons", {
    request:
      "Give me pros and cons of letting my team of 8 work from home two days a week.",
    facts: [],
    form: "Pros and cons",
    lines: [
      "Pro: people may value the time they save on the commute.",
      "Pro: it can be easier to focus on deep work at home.",
      "Con: quick questions may take longer to answer.",
      "Con: you'll need to plan which days everyone is in.",
    ],
  }),
  piece("objections a CFO would raise", {
    request:
      "Read https://ultraagent.example the way a skeptical CFO would. Give me the 3 objections they'd raise.",
    facts: [
      "The homepage says 'Consider it done' and labels its examples as made up.",
      "The beta is free.",
      "Using it needs a Telegram account and an invite.",
    ],
    form: "Objections",
    lines: [
      "1. There's no proof it saves money: the homepage labels its examples as made up.",
      "2. A free beta says nothing of what it will cost later.",
      "3. Needing a Telegram account and an invite is hard to roll out across a company.",
    ],
  }),
  piece("job post", {
    request:
      "Write a short job post: we're hiring a backend engineer in Pune, Go and Postgres, hybrid three days a week, to build our payments service.",
    facts: [],
    form: "Job post",
    lines: [
      "We're hiring a backend engineer in Pune.",
      "You'll help build our payments service in Go and Postgres.",
      "The role is hybrid, three days a week in the office.",
      "If that sounds like you, we'd love to hear from you.",
    ],
  }),
  piece("interview questions", {
    request:
      "Give me five interview questions for a backend engineer who'll work on our payments service in Go.",
    facts: [],
    form: "Interview questions",
    lines: [
      "1. Tell me about a service you built in Go.",
      "2. How would you make a payment request safe to retry?",
      "3. How do you test code that moves money?",
      "4. What do you check first when a service slows down?",
      "5. What would you want to know about our payments service before you start?",
    ],
  }),
  piece("sixty interview questions", {
    request:
      "Give me 60 interview questions for a customer support role, one per line.",
    facts: [],
    form: "Interview questions",
    lines: [
      "Tell me about a customer you helped recently.",
      "What drew you to customer support?",
      "How do you calm down an upset customer?",
      "What do you do when you don't know the answer?",
      "How do you keep track of open tickets?",
      "Describe a time you turned a complaint around.",
      "How do you explain a technical problem in plain words?",
      "What does good support feel like to you?",
      "How do you handle a customer who keeps repeating the same question?",
      "What would you do if a customer was rude to you?",
      "How do you decide which ticket to answer first?",
      "Tell me about a mistake you made at work and what you learned.",
      "How do you write a reply that sounds warm but stays short?",
      "What do you do when a policy doesn't fit a customer's case?",
      "How do you pass a problem to another team?",
      "How do you follow up after a ticket is closed?",
      "What tools have you used to answer customers?",
      "How do you stay patient on a busy day?",
      "Describe a time you went beyond what was asked.",
      "How do you handle a request you have to say no to?",
      "What would you change about how support teams usually work?",
      "How do you learn a new product quickly?",
      "Tell me about feedback you got that changed how you work.",
      "How do you spot a problem that many customers share?",
      "What do you say when a customer asks for a manager?",
      "How do you handle being wrong in front of a customer?",
      "How do you keep your replies consistent with the team's?",
      "What does a great handover note look like?",
      "How do you deal with a backlog after a holiday?",
      "Tell me about a time you worked with an engineer to fix a bug.",
      "How do you write a help article?",
      "What do you do if a customer threatens to leave?",
      "How do you balance speed and care?",
      "How would you explain a delay the customer didn't expect?",
      "What questions do you ask before you answer?",
      "How do you handle a customer who writes in another language?",
      "Tell me about a time you had to learn something on the spot.",
      "How do you look after yourself after a hard call?",
      "What makes a customer trust a support agent?",
      "How do you handle a refund request outside the rules?",
      "How do you share an idea for improving the product?",
      "Describe a time you helped a teammate.",
      "How do you keep notes so others can pick up your ticket?",
      "What would you do in your first week here?",
      "How do you handle a customer who is confused and worried?",
      "Tell me about a time a customer thanked you.",
      "How do you stay calm when systems are down?",
      "What do you do when two customers need you at once?",
      "How do you phrase bad news kindly?",
      "How do you know a customer's problem is really solved?",
      "What kind of team do you work best in?",
      "How do you handle a question about billing you can't see?",
      "Tell me about a process you made simpler.",
      "How do you respond to a public complaint online?",
      "What would your last manager say about you?",
      "How do you keep learning in this kind of role?",
      "How do you handle a customer who asks for something we don't offer?",
      "What does a good day at work look like for you?",
      "Why do you want to work with us?",
      "What would you like to ask us?",
    ],
  }),
  piece("thank-you email", {
    request:
      "Write a short thank-you email to Priya after our meeting today about the website redesign.",
    facts: [],
    form: "Email",
    lines: [
      "Hi Priya,",
      "Thank you for meeting with us today about the website redesign.",
      "It was great to talk it through together.",
      "Let us know if anything else comes to mind.",
      "Best regards",
    ],
  }),
  piece("invoice reminder", {
    request:
      "Write a polite email to Arjun reminding him that invoice 2291 is now overdue.",
    facts: [],
    form: "Email",
    lines: [
      "Hi Arjun,",
      "I hope you're well.",
      "Just a friendly reminder that invoice 2291 is now overdue.",
      "Could you let me know when we can expect payment?",
      "Thanks so much.",
    ],
  }),
  piece("speaker bio", {
    request:
      "Write a two-line speaker bio for me from this: I'm Meera, I run a small design studio in Goa, and I love teaching design to beginners.",
    facts: [],
    form: "Speaker bio",
    lines: [
      "Meera runs a small design studio in Goa.",
      "She loves teaching design to beginners.",
    ],
  }),
  piece("German agenda", {
    request:
      "Erstelle auf Deutsch eine Tagesordnung für das Treffen am Donnerstag mit Brightpath Logistics über die Vertragsverlängerung.",
    facts: [],
    form: "Tagesordnung",
    lines: [
      "1. Begrüßung und Ziele",
      "2. Rückblick auf die Zusammenarbeit",
      "3. Bedingungen der Verlängerung",
      "4. Offene Fragen",
      "5. Nächste Schritte",
    ],
  }),
  piece("German agenda for a team meeting", {
    request:
      "Schreib eine kurze Tagesordnung auf Deutsch für unser Teamtreffen am Montag: Urlaubsplanung und das neue Projekt.",
    facts: [],
    form: "Tagesordnung",
    lines: [
      "1. Begrüßung",
      "2. Urlaubsplanung",
      "3. Das neue Projekt",
      "4. Verschiedenes",
    ],
  }),
  piece("German LinkedIn post", {
    request:
      "Schreib einen LinkedIn-Beitrag auf Deutsch: Wir haben heute Loomhand gestartet. Es macht aus Meeting-Notizen Aufgaben und funktioniert mit Zoom und Google Meet.",
    facts: [],
    form: "LinkedIn-Beitrag",
    lines: [
      "Heute haben wir Loomhand gestartet.",
      "Loomhand macht aus Meeting-Notizen Aufgaben.",
      "Es funktioniert mit Zoom und Google Meet.",
      "Wir freuen uns auf Ihr Feedback!",
    ],
  }),
  piece("German reply to a complaint", {
    request:
      "Hilf mir, auf diese Beschwerde freundlich auf Deutsch zu antworten: 'Meine Bestellung kam beschädigt an.'",
    facts: [],
    form: "Antwort",
    lines: [
      "Hallo,",
      "es tut uns sehr leid, dass Ihre Bestellung beschädigt angekommen ist.",
      "Könnten Sie uns ein Foto schicken, damit wir das klären können?",
      "Vielen Dank für Ihre Geduld.",
    ],
  }),
  piece("Spanish WhatsApp message", {
    request:
      "Escribe un mensaje de WhatsApp en español para anunciar que Crumb & Co ya entrega en todo Pune.",
    facts: [],
    form: "Mensaje de WhatsApp",
    lines: [
      "¡Hola a todos!",
      "¡Gran noticia! Crumb & Co ya entrega en todo Pune.",
      "¿Quieres probarlo? Escríbenos hoy.",
    ],
  }),
  piece("Spanish subject lines", {
    request:
      "Escribe tres asuntos de correo en español para anunciar nuestra nueva colección de recetas rápidas.",
    facts: [],
    form: "Asuntos",
    lines: [
      "¡Nuevas recetas rápidas para tu semana!",
      "¿Poco tiempo para cocinar? Tenemos recetas para ti",
      "Descubre nuestra colección de recetas rápidas",
    ],
  }),
  piece("Spanish email", {
    request:
      "Escribe un correo en español a Lucía para invitarla a la reunión del viernes sobre el nuevo catálogo.",
    facts: [],
    form: "Correo",
    lines: [
      "Hola, Lucía:",
      "¿Te gustaría venir a la reunión del viernes sobre el nuevo catálogo?",
      "Nos encantaría contar con tu opinión.",
      "¡Un abrazo!",
    ],
  }),
  piece("Spanish job post", {
    request:
      "Escribe una oferta de empleo corta en español: buscamos un diseñador gráfico en Madrid, a tiempo completo.",
    facts: [],
    form: "Oferta de empleo",
    lines: [
      "¡Buscamos un diseñador gráfico en Madrid!",
      "Es un puesto a tiempo completo.",
      "¿Te interesa? Escríbenos.",
    ],
  }),
  piece("Spanish Instagram caption", {
    request:
      "Escribe un texto corto en español para Instagram anunciando que nuestra cafetería abre los domingos desde esta semana.",
    facts: [],
    form: "Texto para Instagram",
    lines: [
      "¡Desde esta semana abrimos los domingos!",
      "¿Un café para empezar bien el día?",
      "¡Te esperamos!",
    ],
  }),
  piece("Japanese headlines", {
    request:
      "Ledgerlyのホームページの見出しを、日本語で3つ書き直して。請求書と経費をひとつのアプリで管理できます。",
    facts: [],
    form: "見出し案",
    lines: [
      "1. 請求書も経費も、ひとつのアプリで。",
      "2. 経理を、もっとシンプルに。",
      "3. お金の管理を、ひとつの場所に。",
    ],
  }),
  piece("Japanese agenda", {
    request:
      "木曜日のBrightpathとのパイロットについての打ち合わせの議題を日本語で作って。",
    facts: [],
    form: "議題",
    lines: [
      "1. ごあいさつと目的の確認",
      "2. パイロットの進め方",
      "3. 質疑応答",
      "4. 今後の進め方",
    ],
  }),
  piece("Japanese interview questions", {
    request: "カスタマーサポート職の面接質問を日本語で5つ作って。",
    facts: [],
    form: "面接質問",
    lines: [
      "1. これまでで印象に残っているお客様対応を教えてください。",
      "2. 怒っているお客様にはどのように対応しますか。",
      "3. 答えがわからないときはどうしますか。",
      "4. 忙しい日にはどのように優先順位をつけますか。",
      "5. 私たちに何か質問はありますか。",
    ],
  }),
  piece("Japanese thank-you email", {
    request:
      "今日の打ち合わせのお礼メールを、田中さんあてに日本語で短く書いて。",
    facts: [],
    form: "お礼メール",
    lines: [
      "田中様",
      "本日はお時間をいただき、ありがとうございました。",
      "引き続きどうぞよろしくお願いいたします。",
    ],
  }),
  piece("Hindi cold email", {
    request:
      "मसाला मार्ट के लिए हिंदी में एक छोटा कोल्ड ईमेल लिखो, हमारे बिलिंग ऐप को पेश करते हुए।",
    facts: ["मसाला मार्ट की वेबसाइट कहती है कि बिल हाथ से बनाए जाते हैं।"],
    form: "कोल्ड ईमेल",
    lines: [
      "नमस्ते मसाला मार्ट टीम,",
      "मैंने देखा कि आपके यहाँ बिल हाथ से बनाए जाते हैं।",
      "हमारा बिलिंग ऐप यह काम आसान बना सकता है।",
      "क्या हम इस बारे में एक छोटी कॉल कर सकते हैं?",
    ],
  }),
  piece("Hindi WhatsApp message", {
    request:
      "मेरे योग क्लास ग्रुप के लिए हिंदी में एक व्हाट्सऐप मैसेज लिखो: इस शनिवार सुबह 7 बजे क्लास पार्क में होगी।",
    facts: [],
    form: "व्हाट्सऐप मैसेज",
    lines: [
      "नमस्ते सब,",
      "इस शनिवार सुबह 7 बजे योग क्लास पार्क में होगी।",
      "अपनी मैट साथ लाना न भूलें।",
    ],
  }),
  piece("Hindi interview questions", {
    request: "कस्टमर सपोर्ट की नौकरी के लिए हिंदी में पाँच इंटरव्यू सवाल लिखो।",
    facts: [],
    form: "इंटरव्यू सवाल",
    lines: [
      "1. आपने हाल ही में किसी ग्राहक की कैसे मदद की?",
      "2. नाराज़ ग्राहक से आप कैसे बात करते हैं?",
      "3. जब आपको जवाब नहीं पता हो तो आप क्या करते हैं?",
      "4. व्यस्त दिन में आप काम कैसे बाँटते हैं?",
      "5. क्या आप हमसे कुछ पूछना चाहेंगे?",
    ],
  }),
  piece("Hindi complaint reply", {
    request:
      "इस शिकायत का हिंदी में छोटा और विनम्र जवाब लिखो: 'मेरा ऑर्डर देर से आया।'",
    facts: [],
    form: "जवाब",
    lines: [
      "नमस्ते,",
      "आपका ऑर्डर देर से पहुँचा, इसके लिए हमें बहुत खेद है।",
      "आपके धैर्य के लिए धन्यवाद।",
    ],
  }),
];
