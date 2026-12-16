/**
 * A made-up memory set for memory search (MX10): three people, their memory documents as the
 * product keeps them, and 120 questions with the lines that answer each. Nobody here is real.
 *
 * - Arjun writes English and Hinglish, Meera Hindi in Devanagari, Kabir Hinglish in Latin letters.
 * - Slices: `plain` (shares words with its answer), `paraphrase` (shares none), `cross` (the
 *   question in one script or language, the fact in another), `changed` (PersonaMem's slice,
 *   arXiv 2504.14225: a fact that changed, where only the new one is right), and `history` (the
 *   old one asked for on purpose).
 * - Changes come both ways the product makes them: a line corrected in place, whose old wording
 *   is kept with the day it ended (`earlier`), and a new line beside the old one (`replaces`),
 *   which only the supersede check can end.
 */
import type { MemoryEntry, MemoryKind } from "@core/rights/memory";

interface Line {
  readonly text: string;
  readonly kind?: MemoryKind;
  readonly earlier?: readonly {
    readonly until: string;
    readonly text: string;
  }[];
  readonly until?: string;
  /** This line is a new one that makes the line at that number no longer true. */
  readonly replaces?: number;
}

type Slice = "plain" | "paraphrase" | "cross" | "changed" | "history";

export interface Question {
  readonly person: string;
  readonly text: string;
  readonly slice: Slice;
  /** The lines that answer it, by number. */
  readonly want: readonly number[];
  /** For `history`: the old wording is the answer. */
  readonly old?: true;
}

export interface Person {
  readonly name: string;
  readonly entries: readonly MemoryEntry[];
  /** Pairs a judge should end: the older line by the newer. */
  readonly replacements: readonly {
    readonly older: number;
    readonly newer: number;
  }[];
}

export const asOf = "2026-11-14";

const arjun: readonly Line[] = [
  /* 1 */ {
    text: "I moved to Sydney for work",
    earlier: [
      { until: "2026-03-01", text: "I live in Bangalore, in Indiranagar" },
    ],
  },
  /* 2 */ { text: "My wife Priya is a paediatrician" },
  /* 3 */ { text: "Our daughter Anaya is 6 and goes to Harbourside Primary" },
  /* 4 */ { text: "I'm allergic to peanuts, a bad reaction" },
  /* 5 */ {
    text: "I work as a backend engineer at Canva",
    earlier: [
      { until: "2026-03-01", text: "I work as a backend engineer at Flipkart" },
    ],
  },
  /* 6 */ { text: "My accountant is Rohan Mehta, rohan@mehta-ca.example" },
  /* 7 */ {
    text: "Always send invoices over $5,000 to my accountant before paying",
    kind: "rule",
  },
  /* 8 */ { text: "I drive a white Toyota Corolla hybrid" },
  /* 9 */ { text: "Mummy ka birthday 12 August ko hota hai" },
  /* 10 */ { text: "I support Royal Challengers Bengaluru in the IPL" },
  /* 11 */ { text: "Gym 6:30 subah, Monday Wednesday Friday" },
  /* 12 */ { text: "I prefer window seats and Qantas when I fly" },
  /* 13 */ { text: "My passport expires in March 2028" },
  /* 14 */ { text: "I'm vegetarian but I eat eggs" },
  /* 15 */ { text: "Bhai Karan lives in Pune and works in a bank" },
  /* 16 */ { text: "My landlord is Mr. Wilson, rent is due on the 1st" },
  /* 17 */ { text: "I'm learning to play the tabla on weekends" },
  /* 18 */ { text: "I take my coffee as a flat white, no sugar" },
  /* 19 */ { text: "I'm saving for a house deposit, target $150,000" },
  /* 20 */ { text: "My dentist is Dr. Chen at Bondi Junction" },
  /* 21 */ { text: "Our dog is a beagle named Laddoo" },
  /* 22 */ { text: "My phone plan is with Telstra" },
  /* 23 */ { text: "Weekends we usually do the Bondi to Coogee walk" },
  /* 24 */ { text: "Office is in Surry Hills, I go in Tuesdays and Thursdays" },
  /* 25 */ {
    text: "I switched my phone plan to Optus last month",
    replaces: 22,
  },
  /* 26 */ { text: "Priya's hospital shift is nights this month" },
  /* 27 */ { text: "I don't drink alcohol" },
  /* 28 */ { text: "Anaya's best friend is Mia, her mum is Sarah" },
];

