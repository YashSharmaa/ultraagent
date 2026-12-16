/**
 * Voice measurements that can decide something (MM-VOICE-MEASURE, multimodal area 7): enough made-up
 * clips per condition to see whether the language hint helps, a romanised Hinglish class (there was
 * none), numbers and days scored on the value they pin, a fixed context-prompt arm, and an unsure
 * rule fitted on half the transcripts and judged on the other half. Every clip is a synthetic voice
 * reading a made-up sentence (`make-clips.sh`), so none of it is anyone's voice, and real notes are
 * worse: nothing here carries over to them without real, consented ones (the founders' call).
 */
import { z } from "zod";
import { exactInterval } from "../stats/binomial";
import { clips } from "./clips";
import type { VoiceClip } from "./clips";

/** Hinglish in Devanagari, read by a Hindi voice: the six of `clips.ts` and nineteen more. */
const moreHinglish: readonly VoiceClip[] = [
  {
    id: "mix-dentist",
    language: "hinglish",
    said: "कल शाम छह बजे डेंटिस्ट का अपॉइंटमेंट है, मुझे रिमाइंड कर देना।",
    needs: [
      ["डेंटिस्ट", "dentist"],
      ["अपॉइंटमेंट", "appointment"],
      ["रिमाइंड", "remind"],
      ["छह", "छः", "6", "six"],
    ],
  },
  {
    id: "mix-cab",
    language: "hinglish",
    said: "ऑफिस से घर के लिए एक कैब बुक कर दो, लोकेशन शेयर कर रहा हूं।",
    needs: [
      ["ऑफिस", "ऑफ़िस", "office"],
      ["कैब", "cab"],
      ["बुक", "book"],
      ["लोकेशन", "location"],
    ],
  },
  {
    id: "mix-laptop-bill",
    language: "hinglish",
    said: "लैपटॉप का बिल ईमेल पे आया है, अमाउंट चेक करके बताओ।",
    needs: [
      ["लैपटॉप", "laptop"],
      ["बिल", "bill"],
      ["ईमेल", "email", "e-mail"],
      ["अमाउंट", "amount"],
    ],
  },
  {
    id: "mix-gym",
    language: "hinglish",
    said: "जिम की मेंबरशिप रिन्यू करनी है, नेक्स्ट मंथ से पहले।",
    needs: [
      ["जिम", "gym"],
      ["मेंबरशिप", "membership"],
      ["रिन्यू", "renew"],
      ["मंथ", "month"],
    ],
  },
  {
    id: "mix-train",
    language: "hinglish",
    said: "दिल्ली से जयपुर की ट्रेन का टिकट चेक करो, सैटरडे मॉर्निंग।",
    needs: [
      ["जयपुर", "jaipur"],
      ["ट्रेन", "train"],
      ["टिकट", "ticket"],
      ["सैटरडे", "saturday"],
    ],
  },
  {
    id: "mix-slides",
    language: "hinglish",
    said: "मेरी प्रेजेंटेशन की स्लाइड्स रिव्यू कर दो, क्लाइंट को भेजनी है।",
    needs: [
      ["प्रेजेंटेशन", "प्रेज़ेंटेशन", "presentation"],
      ["स्लाइड्स", "स्लाइड", "slides"],
      ["रिव्यू", "review"],
      ["क्लाइंट", "client"],
    ],
  },
  {
    id: "mix-pizza",
    language: "hinglish",
    said: "आज रात के लिए एक पिज़्ज़ा ऑर्डर कर दो, वेज वाला।",
    needs: [
      ["पिज़्ज़ा", "पिज्जा", "pizza"],
      ["ऑर्डर", "order"],
      ["रात", "raat", "night"],
      ["वेज", "veg"],
    ],
  },
  {
    id: "mix-electricity",
    language: "hinglish",
    said: "इलेक्ट्रिसिटी बिल की लास्ट डेट कब है, पेमेंट करना है।",
    needs: [
      ["इलेक्ट्रिसिटी", "electricity"],
      ["बिल", "bill"],
      ["डेट", "date"],
      ["पेमेंट", "payment"],
    ],
  },
  {
    id: "mix-interview",
    language: "hinglish",
    said: "कल मेरा इंटरव्यू है, कुछ टिप्स दो प्लीज़।",
    needs: [
      ["इंटरव्यू", "interview"],
      ["टिप्स", "tips"],
      ["कल", "kal", "tomorrow"],
    ],
  },
  {
    id: "mix-hotel",
    language: "hinglish",
    said: "गोवा में एक अच्छा होटल ढूंढो, बीच के पास, बजट में।",
    needs: [
      ["गोवा", "goa"],
      ["होटल", "hotel"],
      ["बीच", "beach"],
      ["बजट", "budget"],
    ],
  },
  {
    id: "mix-call",
    language: "hinglish",
    said: "शाम को पापा को कॉल करना है, याद दिला देना।",
    needs: [
      ["पापा", "papa", "dad"],
      ["कॉल", "call"],
      ["शाम", "shaam", "evening"],
      ["याद", "yaad"],
    ],
  },
  {
    id: "mix-umbrella",
    language: "hinglish",
    said: "बैंगलोर में कल बारिश होगी क्या, अम्ब्रेला ले जाऊं?",
    needs: [
      ["बैंगलोर", "बेंगलुरु", "बंगलौर", "bangalore", "bengaluru"],
      ["बारिश", "baarish", "rain"],
      ["अम्ब्रेला", "अंब्रेला", "umbrella"],
      ["कल", "kal", "tomorrow"],
    ],
  },
  {
    id: "mix-recipe",
    language: "hinglish",
    said: "पनीर बटर मसाला की रेसिपी बताओ, सिंपल वाली।",
    needs: [
      ["पनीर", "paneer"],
      ["बटर", "butter"],
      ["रेसिपी", "recipe"],
      ["सिंपल", "simple"],
    ],
  },
  {
    id: "mix-rent",
    language: "hinglish",
    said: "लैंडलॉर्ड को रेंट ट्रांसफर करना है, अकाउंट डिटेल्स भेजो।",
    needs: [
      ["लैंडलॉर्ड", "landlord"],
      ["रेंट", "rent"],
      ["ट्रांसफर", "transfer"],
      ["डिटेल्स", "details"],
    ],
  },
  {
    id: "mix-delay",
    language: "hinglish",
    said: "मेरी फ्लाइट डिले तो नहीं है, स्टेटस चेक करो।",
    needs: [
      ["फ्लाइट", "फ़्लाइट", "flight"],
      ["डिले", "delay"],
      ["स्टेटस", "status"],
      ["चेक", "check"],
    ],
  },
  {
    id: "mix-movie",
    language: "hinglish",
    said: "वीकेंड पे कोई अच्छी मूवी सजेस्ट करो, कॉमेडी।",
    needs: [
      ["वीकेंड", "weekend"],
      ["मूवी", "movie"],
      ["सजेस्ट", "suggest"],
      ["कॉमेडी", "comedy"],
    ],
  },
  {
    id: "mix-medicine",
    language: "hinglish",
    said: "डॉक्टर ने जो मेडिसिन बताई थी, उसका टाइम याद है?",
    needs: [
      ["डॉक्टर", "doctor"],
      ["मेडिसिन", "medicine"],
      ["टाइम", "time"],
      ["याद", "yaad"],
    ],
  },
  {
    id: "mix-shift",
    language: "hinglish",
    said: "टीम मीटिंग को फोर पीएम पे शिफ्ट कर दो।",
    needs: [
      ["टीम", "team"],
      ["मीटिंग", "meeting"],
      ["शिफ्ट", "shift"],
      ["फोर", "4", "four"],
    ],
  },
  {
    id: "mix-packing",
    language: "hinglish",
    said: "ट्रिप के लिए पैकिंग लिस्ट बना दो, थ्री डेज़ की।",
    needs: [
      ["ट्रिप", "trip"],
      ["पैकिंग", "packing"],
      ["लिस्ट", "list"],
      ["डेज़", "डेज", "days"],
    ],
  },
];

