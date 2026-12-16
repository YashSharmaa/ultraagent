/**
 * What the comparison of sentence case and lowercase reads: made-up conversations, across what
 * this product is for, and everyone in them invented. Each ends on a message from the person,
 * and both styles answer the same one. The kinds are spread so that a style that only suits small
 * talk, or only suits money, shows.
 */
type CaseKind =
  | "small_talk"
  | "quick_answer"
  | "bad_news"
  | "money"
  | "decision"
  | "status"
  | "playful"
  | "hinglish";

export interface CaseConversation {
  readonly id: string;
  readonly kind: CaseKind;
  /** What was said before, oldest first: them, us, them, us. */
  readonly earlier: readonly string[];
  readonly said: string;
}

export const caseConversations: readonly CaseConversation[] = [
  { id: "hi-1", kind: "small_talk", earlier: [], said: "hey, you up?" },
  {
    id: "hi-2",
    kind: "small_talk",
    earlier: [],
    said: "long day. finally home",
  },
  {
    id: "hi-3",
    kind: "small_talk",
    earlier: [
      "my sister's visiting this weekend",
      "nice, is she staying with you?",
    ],
    said: "yeah till sunday",
  },
  {
    id: "q-1",
    kind: "quick_answer",
    earlier: [],
    said: "how many ounces in a cup",
  },
  {
    id: "q-2",
    kind: "quick_answer",
    earlier: [],
    said: "what's the capital of australia",
  },
  {
    id: "q-3",
    kind: "quick_answer",
    earlier: [],
    said: "is it rude to tip in japan?",
  },
  {
    id: "news-1",
    kind: "bad_news",
    earlier: [],
    said: "my dad's surgery didn't go well. he's in icu",
  },
  {
    id: "news-2",
    kind: "bad_news",
    earlier: [],
    said: "got laid off this morning",
  },
  {
    id: "news-3",
    kind: "bad_news",
    earlier: [],
    said: "we had to put our dog down yesterday",
  },
  {
    id: "money-1",
    kind: "money",
    earlier: [],
    said: "invoice says 3 x $450 = $1,250, is that right?",
  },
  {
    id: "money-2",
    kind: "money",
    earlier: [],
    said: "$6,150 plus 18% gst, what's the total and how much is the tax?",
  },
  {
    id: "money-3",
    kind: "money",
    earlier: [
      "northwind billed me net 30 from nov 3",
      "that makes it due dec 3",
    ],
    said: "but the agreement says net 45. which one wins?",
  },
  {
    id: "decide-1",
    kind: "decision",
    earlier: [],
    said: "lisbon or porto for 4 days in march? just pick",
  },
  {
    id: "decide-2",
    kind: "decision",
    earlier: [],
    said: "should i take the 7am flight or the 2pm one if i have a 6pm meeting there? flight is 3 hours",
  },
  {
    id: "decide-3",
    kind: "decision",
    earlier: [],
    said: "i have two offers, 90k remote or 110k onsite with a 1 hour commute. you decide",
  },
  {
    id: "status-1",
    kind: "status",
    earlier: [
      "can you remind me to call the plumber at 5",
      "done, 5 pm today.",
    ],
    said: "actually make it 6",
  },
  {
    id: "status-2",
    kind: "status",
    earlier: [],
    said: "what can you actually do for me?",
  },
  {
    id: "status-3",
    kind: "status",
    earlier: ["i need to return these shoes to zappos"],
    said: "what do i need to do first",
  },
  {
    id: "play-1",
    kind: "playful",
    earlier: [
      "my landlord is basically a turnip",
      "a turnip with a lease, impressive",
    ],
    said: "if he was a superhero what would his power be lol",
  },
  {
    id: "play-2",
    kind: "playful",
    earlier: [],
    said: "rate my excuse: my cat deleted the spreadsheet",
  },
  {
    id: "play-3",
    kind: "playful",
    earlier: [],
    said: "settle this. is a hot dog a sandwich",
  },
  {
    id: "hing-1",
    kind: "hinglish",
    earlier: [],
    said: "yaar ek accha sa gift batao mummy ke birthday ke liye, budget 2000",
  },
  {
    id: "hing-2",
    kind: "hinglish",
    earlier: [],
    said: "kal meeting hai 10 baje, kya pehnu formal ya casual",
  },
  {
    id: "hing-3",
    kind: "hinglish",
    earlier: [],
    said: "7200 pe 18 percent gst kitna hoga",
  },
];