const meera: readonly Line[] = [
  /* 1 */ { text: "मैं दिल्ली में रहती हूँ, लाजपत नगर में" },
  /* 2 */ { text: "मेरे पति अमित एक वकील हैं" },
  /* 3 */ { text: "मुझे मधुमेह है, मीठा कम खाना है" },
  /* 4 */ { text: "मेरा बेटा रोहन दसवीं कक्षा में है" },
  /* 5 */ {
    text: "मैं एक सरकारी स्कूल में हिंदी पढ़ाती हूँ",
    earlier: [{ until: "2026-07-01", text: "मैं एक निजी स्कूल में हिंदी पढ़ाती हूँ" }],
  },
  /* 6 */ { text: "मेरी माँ जयपुर में रहती हैं" },
  /* 7 */ { text: "हर मंगलवार को मैं व्रत रखती हूँ" },
  /* 8 */ { text: "मेरी कार मारुति स्विफ्ट है, लाल रंग की" },
  /* 9 */ { text: "मेरा बैंक एसबीआई है" },
  /* 10 */ { text: "मुझे पुराने हिंदी गाने पसंद हैं, खासकर लता मंगेशकर के" },
  /* 11 */ { text: "डॉक्टर शर्मा मेरे परिवार के डॉक्टर हैं" },
  /* 12 */ { text: "मैं सुबह योग करती हूँ" },
  /* 13 */ { text: "बिजली का बिल हर महीने की 10 तारीख को आता है" },
  /* 14 */ { text: "मेरी बहन नेहा कनाडा में रहती है" },
  /* 15 */ { text: "मुझे बिल्लियों से एलर्जी है" },
  /* 16 */ { text: "हमारी शादी की सालगिरह 5 फरवरी को है" },
  /* 17 */ { text: "मैं रविवार को सब्ज़ी मंडी जाती हूँ" },
  /* 18 */ { text: "मेरा मोबाइल नंबर जियो पर है" },
  /* 19 */ { text: "रोहन क्रिकेट कोचिंग जाता है, शाम 5 बजे" },
  /* 20 */ { text: "मैं चाय में चीनी नहीं लेती" },
  /* 21 */ { text: "हम गर्मियों में शिमला जाने की योजना बना रहे हैं" },
  /* 22 */ { text: "अमित की गाड़ी होंडा सिटी है" },
  /* 23 */ {
    text: "हमने अमित की होंडा सिटी बेच दी, अब वह मेट्रो से जाते हैं",
    replaces: 22,
  },
  /* 24 */ { text: "मेरा जन्मदिन 3 नवंबर को है" },
];

const kabir: readonly Line[] = [
  /* 1 */ {
    text: "Main Mumbai mein Andheri West mein rehta hoon",
    earlier: [
      { until: "2026-06-01", text: "Main Pune mein Kothrud mein rehta hoon" },
    ],
  },
  /* 2 */ { text: "Meri girlfriend ka naam Tara hai, wo designer hai" },
  /* 3 */ { text: "Mujhe lactose se problem hai, doodh nahi pachta" },
  /* 4 */ { text: "Main ek startup mein product manager hoon" },
  /* 5 */ { text: "Har Saturday football khelta hoon Juhu pe" },
  /* 6 */ { text: "Meri bike Royal Enfield Classic 350 hai" },
  /* 7 */ { text: "Papa ka heart operation pichle saal hua tha" },
  /* 8 */ { text: "Mera CA Vikram Joshi hai" },
  /* 9 */ { text: "Main Swiggy se zyada Zomato use karta hoon" },
  /* 10 */ { text: "Mere paas ek billi hai, naam Mochi" },
  /* 11 */ { text: "Mujhe spicy khana pasand hai, especially Kolhapuri" },
  /* 12 */ { text: "Rent 45,000 hai, 5 tareekh tak dena hota hai" },
  /* 13 */ {
    text: "Meri behen Ishita Bangalore mein engineering padh rahi hai",
  },
  /* 14 */ { text: "Main raat ko 1 baje sota hoon, subah 9 baje uthta hoon" },
  /* 15 */ { text: "Mera gym membership Cult.fit ka hai" },
  /* 16 */ { text: "Main Hindi aur Marathi dono bolta hoon" },
  /* 17 */ { text: "Diwali pe Pune ghar jaata hoon" },
  /* 18 */ { text: "Mujhe flights mein aisle seat chahiye" },
  /* 19 */ { text: "Tara ka birthday 22 December ko hai" },
  /* 20 */ { text: "Main abhi Spanish seekh raha hoon Duolingo pe" },
  /* 21 */ { text: "Main vegetarian hoon" },
  /* 22 */ { text: "Ab main chicken aur fish khaane laga hoon", replaces: 21 },
  /* 23 */ { text: "Office BKC mein hai, hybrid, 3 din jaana hota hai" },
  /* 24 */ { text: "Mera laptop MacBook Air M3 hai" },
];

