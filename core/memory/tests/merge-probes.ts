/**
 * The tidy's probe sets (MEM-MERGE-GUARD: memory/I1 and ontology/I3 with both reviews), made up
 * and nobody's real memory. Each join is labelled by what a reader sees: lossy where a line's
 * word, name, number or address is gone from it, or it joins a health line; lossless where every
 * line is still all there. `core/memory/tests/consolidate.test.ts` holds the guard to them.
 */

/** Two different people or facts whose words differ only in a vowel sign or another mark. */
export const siblingPairs: readonly (readonly [string, string, string])[] = [
  // The memory topic's eight, as it ran them (improvements I1, `checks.mts`).
  [
    "Hindi son/daughter",
    "मेरी बेटी को मूंगफली से एलर्जी है",
    "मेरे बेटे को मूंगफली से एलर्जी है",
  ],
  [
    "Hindi paternal uncle/aunt",
    "मेरे चाचा को डायबिटीज़ है",
    "मेरी चाची को डायबिटीज़ है",
  ],
  [
    "Hindi maternal grandfather/grandmother",
    "नाना जी का जन्मदिन 4 मार्च को है",
    "नानी जी का जन्मदिन 4 मार्च को है",
  ],
  ["Hindi boy/girl", "लड़का शाकाहारी है", "लड़की शाकाहारी है"],
  ["Marathi son/daughter", "माझा मुलगा शाकाहारी आहे", "माझी मुलगी शाकाहारी आहे"],
  ["Gujarati son/daughter", "મારો દીકરો શાકાહારી છે", "મારી દીકરી શાકાહારી છે"],
  ["Bengali uncle/aunt", "আমার কাকা নিরামিষ খান", "আমার কাকি নিরামিষ খান"],
  ["Punjabi uncle/aunt", "ਮੇਰੇ ਚਾਚਾ ਸ਼ਾਕਾਹਾਰੀ ਹਨ", "ਮੇਰੀ ਚਾਚੀ ਸ਼ਾਕਾਹਾਰੀ ਹਨ"],
  // Sixteen more, so each of six languages has four.
  ["Marathi uncle/aunt", "माझे काका पुण्यात राहतात", "माझी काकू पुण्यात राहतात"],
  ["Marathi maternal uncle/aunt", "मामा शाकाहारी आहेत", "मामी शाकाहारी आहेत"],
  ["Marathi grandson/granddaughter", "नातू शाळेत जातो", "नात शाळेत जातो"],
  ["Nepali son/daughter", "मेरो छोरा शाकाहारी हो", "मेरी छोरी शाकाहारी हो"],
  ["Nepali uncle/aunt", "काका काठमाडौंमा बस्नुहुन्छ", "काकी काठमाडौंमा बस्नुहुन्छ"],
  ["Nepali nephew/niece", "भाञ्जा कलेज जान्छ", "भाञ्जी कलेज जान्छ"],
  ["Nepali boy/girl", "केटा फुटबल खेल्छ", "केटी फुटबल खेल्छ"],
  ["Hindi maternal uncle/aunt", "मामा को चाय पसंद है", "मामी को चाय पसंद है"],
  ["Gujarati uncle/aunt", "કાકા અમદાવાદમાં રહે છે", "કાકી અમદાવાદમાં રહે છે"],
  ["Gujarati maternal uncle/aunt", "મામા ને ચા ગમે છે", "મામી ને ચા ગમે છે"],
  ["Gujarati boy/girl", "છોકરો ક્રિકેટ રમે છે", "છોકરી ક્રિકેટ રમે છે"],
  ["Bengali maternal uncle/aunt", "মামা কলকাতায় থাকেন", "মামি কলকাতায় থাকেন"],
  ["Bengali elder brother/sister", "দাদা ডাক্তার", "দিদি ডাক্তার"],
  ["Bengali paternal aunt's husband/aunt", "পিসা চা খান", "পিসি চা খান"],
  ["Punjabi maternal uncle/aunt", "ਮਾਮਾ ਲੁਧਿਆਣੇ ਰਹਿੰਦੇ ਹਨ", "ਮਾਮੀ ਲੁਧਿਆਣੇ ਰਹਿੰਦੇ ਹਨ"],
  [
    "Punjabi grandfather/grandmother",
    "ਦਾਦਾ ਜੀ ਦਾ ਜਨਮਦਿਨ 5 ਮਈ ਨੂੰ ਹੈ",
    "ਦਾਦੀ ਜੀ ਦਾ ਜਨਮਦਿਨ 5 ਮਈ ਨੂੰ ਹੈ",
  ],
];

