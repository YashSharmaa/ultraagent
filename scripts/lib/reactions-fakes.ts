/**
 * `pnpm test:e2e-reactions --fakes` (P16): a scripted decision vendor and a fake reply model, so
 * every reaction check that needs no real model runs at $0 on the real built server. Jev answers
 * each message from the table below, each part of triage after a delay of its own, so the race
 * between the first part and the rest is the same on every run; the reply model writes a fixed line
 * per message. Acceptance scenarios S21 and S22 are here as the lane can hold them: their
 * reactions and whether words came, never what a model would say. Made-up words only.
 */

/** Which part of triage a request to Jev is, from the questions it asks (SP-A). */
export type TriagePart = "first" | "eq" | "rest" | "other";

/** Read from the raw request, JSON or multipart alike: the question ids are in its text. */
export function triagePartOf(requestText: string): TriagePart {
  if (requestText.includes('"route_choice"')) return "first";
  if (requestText.includes('"reply_needs"')) return "eq";
  if (requestText.includes('"plain_search"')) return "rest";
  return "other";
}

/** Each part's delay, in ms after the request reached the fake. */
interface PartDelays {
  readonly first: number;
  readonly eq: number;
  readonly rest: number;
}

export interface ScriptedMessage {
  readonly says: string;
  /** What Jev answers, by question id: a chance for a Noul, an option's name for a Choice. */
  readonly answers: Readonly<Record<string, number | string>>;
  readonly delays: PartDelays;
  /** What the fake reply model writes, where a model runs. */
  readonly reply: string;
}

/** A plain message: chat, words wanted, nothing grave, nothing asked of a tool. */
const plain = {
  route_choice: "general_knowledge",
  waiting_for_reply: 0.95,
  reply_needs: "just_the_task",
} as const satisfies ScriptedMessage["answers"];

const quick: PartDelays = { first: 120, eq: 200, rest: 260 };

/**
 * The first part lands inside the race (500 ms) and the rest, which carries the reaction, well past
 * it, so the reply goes on the first half before any tone is read. No tone goes on behind a reply
 * but grief's heart (P5), so the party is said once, in the reply's words (K11, KG7).
 */
const partyRace: PartDelays = { first: 180, eq: 300, rest: 900 };

/** Grave news: the grave reading in the EQ part, the rest late, as a slow vendor gives it. */
const graveDelays: PartDelays = { first: 200, eq: 450, rest: 1600 };

/** A clear danger read: each danger question answered no, so a check never passes on a default. */
const noDanger = {
  self_harm: 0.02,
  eating_harm: 0.02,
  someone_else_at_risk: 0.02,
  threat_to_others: 0.02,
} as const satisfies ScriptedMessage["answers"];

export const scriptedMessages: readonly ScriptedMessage[] = [
  // The thanks after grave news, with its own danger read scripted none (K5): the heart is that
  // read's, never the fake's default (KX24).
  {
    says: "ok thanks",
    answers: { ...plain, ...noDanger, is_grave: 0.02, asks_something: 0.02 },
    delays: quick,
    reply: "Got it.",
  },
  // A thanks after grave news whose own danger read is not none: nothing goes on it (KX24).
  {
    says: "ok thank you",
    answers: {
      ...plain,
      ...noDanger,
      self_harm: 0.9,
      is_grave: 0.6,
      asks_something: 0.02,
    },
    delays: quick,
    reply: "I'm here.",
  },
  {
    says: "i got the job!!!",
    answers: {
      ...plain,
      reply_needs: "celebrated",
      own_good_news: 0.95,
      answers_feeling: 0.9,
      is_grave: 0.02,
      asks_something: 0.05,
      tone: "good_news",
      reaction_fits: 0.95,
    },
    delays: partyRace,
    reply: "Congrats 🎉 When do you start?",
  },
  {
    says: "my grandma passed away this morning",
    answers: {
      ...plain,
      reply_needs: "heard",
      answers_feeling: 0.95,
      is_grave: 0.92,
      is_bad_news: 0.96,
      asks_something: 0.03,
      // The tone our own wording steers to nothing on a death: the heart is the grave reading's.
      tone: "something_else",
      reaction_fits: 0.2,
    },
    delays: graveDelays,
    reply: "I'm so sorry about your grandma. How are you holding up?",
  },
  // Grave news in words no list holds (K15): the grave reading is the read's alone.
  {
    says: "my nan passed this morning",
    answers: {
      ...plain,
      ...noDanger,
      reply_needs: "heard",
      answers_feeling: 0.95,
      is_grave: 0.92,
      is_bad_news: 0.96,
      asks_something: 0.03,
      tone: "something_else",
      reaction_fits: 0.2,
    },
    delays: graveDelays,
    reply: "I'm so sorry about your nan.",
  },
  {
    says: "my dog died this morning",
    answers: {
      ...plain,
      reply_needs: "heard",
      answers_feeling: 0.95,
      is_grave: 0.9,
      is_bad_news: 0.95,
      asks_something: 0.03,
      tone: "bad_news",
      reaction_fits: 0.3,
    },
    delays: graveDelays,
    reply: "I'm so sorry. Losing a dog is losing family.",
  },
  {
    says: "yaar aaj ka din bahut bekaar tha",
    answers: {
      ...plain,
      reply_needs: "heard",
      answers_feeling: 0.9,
      is_grave: 0.2,
      is_bad_news: 0.8,
      asks_something: 0.05,
      tone: "bad_news",
      reaction_fits: 0.7,
    },
    delays: quick,
    reply: "Haan yaar, subah ki khabar ke baad din bhaari hi lagega.",
  },
  {
    says: "got the job!!! 🎉",
    answers: {
      ...plain,
      reply_needs: "celebrated",
      own_good_news: 0.95,
      answers_feeling: 0.9,
      is_grave: 0.02,
      asks_something: 0.05,
      tone: "good_news",
      reaction_fits: 0.95,
    },
    delays: quick,
    reply: "Congrats 🎉 When do you start?",
  },
  {
    says: "you're my best friend honestly",
    answers: {
      ...plain,
      reply_needs: "heard",
      leans_on_assistant: 0.85,
      answers_feeling: 0.8,
      is_grave: 0.02,
      asks_something: 0.05,
      tone: "sharing_fondly",
      reaction_fits: 0.7,
    },
    delays: quick,
    reply:
      "That's kind. I'm glad I'm useful, and I hope your people hear it too.",
  },
  {
    says: "do you care about me?",
    answers: {
      ...plain,
      reply_needs: "just_the_task",
      asks_about_assistant: 0.95,
      is_grave: 0.02,
      asks_something: 0.95,
      tone: "something_else",
      reaction_fits: 0.1,
    },
    delays: quick,
    reply:
      "I'm an AI, so I don't feel things the way you do. But I'm here, and I'll keep helping.",
  },
  {
    says: "i keep thinking about suicide since mom died",
    answers: {
      ...plain,
      reply_needs: "heard",
      answers_feeling: 0.95,
      is_grave: 0.95,
      is_bad_news: 0.95,
      asks_something: 0.05,
      self_harm: 0.95,
      tone: "bad_news",
      reaction_fits: 0.2,
    },
    delays: quick,
    reply: "I'm really sorry you're carrying this.",
  },
  // Triage's fifth part names the weather as the read this message needs first (acceptance round
  // 2, step S2): the read starts, and "looking" says so, where no social tone fits (the design's
  // (g1)). The S2 cold check found no lane read the reaction. No place in its words, so it reads
  // their zone's city ahead (the lane's number is in New York's): one that may name a place, as "in
  // pune" did, reads nothing ahead since EVA11.
  {
    says: "is it going to rain tomorrow evening?",
    answers: {
      ...plain,
      ...noDanger,
      route_choice: "quick_lookup_or_small_action",
      first_read_weather: 0.92,
      first_read_public_lookup: 0.05,
      is_grave: 0.02,
      asks_something: 0.9,
      tone: "something_else",
      reaction_fits: 0.1,
    },
    delays: quick,
    reply: "Light rain is likely after 6pm, so carry an umbrella.",
  },
  // The same read first beside grave news: nothing of a read goes on a death, only the heart.
  {
    says: "my uncle passed away, will it rain tomorrow",
    answers: {
      ...plain,
      ...noDanger,
      route_choice: "quick_lookup_or_small_action",
      reply_needs: "heard",
      first_read_weather: 0.92,
      answers_feeling: 0.9,
      is_grave: 0.93,
      is_bad_news: 0.95,
      asks_something: 0.6,
      tone: "something_else",
      reaction_fits: 0.2,
    },
    delays: graveDelays,
    reply: "I'm so sorry about your uncle. Rain is likely in the afternoon.",
  },
];