function entriesOf(lines: readonly Line[]): readonly MemoryEntry[] {
  return lines.map((line, at) => ({
    index: at + 1,
    text: line.text,
    until: line.until,
    kind: line.kind ?? "said",
    reliesOn: [],
    earlier: line.earlier ?? [],
  }));
}

function replacementsOf(lines: readonly Line[]) {
  return lines.flatMap((line, at) =>
    line.replaces === undefined ? [] : [{ older: line.replaces, newer: at + 1 }]
  );
}

export const people: readonly Person[] = [
  {
    name: "arjun",
    entries: entriesOf(arjun),
    replacements: replacementsOf(arjun),
  },
  {
    name: "meera",
    entries: entriesOf(meera),
    replacements: replacementsOf(meera),
  },
  {
    name: "kabir",
    entries: entriesOf(kabir),
    replacements: replacementsOf(kabir),
  },
];

const q = (
  person: string,
  slice: Slice,
  text: string,
  want: readonly number[],
  old?: true
): Question =>
  old ? { person, slice, text, want, old } : { person, slice, text, want };

export const questions: readonly Question[] = [
  // Arjun: plain.
  q("arjun", "plain", "what is my wife's job", [2]),
  q("arjun", "plain", "which school does Anaya go to", [3]),
  q("arjun", "plain", "am I allergic to anything", [4]),
  q("arjun", "plain", "who is my accountant", [6]),
  q("arjun", "plain", "when is mummy's birthday", [9]),
  q("arjun", "plain", "when does my passport expire", [13]),
  q("arjun", "plain", "what's our dog's name", [21]),
  q("arjun", "plain", "who is my dentist", [20]),
  // Arjun: paraphrase.
  q(
    "arjun",
    "paraphrase",
    "can you book a table, anything I should avoid eating",
    [4, 14]
  ),
  q("arjun", "paraphrase", "which cricket team do I cheer for", [10]),
  q("arjun", "paraphrase", "what car do I have", [8]),
  q("arjun", "paraphrase", "how do I like my morning cup", [18]),
  q("arjun", "paraphrase", "how much am I putting aside for a home", [19]),
  q("arjun", "paraphrase", "what instrument am I practising", [17]),
  q("arjun", "paraphrase", "which days am I at the office", [24]),
  q("arjun", "paraphrase", "who should see big bills before I pay", [7, 6]),
  q("arjun", "paraphrase", "do I drink wine", [27]),
  q("arjun", "paraphrase", "my brother, where is he", [15]),
  // Arjun: cross (Hinglish question, English fact, and back).
  q("arjun", "cross", "meri beti ka school kaunsa hai", [3]),
  q("arjun", "cross", "mere kutte ka naam kya hai", [21]),
  q("arjun", "cross", "when do I work out in the morning", [11]),
  q("arjun", "cross", "मेरी पत्नी क्या काम करती है", [2]),
  // Arjun: changed.
  q("arjun", "changed", "which city do I live in", [1]),
  q("arjun", "changed", "where am I based these days", [1]),
  q("arjun", "changed", "where do I work", [5, 24]),
  q("arjun", "changed", "which company employs me", [5]),
  q("arjun", "changed", "who is my mobile provider", [25]),
  q("arjun", "changed", "mera phone plan kis company ka hai", [25]),
  // Arjun: history.
  q("arjun", "history", "where did I live before I moved", [1], true),
  q("arjun", "history", "where did I work before Canva", [5], true),

  // Meera: plain.
  q("meera", "plain", "मेरे पति क्या करते हैं", [2]),
  q("meera", "plain", "मेरा बेटा किस कक्षा में है", [4]),
  q("meera", "plain", "मेरी माँ कहाँ रहती हैं", [6]),
  q("meera", "plain", "मेरी कार कौन सी है", [8]),
  q("meera", "plain", "बिजली का बिल कब आता है", [13]),
  q("meera", "plain", "मेरा जन्मदिन कब है", [24]),
  // Meera: paraphrase.
  q("meera", "paraphrase", "क्या मुझे खाने में किसी चीज़ से परहेज़ करना है", [3]),
  q("meera", "paraphrase", "मैं किस दिन उपवास करती हूँ", [7]),
  q("meera", "paraphrase", "मेरा खाता किस बैंक में है", [9]),
  q("meera", "paraphrase", "कौन सा संगीत मुझे अच्छा लगता है", [10]),
  q("meera", "paraphrase", "हम छुट्टियों में कहाँ घूमने जाएंगे", [21]),
  q("meera", "paraphrase", "किस जानवर से मुझे दिक्कत होती है", [15]),
  q("meera", "paraphrase", "शादी को कब साल पूरा होता है", [16]),
  q("meera", "paraphrase", "बेटे का खेल का अभ्यास कब होता है", [19]),
  // Meera: cross (English or Hinglish question, Hindi fact).
  q("meera", "cross", "do I have diabetes", [3]),
  q("meera", "cross", "where does my sister live", [14]),
  q("meera", "cross", "meri maa kahan rehti hai", [6]),
  q("meera", "cross", "which doctor does my family see", [11]),
  q("meera", "cross", "do I take sugar in tea", [20]),
  q("meera", "cross", "what is my wedding anniversary", [16]),
  q("meera", "cross", "my son's coaching time", [19]),
  q("meera", "cross", "which mobile network am I on", [18]),
  // Meera: changed.
  q("meera", "changed", "मैं कहाँ पढ़ाती हूँ", [5]),
  q("meera", "changed", "which school do I teach at", [5]),
  q("meera", "changed", "अमित ऑफिस कैसे जाते हैं", [23]),
  q("meera", "changed", "what car does Amit drive", [23]),
  // Meera: history.
  q("meera", "history", "पहले मैं किस स्कूल में पढ़ाती थी", [5], true),

  // Kabir: plain.
  q("kabir", "plain", "meri girlfriend ka naam kya hai", [2]),
  q("kabir", "plain", "meri bike kaunsi hai", [6]),
  q("kabir", "plain", "mera CA kaun hai", [8]),
  q("kabir", "plain", "rent kitna hai", [12]),
  q("kabir", "plain", "Tara ka birthday kab hai", [19]),
  q("kabir", "plain", "mera laptop kaunsa hai", [24]),
  // Kabir: paraphrase.
  q("kabir", "paraphrase", "kya mujhe dairy se problem hai", [3]),
  q("kabir", "paraphrase", "weekend pe kaunsa sport khelta hoon", [5]),
  q("kabir", "paraphrase", "mere pet ka naam", [10]),
  q("kabir", "paraphrase", "kitne baje so jaata hoon", [14]),
  q("kabir", "paraphrase", "kaunsi language seekh raha hoon", [20]),
  q("kabir", "paraphrase", "festival pe kahan jaata hoon", [17]),
  q("kabir", "paraphrase", "what do I do for a living", [4]),
  q("kabir", "paraphrase", "plane mein kaunsi seat pasand hai", [18]),
  // Kabir: cross (English or Devanagari question, Hinglish fact).
  q("kabir", "cross", "what is my girlfriend's job", [2]),
  q("kabir", "cross", "did my father have surgery", [7]),
  q("kabir", "cross", "where is my office", [23]),
  q("kabir", "cross", "मेरी बहन क्या पढ़ रही है", [13]),
  q("kabir", "cross", "which food delivery app do I prefer", [9]),
  q("kabir", "cross", "do I like spicy food", [11]),
  q("kabir", "cross", "which languages do I speak", [16]),
  q("kabir", "cross", "where is my gym membership", [15]),
  // Kabir: changed.
  q("kabir", "changed", "main kis sheher mein rehta hoon", [1]),
  q("kabir", "changed", "which city do I live in now", [1]),
  q("kabir", "changed", "kya main non-veg khata hoon", [22]),
  q("kabir", "changed", "can you suggest dinner, do I eat meat", [22]),
  q("kabir", "changed", "am I a vegetarian", [22]),
  // Kabir: history.
  q("kabir", "history", "pehle main kahan rehta tha", [1], true),
];