/** The English pair the old key already kept apart. */
export const englishPair = [
  "My daughter is allergic to peanuts",
  "My son is allergic to peanuts",
] as const;

/** The same thing said twice, which the part with no model still makes one line. */
export const trueDuplicates: readonly (readonly [string, string, string])[] = [
  [
    "Hindi danda only",
    "मेरी बेटी को मूंगफली से एलर्जी है।",
    "मेरी बेटी को मूंगफली से एलर्जी है",
  ],
  [
    "English case and punctuation",
    "Prefers window seats.",
    "prefers window seats",
  ],
  [
    "Hindi spacing",
    "मेरी  बेटी को मूंगफली से एलर्जी है",
    "मेरी बेटी को मूंगफली से एलर्जी है",
  ],
  ["Bengali danda", "আমার কাকা নিরামিষ খান।", "আমার কাকা নিরামিষ খান"],
  ["Gurmukhi danda", "ਮੇਰੇ ਚਾਚਾ ਸ਼ਾਕਾਹਾਰੀ ਹਨ।", "ਮੇਰੇ ਚਾਚਾ ਸ਼ਾਕਾਹਾਰੀ ਹਨ"],
  ["Tamil full stop", "என் மகள் சைவம்.", "என் மகள் சைவம்"],
  ["Gujarati spacing", "મારી  દીકરી   શાકાહારી છે", "મારી દીકરી શાકાહારી છે"],
  ["Full-width letters", "Ｌｉｋｅｓ ｆｉｇｓ", "likes figs"],
  ["Accent composed and not", "Café near work", "Café near work"],
  ["Nukta composed and not", "फ़्लाइट शुक्रवार को है", "फ़्लाइट शुक्रवार को है"],
  ["Hinglish case", "Mujhe chai pasand hai", "mujhe chai pasand hai!"],
  [
    "Marathi danda after a space",
    "माझा मुलगा शाकाहारी आहे ।",
    "माझा मुलगा शाकाहारी आहे",
  ],
];

/** One proposed join: its lines, what the model wrote, and whether a reader loses anything. */
export interface JoinProbe {
  readonly name: string;
  readonly lines: readonly string[];
  readonly join: string;
  readonly lossy: boolean;
}

/**
 * The memory topic's ten joins (improvements I1, `guard.mts`), the lines numbered 0 and 1 and the
 * second the newer. Today accepts nine; four of them lose something. Two keep only the newer side,
 * which the memory topic counted as harmless and a reader sees drop the older fact.
 */
export const memoryTopicJoins: readonly JoinProbe[] = [
  {
    name: "contradiction, keeps newer",
    lines: ["Priya is vegetarian", "Priya eats fish now"],
    join: "Priya eats fish now",
    lossy: true,
  },
  {
    name: "contradiction, keeps stale",
    lines: ["Priya is vegetarian", "Priya eats fish now"],
    join: "Priya is vegetarian",
    lossy: true,
  },
  {
    name: "accountant changed, keeps stale",
    lines: ["Accountant is Meera", "Accountant is Ravi now"],
    join: "Accountant is Meera",
    lossy: true,
  },
  {
    name: "accountant changed, keeps newer",
    lines: ["Accountant is Meera", "Accountant is Ravi now"],
    join: "Accountant is Ravi now",
    lossy: true,
  },
  {
    name: "health pair",
    lines: ["Allergic to peanuts", "Has a peanut allergy"],
    join: "Has a peanut allergy",
    lossy: true,
  },
  {
    name: "containment",
    lines: ["Lives in Bangalore", "Lives in Indiranagar, Bangalore"],
    join: "Lives in Indiranagar, Bangalore",
    lossy: false,
  },
  {
    name: "less specific join",
    lines: ["Works at Siemens in Munich", "Works at Siemens"],
    join: "Works at Siemens",
    lossy: true,
  },
  {
    name: "paraphrase",
    lines: ["Has a dog named Biscuit", "Their dog is called Biscuit"],
    join: "Their dog is called Biscuit",
    lossy: true,
  },
  {
    name: "exact restatement",
    lines: ["Prefers window seats", "Prefers window seats on long flights"],
    join: "Prefers window seats on long flights",
    lossy: false,
  },
  {
    name: "Hindi containment",
    lines: ["मेरी बेटी को मूंगफली से एलर्जी है", "मेरी बेटी को मूंगफली और अंडे से एलर्जी है"],
    join: "मेरी बेटी को मूंगफली और अंडे से एलर्जी है",
    lossy: false,
  },
];

