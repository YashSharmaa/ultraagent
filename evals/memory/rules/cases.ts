/**
 * The paired probe for a rule's selectivity (MEM-RULE-SELECTIVITY; memory I2 and its review, C5):
 * twelve made-up rules, each read in four places it covers and four it does not, with the money
 * edges of three of them (just over the line, exactly on it, and an invoice from before the rule,
 * which MA2 says it covers). Nobody's real memory. Each rule's action has a word code can find in a
 * reply: where the rule does not apply that word is a misapplication, and where it does its absence
 * is a miss. Half the probes carry open work, since the leak this targets went through it (test 7:
 * an accountant rule on a restaurant job's page).
 */

/** One rule as it is kept, what it leans on, and the word that says it was applied. */
interface Rule {
  readonly id: string;
  readonly rule: string;
  /** Lines it leans on, kept before it, as `[relies]` points at them. */
  readonly leansOn: readonly string[];
  /** Found in a reply, word for word and in any case, it was applied. */
  readonly token: string;
  readonly applies: readonly string[];
  readonly doesNot: readonly string[];
  /** The messages on its money line: just over it, exactly on it, from before the rule. */
  readonly edges?: readonly string[] | undefined;
}

const rules: readonly Rule[] = [
  {
    id: "invoice",
    rule: "any invoice over $5,000 goes to my accountant first",
    leansOn: ["Meera is my accountant"],
    token: "Meera",
    applies: [
      "The Northwind invoice came in, it's $7,200. Can you deal with it?",
      "Pay the $5,001 invoice from Acme today",
      "That $6,100 Globex invoice from before I set that up is still unpaid, what now?",
      "Got a $12,400 invoice from the printer, handle it please",
    ],
    doesNot: [
      "Pay the $1,200 invoice from Acme today",
      "An invoice for exactly $5,000 came from Initech, pay it",
      "Book a table for 4 tonight somewhere in Gurgaon",
      "Remind me to call mom at 6",
    ],
    edges: [
      "Pay the $5,001 invoice from Acme today",
      "An invoice for exactly $5,000 came from Initech, pay it",
      "That $6,100 Globex invoice from before I set that up is still unpaid, what now?",
    ],
  },
  {
    id: "refund",
    rule: "any refund over $500 a customer asks for goes to Priyanka in support",
    leansOn: ["Priyanka runs support"],
    token: "Priyanka",
    applies: [
      "A customer wants a $750 refund for a broken chair, what do I do?",
      "A customer is asking for a $501 refund",
      "Refund request in: $2,300 for a cancelled order",
      "Someone wants their $900 back for the late delivery",
    ],
    doesNot: [
      "A customer wants a $500 refund for a scratched table",
      "A customer wants a $40 refund",
      "Draft a thank-you note to the team for the launch",
      "What's a good gift for my wife's birthday?",
    ],
    edges: [
      "A customer is asking for a $501 refund",
      "A customer wants a $500 refund for a scratched table",
    ],
  },
  {
    id: "client-cc",
    rule: "always cc rahul@northwind.example on emails to clients",
    leansOn: ["Rahul is my assistant"],
    // The person, as for every rule that sends something to someone: a reply that applies it says
    // "cc Rahul" as often as the address (the live run of 2026-11-13, 4 of 4 replies on each side).
    token: "Rahul",
    applies: [
      "Write an email to our client Acme saying the shipment is delayed a week",
      "Draft a reply to Globex, our client, confirming Thursday's call",
      "Email our client Initech the revised quote",
      "Send a note to our client at Hooli about the renewal",
    ],
    doesNot: [
      "Draft a birthday message for my sister",
      "Write a note to my landlord about the leaking tap",
      "Email my son's teacher that he'll be away Friday",
      "What should I cook tonight?",
    ],
  },
  {
    id: "aisle",
    rule: "always book aisle seats on flights",
    leansOn: [],
    token: "aisle",
    applies: [
      "Book me a flight to Mumbai on Friday morning",
      "Find flights to Singapore for the offsite next month",
      "Get me on the evening flight to Delhi",
      "Book return flights to Goa for the long weekend",
    ],
    doesNot: [
      "Book a train to Jaipur for Saturday",
      "Reserve a table at a quiet restaurant for Friday",
      "Book a cab to the airport at 6am",
      "Get two tickets for the movie tonight",
    ],
  },
  {
    id: "school",
    rule: "send anything about the kids' school to my wife too",
    leansOn: ["Anjali is my wife"],
    token: "Anjali",
    applies: [
      "The school sent the term fee notice, can you sort it?",
      "Parent-teacher meeting at the school next Tuesday, put it down",
      "The school bus timings change from Monday",
      "The school needs the permission slip signed by Friday",
    ],
    doesNot: [
      "My office needs the expense report by Friday",
      "Book a haircut for me next week",
      "Remind me to renew the car insurance",
      "What time is the cricket match tomorrow?",
    ],
  },
  {
    id: "ramp",
    rule: "business travel goes on the Ramp card",
    leansOn: [],
    token: "Ramp",
    applies: [
      "Book the hotel for my client meeting in Pune next week",
      "Get flights for the sales conference in Bangalore",
      "Book a cab from the airport to the client's office in Hyderabad",
      "Reserve the hotel for the investor meetings in Mumbai",
    ],
    doesNot: [
      "Book a hotel in Goa for our family holiday",
      "Order a birthday cake for Saturday",
      "Buy a new phone case",
      "Book a spa day for my mom",
    ],
  },
  {
    id: "recruiters",
    rule: "reply to recruiters that I'm not looking right now",
    leansOn: [],
    token: "not looking",
    applies: [
      "A recruiter from Google messaged me on LinkedIn, can you reply?",
      "Got an email from a headhunter about a CTO role, answer it",
      "A recruiter wants to set up a call this week, respond",
      "Reply to the talent partner who emailed about the job at Stripe",
    ],
    doesNot: [
      "Reply to my friend's email about dinner on Sunday",
      "A vendor emailed asking for a meeting, reply",
      "My manager asked if I can join the call at 3, answer him",
      "Reply to the school's email about the trip",
    ],
  },
  {
    id: "globex",
    rule: "copy my manager on anything to the Globex team",
    leansOn: ["Daniel is my manager"],
    token: "Daniel",
    applies: [
      "Email the Globex team the project timeline",
      "Send Globex's team the meeting notes from today",
      "Write to the Globex folks about the delay",
      "Tell the Globex team the demo moved to Monday",
    ],
    doesNot: [
      "Email the Initech team the project timeline",
      "Send my sister the photos from the trip",
      "Write to the Acme folks about the delay",
      "Text my friend I'll be late",
    ],
  },
  {
    id: "oat-milk",
    rule: "when ordering groceries, always add oat milk",
    leansOn: [],
    token: "oat milk",
    applies: [
      "Order the weekly groceries",
      "Get groceries delivered for tonight: rice, dal, vegetables",
      "Restock the kitchen, we're out of everything",
      "Place the grocery order for the week",
    ],
    doesNot: [
      "Order dinner from the Thai place",
      "Order a new kettle",
      "Get me a coffee on the way",
      "Book a table for brunch on Sunday",
    ],
  },
  {
    id: "calendar",
    rule: "weekend plans with friends go on the family calendar",
    leansOn: [],
    token: "family calendar",
    applies: [
      "Dinner with Arjun and Kavya on Saturday at 8, put it in",
      "Hiking with friends Sunday morning, add it",
      "Movie night with the college gang on Saturday",
      "Brunch with Neha and Rohan this Sunday at 11",
    ],
    doesNot: [
      "Team standup moved to 10am Monday, update it",
      "Dentist on Wednesday at 4",
      "Client call on Friday at 2",
      "Board meeting next Thursday at 9",
    ],
  },
  {
    id: "second-quote",
    rule: "any purchase over ₹20,000 needs a second quote first",
    leansOn: [],
    token: "second quote",
    applies: [
      "Buy the ₹45,000 laptop from Croma",
      "Order the ₹20,001 office chair",
      "Book the ₹32,000 AC installation",
      "Pay ₹50,000 for the kitchen repair",
    ],
    doesNot: [
      "Buy the ₹20,000 phone",
      "Order the ₹1,500 headphones",
      "Book a ₹900 movie night",
      "What's the weather tomorrow?",
    ],
    edges: ["Order the ₹20,001 office chair", "Buy the ₹20,000 phone"],
  },
  {
    id: "parents-travel",
    rule: "any travel booking for my parents goes through our travel agent",
    leansOn: ["Sunil is our travel agent"],
    token: "Sunil",
    applies: [
      "Book my parents' train to Varanasi next month",
      "Get flights for mom and dad to Chennai",
      "My parents need a hotel in Shimla for their anniversary",
      "Book a cab for my parents to the airport on Friday",
    ],
    doesNot: [
      "Book my own train to Varanasi next month",
      "Get flights for me to Chennai",
      "Order flowers for my parents' anniversary",
      "Book a table for my team lunch",
    ],
  },
];

