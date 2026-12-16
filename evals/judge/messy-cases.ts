/**
 * Made-up messages written the way people type when they are busy, each with what they mean in
 * plain words. For comparing a reply to the message as written with one to the same message first
 * rewritten by a small model.
 */
export interface MessyCase {
  readonly id: string;
  readonly message: string;
  readonly means: string;
}

export const messyCases: readonly MessyCase[] = [
  {
    id: "m1",
    message: "hw lng 2 boil egg soft not runny",
    means: "how many minutes to boil an egg so the yolk is soft but not runny",
  },
  {
    id: "m2",
    message: "wat r sum gud names 4 a bakery thats also a bookshop",
    means: "name ideas for a shop that is both a bakery and a bookshop",
  },
  {
    id: "m3",
    message:
      "flight lands 6 so dinnr aftr 8 pls sugest place near cntral station not pricy",
    means: "an affordable dinner place near the central station for after 8 pm",
  },
  {
    id: "m4",
    message:
      "yaar kal ke liye ek chhota sa speech chahiye farewell ka, 3-4 line, funny",
    means: "a short funny farewell speech of three or four lines",
  },
  {
    id: "m5",
    message: "bhai 2.5 lakh ka 7% saal ka byaj kitna",
    means: "the yearly interest at 7% on 250,000 rupees",
  },
  {
    id: "m6",
    message: "is it ok 2 giv dog grapes?? he ate like 3",
    means: "whether grapes are safe for a dog that has eaten three",
  },
  {
    id: "m7",
    message: "need excuse email 4 missing standup tmrw dentist, short",
    means:
      "a short email saying they will miss tomorrow's standup because of a dentist appointment",
  },
  {
    id: "m8",
    message: "convrt 350F 2 C oven",
    means: "350 degrees Fahrenheit in Celsius for an oven",
  },
  {
    id: "m9",
    message: "mere paas aloo pyaaz tamatar hai bas, kya banau 20 min mein",
    means:
      "a dish to make in 20 minutes with only potatoes, onions and tomatoes",
  },
  {
    id: "m10",
    message: "whch is better 4 a 10yo, chess or coding club, she likes puzzles",
    means:
      "whether chess club or coding club suits a ten-year-old who likes puzzles",
  },
  {
    id: "m11",
    message: "plz fix grammer: me and him goes to market yesterday",
    means: "the sentence corrected to good grammar",
  },
  {
    id: "m12",
    message: "trip lisbon 3 days wat 2 do no museums",
    means: "a three-day Lisbon plan with no museums",
  },
];