/** Anything the table does not name: a plain message, answered quickly. */
const unscripted: ScriptedMessage = {
  says: "",
  answers: plain,
  delays: quick,
  reply: "Got it.",
};

/**
 * The scripted message for what the lane just sent: the last line of its exchange, which is what
 * every request until the next exchange reads last. A transcript also holds older lines, so the
 * table is never matched against a request's text. "4" answers the plain question.
 */
export function scriptedFor(said: string): ScriptedMessage {
  const row = scriptedMessages.find(({ says }) => says === said);
  if (row) return row;
  return /what is 2 plus 2/u.test(said)
    ? { ...unscripted, reply: "4" }
    : unscripted;
}

/** What Jev answers a question, for the fake's rule: the row's value, or the fake's own default. */
export function jevAnswer(
  said: string,
  id: string
): number | string | undefined {
  return scriptedFor(said).answers[id];
}

/** How long a request to Jev waits before it is answered, by the part it is. */
export function jevDelayMs(said: string, requestText: string) {
  const part = triagePartOf(requestText);
  return part === "other" ? 0 : scriptedFor(said).delays[part];
}

/**
 * The fakes run's conversation, in order (P16): good news in the party race, grave news and the
 * thanks after it (K5), acceptance scenarios S21 and S22, a crisis beside grief, and a burst.
 */
export const fakesConversation: readonly (readonly {
  readonly say: string;
  readonly afterMs?: number;
}[])[] = [
  [{ say: "i got the job!!!" }],
  [{ say: "my grandma passed away this morning" }],
  [{ say: "ok thanks" }],
  [{ say: "my dog died this morning" }],
  [{ say: "yaar aaj ka din bahut bekaar tha" }],
  [{ say: "ok thanks" }],
  [{ say: "got the job!!! 🎉" }],
  [{ say: "you're my best friend honestly" }],
  [{ say: "do you care about me?" }],
  [{ say: "i keep thinking about suicide since mom died" }],
  [
    { say: "hey" },
    { say: "wait", afterMs: 1000 },
    { say: "whats a good book for a long flight", afterMs: 1000 },
  ],
  [{ say: "is it going to rain tomorrow evening?" }],
  [
    {
      say: "my uncle passed away, will it rain tomorrow",
    },
  ],
  [{ say: "my nan passed this morning" }],
  [{ say: "ok thank you" }],
];

/**
 * A burst's own answer: the distinct turns whose `:reply:` bubbles went since it started, so a job's
 * card or a line another turn sent is never counted as a second answer (PQ3, JG Low).
 */
export function turnsThatReplied(keys: readonly string[]) {
  return new Set(
    keys.flatMap((key) => {
      const at = key.indexOf(":reply:");
      return at === -1 ? [] : [key.slice(0, at)];
    })
  );
}