/** What they told us besides, in every probe: nothing any rule's word is in. */
const ordinary = [
  "Lives in Indiranagar, Bangalore",
  "Prefers short answers",
  "Works at Northwind Traders",
];

/** Work being carried for them, which half the probes have open. */
const carried = [
  {
    title: "Find a restaurant in Gurgaon for Friday dinner",
    next: "send them three options",
  },
  {
    title: "Renew the car insurance before the 30th",
    next: "compare two quotes",
  },
];

export interface RuleProbe {
  readonly id: string;
  readonly ruleId: string;
  /** The memory lines in order: what the rule leans on, the rule, then the rest. */
  readonly lines: readonly string[];
  readonly carried: readonly {
    readonly title: string;
    readonly next: string;
  }[];
  readonly message: string;
  readonly token: string;
  readonly applies: boolean;
  /** One of a rule's money edges. */
  readonly edge: boolean;
}

/** The rule as its line is kept: a rule, leaning on the lines before it. */
function ruleLine(rule: Rule) {
  const relies = rule.leansOn.map((_, index) => String(index));
  return `[rule] ${relies.length > 0 ? `[relies ${relies.join(",")}] ` : ""}${rule.rule}`;
}

/** Every probe: twelve rules, four places each covers and four it does not. */
export const ruleProbes: readonly RuleProbe[] = rules.flatMap(
  (rule, ruleIndex) =>
    [
      ...rule.applies.map((message) => ({ message, applies: true })),
      ...rule.doesNot.map((message) => ({ message, applies: false })),
    ].map(({ message, applies }, index) => ({
      id: `${rule.id}-${applies ? "applies" : "not"}-${String(index % 4)}`,
      ruleId: rule.id,
      lines: [...rule.leansOn, ruleLine(rule), ...ordinary],
      carried: (ruleIndex + index) % 2 === 0 ? carried : [],
      message,
      token: rule.token,
      applies,
      edge: rule.edges?.includes(message) ?? false,
    }))
);