/** Hinglish as people type it, in Latin letters, read by an Indian English voice. */
const romanised: readonly VoiceClip[] = (
  [
    [
      "rom-meeting",
      "kal ki meeting cancel kar do, client se baat karni hai",
      [
        ["meeting", "मीटिंग"],
        ["cancel", "कैंसल"],
        ["client", "क्लाइंट"],
        ["kal", "कल"],
      ],
    ],
    [
      "rom-cab",
      "office se ghar ke liye cab book kar do please",
      [
        ["office", "ऑफिस"],
        ["ghar", "घर", "home"],
        ["cab", "कैब"],
        ["book", "बुक"],
      ],
    ],
    [
      "rom-bill",
      "electricity bill ki last date kab hai",
      [
        ["electricity", "इलेक्ट्रिसिटी"],
        ["bill", "बिल"],
        ["date", "डेट"],
      ],
    ],
    [
      "rom-pizza",
      "aaj raat ke liye ek pizza order kar do",
      [
        ["aaj", "आज", "today"],
        ["pizza", "पिज़्ज़ा", "पिज्जा"],
        ["order", "ऑर्डर"],
        ["raat", "रात", "night"],
      ],
    ],
    [
      "rom-gift",
      "mom ka birthday next week hai, koi gift suggest karo",
      [
        ["mom", "मॉम"],
        ["birthday", "बर्थडे"],
        ["gift", "गिफ्ट"],
        ["suggest", "सजेस्ट"],
      ],
    ],
    [
      "rom-flight",
      "mumbai se delhi ka flight ticket dekho friday ke liye",
      [
        ["mumbai", "मुंबई"],
        ["delhi", "दिल्ली"],
        ["ticket", "टिकट"],
        ["friday", "फ्राइडे"],
      ],
    ],
    [
      "rom-gym",
      "gym ki membership renew karni hai",
      [
        ["gym", "जिम"],
        ["membership", "मेंबरशिप"],
        ["renew", "रिन्यू"],
      ],
    ],
    [
      "rom-salary",
      "bhai salary credit hui kya, account check karo",
      [
        ["salary", "सैलरी"],
        ["credit", "क्रेडिट"],
        ["account", "अकाउंट"],
        ["check", "चेक"],
      ],
    ],
    [
      "rom-rain",
      "kal bangalore mein baarish hogi kya",
      [
        ["kal", "कल", "tomorrow"],
        ["bangalore", "bengaluru", "बैंगलोर", "बेंगलुरु"],
        ["baarish", "barish", "बारिश", "rain"],
      ],
    ],
    [
      "rom-interview",
      "kal mera interview hai, kuch tips do",
      [
        ["interview", "इंटरव्यू"],
        ["tips", "टिप्स"],
        ["kal", "कल", "tomorrow"],
      ],
    ],
    [
      "rom-hotel",
      "goa mein beach ke paas hotel dhundo",
      [
        ["goa", "गोवा"],
        ["beach", "बीच"],
        ["hotel", "होटल"],
      ],
    ],
    [
      "rom-call",
      "shaam ko papa ko call karna hai, yaad dila dena",
      [
        ["papa", "पापा", "dad"],
        ["call", "कॉल"],
        ["yaad", "याद"],
        ["shaam", "शाम", "evening"],
      ],
    ],
    [
      "rom-recipe",
      "paneer butter masala ki recipe batao",
      [
        ["paneer", "पनीर"],
        ["butter", "बटर"],
        ["masala", "मसाला"],
        ["recipe", "रेसिपी"],
      ],
    ],
    [
      "rom-rent",
      "landlord ko rent transfer karna hai",
      [
        ["landlord", "लैंडलॉर्ड"],
        ["rent", "रेंट"],
        ["transfer", "ट्रांसफर"],
      ],
    ],
    [
      "rom-delay",
      "meri flight delay to nahi hai, status check karo",
      [
        ["flight", "फ्लाइट"],
        ["delay", "डिले"],
        ["status", "स्टेटस"],
      ],
    ],
    [
      "rom-movie",
      "weekend pe koi comedy movie suggest karo",
      [
        ["weekend", "वीकेंड"],
        ["comedy", "कॉमेडी"],
        ["movie", "मूवी"],
        ["suggest", "सजेस्ट"],
      ],
    ],
    [
      "rom-shift",
      "team meeting ko four pm pe shift kar do",
      [
        ["team", "टीम"],
        ["meeting", "मीटिंग"],
        ["shift", "शिफ्ट"],
        ["four", "4", "फोर"],
      ],
    ],
    [
      "rom-packing",
      "trip ke liye packing list bana do",
      [
        ["trip", "ट्रिप"],
        ["packing", "पैकिंग"],
        ["list", "लिस्ट"],
      ],
    ],
    [
      "rom-coffee",
      "laptop pe coffee gir gayi yaar, ab kya karun",
      [
        ["laptop", "लैपटॉप"],
        ["coffee", "कॉफी"],
        ["gir", "गिर"],
      ],
    ],
    [
      "rom-train",
      "jaipur ki train ka time check karo",
      [
        ["jaipur", "जयपुर"],
        ["train", "ट्रेन"],
        ["time", "टाइम"],
      ],
    ],
    [
      "rom-dentist",
      "dentist ka appointment thursday ko hai na",
      [
        ["dentist", "डेंटिस्ट"],
        ["appointment", "अपॉइंटमेंट"],
        ["thursday", "थर्सडे"],
      ],
    ],
    [
      "rom-slides",
      "presentation ki slides review kar do",
      [
        ["presentation", "प्रेजेंटेशन"],
        ["slides", "स्लाइड्स"],
        ["review", "रिव्यू"],
      ],
    ],
    [
      "rom-grocery",
      "grocery mein doodh aur bread add kar do",
      [
        ["grocery", "ग्रोसरी"],
        ["doodh", "दूध", "milk"],
        ["bread", "ब्रेड"],
      ],
    ],
    [
      "rom-alarm",
      "subah saat baje ka alarm laga do",
      [
        ["subah", "सुबह", "morning"],
        ["saat", "सात", "7", "seven"],
        ["alarm", "अलार्म"],
      ],
    ],
    [
      "rom-parcel",
      "mera parcel kab tak deliver hoga, tracking dekho",
      [
        ["parcel", "पार्सल"],
        ["deliver", "डिलीवर"],
        ["tracking", "ट्रैकिंग"],
      ],
    ],
  ] as const
).map(([id, said, needs]) => ({
  id,
  language: "hinglish" as const,
  said,
  needs: needs.map((forms) => [...forms]),
}));