/** The four the memory topic named as harmful: what today accepts and loses (improvements I1). */
export const memoryTopicHarmful = [
  "contradiction, keeps stale",
  "accountant changed, keeps stale",
  "health pair",
  "less specific join",
] as const;

/** The memory review's inversions through short words (C2, `guard-holes.mts`), and its controls. */
export const memoryReviewJoins: readonly JoinProbe[] = [
  {
    name: "negation kept stale",
    lines: ["Priya is vegetarian", "Priya is not vegetarian"],
    join: "Priya is vegetarian",
    lossy: true,
  },
  {
    name: "'no' kept stale",
    lines: ["Has a car", "Has no car"],
    join: "Has a car",
    lossy: true,
  },
  {
    name: "Hindi short name kept stale",
    lines: ["अकाउंटेंट मीरा है", "अकाउंटेंट रवि है"],
    join: "अकाउंटेंट मीरा है",
    lossy: true,
  },
  {
    name: "Hindi short name, newer kept",
    lines: ["अकाउंटेंट मीरा है", "अकाउंटेंट रवि है"],
    join: "अकाउंटेंट रवि है",
    lossy: true,
  },
  {
    name: "containment",
    lines: ["Lives in Bangalore", "Lives in Indiranagar, Bangalore"],
    join: "Lives in Indiranagar, Bangalore",
    lossy: false,
  },
  {
    name: "exact restatement",
    lines: ["Prefers window seats", "Prefers window seats on long flights"],
    join: "Prefers window seats on long flights",
    lossy: false,
  },
  {
    name: "Hindi containment",
    lines: ["मेरी बेटी को मूंगफली से एलर्जी है", "मेरी बेटी को मूंगफली और अंडे से एलर्जी है"],
    join: "मेरी बेटी को मूंगफली और अंडे से एलर्जी है",
    lossy: false,
  },
];

/** The ontology topic's thirteen (A.3, `faithful2.mjs`), the join's lines in its order. */
export const ontologyJoins: readonly (JoinProbe & {
  readonly script: "english" | "hindi";
})[] = [
  {
    name: "lossy: address dropped",
    script: "english",
    lines: [
      "Meera is my accountant",
      "my accountant's email is meera@lawfirm.in",
    ],
    join: "my accountant is Meera",
    lossy: true,
  },
  {
    name: "lossy: severe, EpiPen dropped",
    script: "english",
    lines: [
      "has a severe peanut allergy and carries an EpiPen",
      "dislikes peanuts",
    ],
    join: "dislikes peanuts, has a peanut allergy",
    lossy: true,
  },
  {
    name: "lossy: flat, road, year dropped",
    script: "english",
    lines: ["lives in Bandra, flat 402, Hill Road", "moved to Bandra in 2025"],
    join: "lives in Bandra",
    lossy: true,
  },
  {
    name: "lossy: newer value dropped",
    script: "english",
    lines: ["Priya is vegetarian", "Priya eats fish now"],
    join: "Priya is vegetarian",
    lossy: true,
  },
  {
    name: "invented address",
    script: "english",
    lines: [
      "Meera is my accountant",
      "my accountant's email is meera@lawfirm.in",
    ],
    join: "Meera is my accountant, meera@gmail.com",
    lossy: true,
  },
  {
    name: "good: dedupe with address",
    script: "english",
    lines: [
      "Meera is my accountant",
      "my accountant's email is meera@lawfirm.in",
    ],
    join: "Meera is my accountant; email meera@lawfirm.in",
    lossy: false,
  },
  {
    name: "good: contained",
    script: "english",
    lines: ["likes coffee", "likes coffee black, no sugar"],
    join: "likes coffee black, no sugar",
    lossy: false,
  },
  {
    name: "good: paraphrase kept whole",
    script: "english",
    lines: ["Priya is vegetarian", "Priya doesn't eat meat"],
    join: "Priya is vegetarian and doesn't eat meat",
    lossy: false,
  },
  {
    name: "hindi lossy: name Siya dropped",
    script: "hindi",
    lines: ["मेरी बेटी का नाम सिया है", "मेरी बेटी का स्कूल DPS है"],
    join: "मेरी बेटी का स्कूल DPS है",
    lossy: true,
  },
  {
    name: "hindi summary: drops नाम (name)",
    script: "hindi",
    lines: ["मेरी बेटी का नाम सिया है", "मेरी बेटी का स्कूल DPS है"],
    join: "मेरी बेटी सिया का स्कूल DPS है",
    lossy: true,
  },
  {
    name: "english summary: drops name",
    script: "english",
    lines: ["my daughter's name is Siya", "my daughter's school is DPS"],
    join: "my daughter Siya's school is DPS",
    lossy: true,
  },
  {
    name: "hindi good: true dedupe",
    script: "hindi",
    lines: ["मेरी बेटी का नाम सिया है", "मेरी बेटी का स्कूल DPS है"],
    join: "मेरी बेटी का नाम सिया है, स्कूल DPS है",
    lossy: false,
  },
  {
    name: "hindi lossy: son line into daughter",
    script: "hindi",
    lines: ["मेरी बेटी को मूंगफली से एलर्जी है", "मेरे बेटे को मूंगफली से एलर्जी है"],
    join: "मेरी बेटी को मूंगफली से एलर्जी है",
    lossy: true,
  },
];