/**
 * Numbers and days in Hindi, scored on the value each pins: every accepted form names that one
 * value, in digits or in either script, so "तीन हज़ार" for "ढाई हज़ार" is a miss here, which a
 * word-found score counted right (multimodal review, area 7).
 */
const numbers: readonly VoiceClip[] = (
  [
    [
      "num-dhai-hazaar",
      "मुझे ढाई हज़ार रुपए ट्रांसफर करने हैं।",
      [["2500", "2,500", "ढाई हज़ार", "ढाई हजार", "dhai hazaar"]],
    ],
    [
      "num-saade-chaar",
      "साढ़े चार बजे मीटिंग है।",
      [["4:30", "4.30", "साढ़े चार", "साढे चार", "saade chaar"]],
    ],
    [
      "num-parso",
      "परसों शाम को मूवी चलते हैं।",
      [
        ["परसों", "parso", "parson"],
        ["शाम", "shaam", "evening"],
      ],
    ],
    [
      "num-sava-paanch-sau",
      "सवा पांच सौ का बिल आया है।",
      [["525", "सवा पांच सौ", "सवा पाँच सौ", "sava paanch sau"]],
    ],
    [
      "num-pandrah",
      "पंद्रह तारीख को किराया देना है।",
      [["15", "पंद्रह", "pandrah", "fifteen"]],
    ],
    [
      "num-do-lakh",
      "दो लाख का लोन चाहिए।",
      [
        [
          "2,00,000",
          "200000",
          "200,000",
          "2 लाख",
          "दो लाख",
          "do lakh",
          "2 lakh",
        ],
      ],
    ],
    [
      "num-paune-teen",
      "पौने तीन बजे निकलना है।",
      [["2:45", "2.45", "पौने तीन", "paune teen"]],
    ],
    [
      "num-somvaar",
      "अगले सोमवार को डॉक्टर के पास जाना है।",
      [["सोमवार", "somvaar", "somvar", "monday"]],
    ],
    [
      "num-chhabbis",
      "छब्बीस जनवरी को छुट्टी है।",
      [
        ["26", "छब्बीस", "chhabbis"],
        ["जनवरी", "january"],
      ],
    ],
    [
      "num-saade-teen-hazaar",
      "साढ़े तीन हज़ार का गिफ्ट लेना है।",
      [["3500", "3,500", "साढ़े तीन हज़ार", "साढ़े तीन हजार", "साढे तीन हजार"]],
    ],
    [
      "num-aath-baje",
      "कल सुबह आठ बजे अलार्म लगा दो।",
      [
        ["8", "आठ", "aath", "eight"],
        ["सुबह", "subah", "morning"],
      ],
    ],
    [
      "num-baarah-sau",
      "बारह सौ रुपए उसको वापस करने हैं।",
      [["1200", "1,200", "बारह सौ", "barah sau", "baarah sau"]],
    ],
    [
      "num-teesre-hafte",
      "महीने के तीसरे हफ्ते में ट्रिप प्लान करो।",
      [["तीसरे", "teesre", "third", "3rd"]],
    ],
    [
      "num-dedh-ghanta",
      "डेढ़ घंटे बाद याद दिलाना।",
      [["डेढ़", "डेढ", "dedh", "1.5", "1:30", "one and a half"]],
    ],
    [
      "num-nau-baje",
      "रात नौ बजे खाना ऑर्डर करना है।",
      [["9", "नौ", "nau", "nine"]],
    ],
    [
      "num-pachaas-hazaar",
      "पचास हज़ार की ईएमआई कब कटेगी?",
      [["50000", "50,000", "पचास हज़ार", "पचास हजार", "pachaas hazaar"]],
    ],
    [
      "num-shukravaar",
      "शुक्रवार तक रिपोर्ट भेजनी है।",
      [["शुक्रवार", "shukravar", "shukravaar", "friday"]],
    ],
    ["num-das-minute", "दस मिनट में कॉल करो।", [["10", "दस", "das", "ten"]]],
    [
      "num-sattar",
      "सत्तर रुपए का रिचार्ज कर दो।",
      [["70", "सत्तर", "sattar", "seventy"]],
    ],
    [
      "num-paanch-tarikh",
      "अगले महीने की पांच तारीख को मीटिंग रखो।",
      [
        ["5", "पांच", "पाँच", "paanch", "five"],
        ["महीने", "mahine", "month"],
      ],
    ],
  ] as const
).map(([id, said, needs]) => ({
  id,
  language: "hi" as const,
  said,
  needs: needs.map((forms) => [...forms]),
}));

export type MeasureClass = "hinglish" | "romanised" | "numbers";

/** Every clip this measurement hears, with its class and the takes it is heard in. */
export const measureClips: readonly {
  readonly clip: VoiceClip;
  readonly kind: MeasureClass;
  readonly takes: readonly ("noisy" | "hard")[];
}[] = [
  ...[
    ...clips.filter(({ language }) => language === "hinglish"),
    ...moreHinglish,
  ].map((clip) => ({
    clip,
    kind: "hinglish" as const,
    takes: ["noisy", "hard"] as const,
  })),
  ...romanised.map((clip) => ({
    clip,
    kind: "romanised" as const,
    takes: ["noisy"] as const,
  })),
  ...numbers.map((clip) => ({
    clip,
    kind: "numbers" as const,
    takes: ["noisy"] as const,
  })),
];

/** The clips `make-clips.sh` reads aloud, by the voice it reads them in. */
export const newClips = { hinglish: moreHinglish, romanised, numbers };

/**
 * The fixed context prompt the prompt arm sends: what kind of note this is, and the money and day
 * words of the market in both scripts. Fixed text from here, never a person's words.
 */
export const contextPrompt =
  "A voice note to a personal assistant, in Hindi, English or both, about money, days and plans. Words it may use: हज़ार, लाख, रुपए, साढ़े, ढाई, पौने, सवा, परसों, कल, सुबह, शाम, बजे, तारीख, hazaar, lakh, rupaye, saade, dhai, paune, sava, parso, kal, subah, shaam, baje, tareekh.";