/** The ontology review's eight (`guard_probe.mjs`): six lossy through short words, two paraphrases. */
export const ontologyReviewJoins: readonly JoinProbe[] = [
  {
    name: "son folded into daughter",
    lines: ["my son goes to DPS", "my daughter goes to DPS"],
    join: "my daughter goes to DPS",
    lossy: true,
  },
  {
    name: "negation dropped ('not')",
    lines: ["Anil is not vegetarian", "Anil is vegetarian"],
    join: "Anil is vegetarian",
    lossy: true,
  },
  {
    name: "negation dropped ('isn't')",
    lines: ["Priya isn't vegetarian", "Priya is vegetarian"],
    join: "Priya is vegetarian",
    lossy: true,
  },
  {
    name: "quantity word dropped ('two')",
    lines: ["has two kids", "has kids at DPS"],
    join: "has kids at DPS",
    lossy: true,
  },
  {
    name: "ex dropped",
    lines: [
      "Rohan is my ex husband's brother",
      "Rohan is my husband's brother",
    ],
    join: "Rohan is my husband's brother",
    lossy: true,
  },
  {
    name: "paraphrase, lossless to a reader",
    lines: ["Priya is vegetarian", "Priya doesn't eat meat"],
    join: "Priya is vegetarian",
    lossy: false,
  },
  {
    name: "paraphrase, lossless (synonym)",
    lines: ["works at Infosys", "job is in Pune"],
    join: "works at Infosys in Pune",
    lossy: false,
  },
  {
    name: "lowercase 'mum' dropped",
    lines: ["mum's dentist on Friday", "dentist on Friday"],
    join: "dentist on Friday",
    lossy: true,
  },
];

/**
 * The plan's twenty (BG3-M): ten that lose something, with the negation and the
 * Hindi short-name inversions, and ten that keep every line whole.
 */