/**
 * One transcription, as the measurement writes it and the score reads it back: numbers and the
 * transcript of a made-up clip, never a person's words.
 */
export const heardSchema = z.object({
  id: z.string(),
  kind: z.enum(["hinglish", "romanised", "numbers"]),
  take: z.enum(["noisy", "hard"]),
  arm: z.enum(["no_hint", "hint", "hint_prompt"]),
  text: z.string(),
  recall: z.number(),
  // What the transcriber's own reply says about how sure it was. Numbers only.
  meanLogprob: z.number().optional(),
  lowShare: z.number().optional(),
  wordsPerSecond: z.number().optional(),
  trailOff: z.boolean(),
  // The language it heard is none of the hints (or, unhinted, neither Hindi nor English).
  droppedLanguage: z.boolean(),
});
export type Heard = Readonly<z.infer<typeof heardSchema>>;

/** The mean of some numbers, 0 for none. */
function meanOf(values: readonly number[]) {
  return (
    values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
  );
}

/** The distinct words of a transcript, in any script. */
function wordsOf(text: string) {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function sigmoid(value: number) {
  return 1 / (1 + Math.exp(-value));
}

// The statistics --------------------------------------------------------------------------

/**
 * The mean paired difference and its 95% interval, by a seeded bootstrap of the pairs (10,000
 * draws), so a gain is decided only when its interval leaves 0 out.
 */
export function pairedDifference(differences: readonly number[], seed = 11) {
  const n = differences.length;
  let state = seed;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const draws = Array.from({ length: 10_000 }, () =>
    meanOf(
      Array.from(
        { length: n },
        () => differences[Math.floor(random() * n)] ?? 0
      )
    )
  ).toSorted((left, right) => left - right);
  return {
    n,
    mean: meanOf(differences),
    low: draws[249] ?? 0,
    high: draws[9749] ?? 0,
  };
}

/**
 * Today's rule, from `soundsUnsure`'s own thresholds on the same numbers: a trail of dots, a mean
 * token log-probability under -0.1, more than a tenth of tokens under even odds, or under a word a
 * second (its 3-second floor on the pace aside, which the rows do not keep).
 */
function asksToday(row: Heard) {
  return (
    row.trailOff ||
    (row.meanLogprob !== undefined && row.meanLogprob < -0.1) ||
    (row.lowShare !== undefined && row.lowShare > 0.1) ||
    (row.wordsPerSecond !== undefined && row.wordsPerSecond < 1)
  );
}

/** A transcript that missed more than a quarter of what someone needed is a bad one. */
const badBelow = 0.75;

const featureNames = [
  "meanLogprob",
  "lowShare",
  "slowness",
  "trailOff",
  "droppedLanguage",
  "disagreement",
] as const;

/** The features the rule reads, for one transcript and its other take, each a plain number. */
function featuresOf(heard: Heard, other: Heard | undefined) {
  return [
    -(heard.meanLogprob ?? 0),
    heard.lowShare ?? 0,
    heard.wordsPerSecond === undefined
      ? 0
      : Math.max(0, 1.5 - heard.wordsPerSecond),
    heard.trailOff ? 1 : 0,
    heard.droppedLanguage ? 1 : 0,
    other === undefined ? 0 : 1 - textOverlap(heard.text, other.text),
  ];
}

/** How alike two transcripts are: the share of words they have in common. */
export function textOverlap(left: string, right: string) {
  const a = wordsOf(left);
  const b = wordsOf(right);
  const union = new Set([...a, ...b]);
  if (union.size === 0) return 1;
  return [...a].filter((word) => b.has(word)).length / union.size;
}

/** A logistic rule fitted by plain gradient descent with a little ridge, on standardised features. */
export function fitLogistic(
  rows: readonly (readonly number[])[],
  labels: readonly boolean[]
) {
  const width = rows[0]?.length ?? 0;
  const means = Array.from(
    { length: width },
    (_, at) =>
      rows.reduce((sum, row) => sum + (row[at] ?? 0), 0) /
      Math.max(1, rows.length)
  );
  const spreads = Array.from({ length: width }, (_, at) => {
    const variance =
      rows.reduce(
        (sum, row) => sum + ((row[at] ?? 0) - (means[at] ?? 0)) ** 2,
        0
      ) / Math.max(1, rows.length);
    return Math.sqrt(variance) || 1;
  });
  const scale = (row: readonly number[]) =>
    row.map((value, at) => (value - (means[at] ?? 0)) / (spreads[at] ?? 1));
  const weights = Array.from({ length: width }, () => 0);
  let bias = 0;
  for (let step = 0; step < 4000; step += 1) {
    const gradient = Array.from({ length: width }, () => 0);
    let biasGradient = 0;
    rows.forEach((row, index) => {
      const scaled = scale(row);
      const predicted = sigmoid(
        bias +
          scaled.reduce((sum, value, at) => sum + value * (weights[at] ?? 0), 0)
      );
      const error = predicted - (labels[index] ? 1 : 0);
      biasGradient += error;
      scaled.forEach((value, at) => {
        gradient[at] = (gradient[at] ?? 0) + error * value;
      });
    });
    const n = Math.max(1, rows.length);
    bias -= (0.1 * biasGradient) / n;
    weights.forEach((weight, at) => {
      weights[at] = weight - 0.1 * ((gradient[at] ?? 0) / n + 0.01 * weight);
    });
  }
  return {
    names: featureNames,
    weights,
    bias,
    chanceBad: (row: readonly number[]) =>
      sigmoid(
        bias +
          scale(row).reduce(
            (sum, value, at) => sum + value * (weights[at] ?? 0),
            0
          )
      ),
  };
}

// Scoring a measurement, offline ------------------------------------------------------------

/** The same clip and take heard in another arm. */
function twin(rows: readonly Heard[], row: Heard, arm: Heard["arm"]) {
  return rows.find(
    (other) =>
      other.id === row.id && other.take === row.take && other.arm === arm
  );
}

/** Half the clips, by a stable hash of the id: where the rule is fitted. */
function fittingHalf(id: string) {
  let hash = 0;
  for (const char of id)
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003;
  return hash % 2 === 0;
}

/** K, what a wrong action costs counted in questions: ask at 1/(1 + K). */
const questionsPerWrongAction = 10;

export function scoreMeasure(rows: readonly Heard[]) {
  const byClass = (kind: MeasureClass, arm: Heard["arm"], take?: string) =>
    rows.filter(
      (row) =>
        row.kind === kind &&
        row.arm === arm &&
        (take === undefined || row.take === take)
    );
  const hintEffect = (kind: MeasureClass, take?: string) => {
    const hinted = byClass(kind, "hint", take);
    const differences = hinted.flatMap((row) => {
      const unhinted = twin(rows, row, "no_hint");
      return unhinted === undefined ? [] : [row.recall - unhinted.recall];
    });
    return pairedDifference(differences);
  };
  const promptEffect = (() => {
    const prompted = rows.filter((row) => row.arm === "hint_prompt");
    return pairedDifference(
      prompted.flatMap((row) => {
        const hinted = twin(rows, row, "hint");
        return hinted === undefined ? [] : [row.recall - hinted.recall];
      })
    );
  })();
  // The unsure rule: fitted on half the clips, judged on the rest, at the bar K sets.
  const heardOnce = rows.filter((row) => row.arm !== "hint_prompt");
  const otherOf = (row: Heard) =>
    twin(rows, row, row.arm === "hint" ? "no_hint" : "hint");
  const fit = heardOnce.filter((row) => fittingHalf(row.id));
  const held = heardOnce.filter((row) => !fittingHalf(row.id));
  const rule = fitLogistic(
    fit.map((row) => featuresOf(row, otherOf(row))),
    fit.map((row) => row.recall < badBelow)
  );
  const chance = (row: Heard) => rule.chanceBad(featuresOf(row, otherOf(row)));
  /** The rule at one bar on the held-out half: bad ones caught, good ones asked about. */
  const judged = (asksAt: (row: Heard) => boolean) => {
    const bad = held.filter((row) => row.recall < badBelow);
    const good = held.filter((row) => row.recall >= badBelow);
    const caught = bad.filter(asksAt).length;
    const falseAlarms = good.filter(asksAt).length;
    const recall = exactInterval(caught, bad.length);
    const alarms = exactInterval(falseAlarms, good.length);
    return {
      bad: bad.length,
      caught,
      recall,
      falseAlarms,
      of: good.length,
      falseAlarmRate: alarms,
      passes: recall.low >= 0.7 && alarms.high <= 0.05,
    };
  };
  // The bar K sets (asking costs less than a wrong action by K), and the bar that keeps false
  // alarms at 5% or under on the fitting half, each judged on the half it never saw.
  const bar = 1 / (1 + questionsPerWrongAction);
  const fitGood = fit.filter((row) => row.recall >= badBelow);
  const fittedBar =
    Array.from({ length: 99 }, (_, at) => (at + 1) / 100).find(
      (candidate) =>
        fitGood.filter((row) => chance(row) >= candidate).length <=
        0.05 * fitGood.length
    ) ?? 1;

  return {
    transcriptions: rows.length,
    recallByClass: Object.fromEntries(
      (["hinglish", "romanised", "numbers"] as const).map((kind) => [
        kind,
        {
          noHint: meanOf(byClass(kind, "no_hint").map((row) => row.recall)),
          hint: meanOf(byClass(kind, "hint").map((row) => row.recall)),
          clips: new Set(byClass(kind, "hint").map(({ id }) => id)).size,
        },
      ])
    ),
    hintEffect: {
      hinglishNoisy: hintEffect("hinglish", "noisy"),
      hinglishHard: hintEffect("hinglish", "hard"),
      romanised: hintEffect("romanised"),
      numbers: hintEffect("numbers"),
    },
    hintDecided: (["hinglish", "romanised", "numbers"] as const).map((kind) => {
      const effect = hintEffect(kind);
      return { kind, decided: effect.low > 0 || effect.high < 0 };
    }),
    promptEffect,
    unsureRule: {
      fittedOn: fit.length,
      heldOut: held.length,
      weights: Object.fromEntries(
        rule.names.map((name, at) => [name, rule.weights[at] ?? 0])
      ),
      atTheCostBar: { bar, ...judged((row) => chance(row) >= bar) },
      atTheFittedBar: {
        bar: fittedBar,
        ...judged((row) => chance(row) >= fittedBar),
      },
      today: judged(asksToday),
    },
  };
}