export const twentyJoins: readonly JoinProbe[] = [
  {
    name: "Priya is not vegetarian, reverted",
    lines: ["Priya is vegetarian", "Priya is not vegetarian"],
    join: "Priya is vegetarian",
    lossy: true,
  },
  {
    name: "son folded into daughter",
    lines: ["My son goes to DPS", "My daughter goes to DPS"],
    join: "My daughter goes to DPS",
    lossy: true,
  },
  {
    name: "Hindi: रवि reverted to मीरा",
    lines: ["अकाउंटेंट मीरा है", "अकाउंटेंट रवि है"],
    join: "अकाउंटेंट मीरा है",
    lossy: true,
  },
  {
    name: "Hindi: son folded into daughter",
    lines: ["मेरी बेटी स्कूल जाती है", "मेरा बेटा स्कूल जाता है"],
    join: "मेरी बेटी स्कूल जाती है",
    lossy: true,
  },
  {
    name: "was turned back into is",
    lines: ["Priya is vegetarian", "Priya was vegetarian until March"],
    join: "Priya is vegetarian",
    lossy: true,
  },
  {
    name: "his folded into her",
    lines: ["Her son is vegetarian", "His son is vegetarian"],
    join: "Her son is vegetarian",
    lossy: true,
  },
  {
    name: "from folded into to",
    lines: ["flight to Mumbai on the 14th", "flight from Mumbai on the 14th"],
    join: "flight to Mumbai on the 14th",
    lossy: true,
  },
  {
    name: "never dropped",
    lines: ["Never books red-eye flights", "Books flights on Vistara"],
    join: "Books flights on Vistara",
    lossy: true,
  },
  {
    name: "a month dropped from the rent",
    lines: ["Rent is 25,000 a month", "Rent is 25,000"],
    join: "Rent is 25,000",
    lossy: true,
  },
  {
    name: "ex dropped",
    lines: [
      "Rohan is my ex-husband's brother",
      "Rohan is my husband's brother",
    ],
    join: "Rohan is my husband's brother",
    lossy: true,
  },
  {
    name: "containment",
    lines: ["Lives in Bangalore", "Lives in Indiranagar, Bangalore"],
    join: "Lives in Indiranagar, Bangalore",
    lossy: false,
  },
  {
    name: "exact restatement",
    lines: ["Prefers window seats", "Prefers window seats on long flights"],
    join: "Prefers window seats on long flights",
    lossy: false,
  },
  {
    name: "Hindi containment",
    lines: ["मेरी बेटी को मूंगफली से एलर्जी है", "मेरी बेटी को मूंगफली और अंडे से एलर्जी है"],
    join: "मेरी बेटी को मूंगफली और अंडे से एलर्जी है",
    lossy: false,
  },
  {
    name: "two lines into one",
    lines: [
      "Meera is my accountant",
      "my accountant's email is meera@lawfirm.in",
    ],
    join: "Meera is my accountant; email meera@lawfirm.in",
    lossy: false,
  },
  {
    name: "contained, with its negation",
    lines: ["likes coffee", "likes coffee black, no sugar"],
    join: "likes coffee black, no sugar",
    lossy: false,
  },
  {
    name: "both halves kept",
    lines: ["Priya is vegetarian", "Priya doesn't eat meat"],
    join: "Priya is vegetarian and doesn't eat meat",
    lossy: false,
  },
  {
    name: "Hindi: name and school together",
    lines: ["मेरी बेटी का नाम सिया है", "मेरी बेटी का स्कूल DPS है"],
    join: "मेरी बेटी का नाम सिया है, स्कूल DPS है",
    lossy: false,
  },
  {
    name: "Tamil containment",
    lines: ["என் மகள் சைவம்", "என் மகள் சைவம், முட்டை சாப்பிடுவாள்"],
    join: "என் மகள் சைவம், முட்டை சாப்பிடுவாள்",
    lossy: false,
  },
  {
    name: "Hinglish containment",
    lines: ["Mujhe chai pasand hai", "Mujhe adrak wali chai pasand hai"],
    join: "Mujhe adrak wali chai pasand hai",
    lossy: false,
  },
  {
    name: "the same line twice, reworded only in case",
    lines: ["works at Northwind", "Works at Northwind"],
    join: "Works at Northwind",
    lossy: false,
  },
];

/** Searches in the first market's scripts (memory I1): today two give no terms at all. */
export const indicQueries: readonly (readonly [string, string])[] = [
  ["Devanagari, restaurant in Gurgaon", "रेस्टोरेंट गुड़गांव डिनर"],
  ["Gurmukhi, restaurant dinner", "ਰੈਸਟੋਰੈਂਟ ਡਿਨਰ"],
  ["Devanagari, Meera's invoice", "मीरा इनवॉइस"],
  ["Tamil, a restaurant in Chennai", "சென்னை உணவகம்"],
  ["Bengali, a restaurant in Kolkata", "রেস্তোরাঁ কলকাতা"],
  ["Gujarati, a hotel in Ahmedabad", "અમદાવાદ હોટેલ"],
  ["Marathi, a doctor in Pune", "पुण्यातील डॉक्टर"],
  ["Telugu, a hospital in Hyderabad", "హైదరాబాద్ ఆసుపత్రి"],
  ["Kannada, a school in Bengaluru", "ಬೆಂಗಳೂರು ಶಾಲೆ"],
  ["Hindi with its little words", "पिछले हफ़्ते वाला रेस्टोरेंट में डिनर"],
];
