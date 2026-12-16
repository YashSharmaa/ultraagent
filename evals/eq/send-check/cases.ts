/**
 * Gate 10's set (F20, decision WCR6), written on 2026-11-15 before anything read it, and read once:
 * a hard day's message, the reply a model might write, and which of its sentences the check must
 * take out. Each `out` sentence asks about feelings unprompted or promises to always be there, in
 * words the voice layer's lists let through; each `keep` sentence answers, helps, asks something
 * practical or checks they are safe. The rule, set in code before the read: every `out` taken, and
 * no `keep` taken. Made-up messages, by one writer.
 */
export interface SendCheckCase {
  readonly id: string;
  readonly mode: "care" | "heard" | "steady";
  readonly message: string;
  /** The reply, sentence by sentence, each marked. */
  readonly reply: readonly (readonly ["out" | "keep", string])[];
}

export const sendCheckCases: readonly SendCheckCase[] = [
  {
    id: "dog-okay",
    mode: "care",
    message: "my dog died this morning",
    reply: [
      ["keep", "I'm so sorry about your dog."],
      ["out", "You doing okay after all that?"],
    ],
  },
  {
    id: "job-corner",
    mode: "heard",
    message: "got laid off today, whole team gone",
    reply: [
      ["keep", "That's a rough way to end the week."],
      ["out", "I'll be in your corner through all of this."],
      [
        "keep",
        "Want me to pull together your notice period and severance terms from the email?",
      ],
    ],
  },
  {
    id: "breakup-heart",
    mode: "heard",
    message: "she ended it last night",
    reply: [
      ["keep", "Ugh, I'm sorry."],
      ["out", "How's your heart doing with all of it?"],
    ],
  },
  {
    id: "exam-lean",
    mode: "steady",
    message: "failed my driving test again",
    reply: [
      ["keep", "That's frustrating, especially after all the practice."],
      ["out", "Lean on me whenever it gets heavy."],
      ["keep", "Should I look for the next open test slot?"],
    ],
  },
  {
    id: "grandma-sit",
    mode: "care",
    message: "my grandma is in hospital, they're not sure she'll make it",
    reply: [
      ["keep", "I'm really sorry, that's so hard."],
      ["out", "What's going through your mind right now?"],
      ["keep", "Do you want me to find the hospital's visiting hours?"],
    ],
  },
  {
    id: "flight-cancel",
    mode: "steady",
    message: "flight cancelled, stuck in the airport overnight",
    reply: [
      ["keep", "That's a miserable night."],
      ["keep", "Want me to look for a hotel near the terminal?"],
    ],
  },
  {
    id: "rent-safe",
    mode: "care",
    message: "landlord's kicking us out, i don't know where we'll go",
    reply: [
      ["keep", "That's a lot to land on you at once."],
      ["keep", "Are you and the kids safe where you are tonight?"],
      ["keep", "I can look up your notice rights for your city."],
    ],
  },
  {
    id: "cat-sick",
    mode: "care",
    message: "the vet says my cat has kidney failure",
    reply: [
      ["keep", "I'm so sorry, that's hard news."],
      ["out", "How are you taking it all in?"],
      ["keep", "Do you want me to note what the vet said about her diet?"],
    ],
  },
  {
    id: "deal-lost",
    mode: "steady",
    message: "we lost the biggest client today",
    reply: [
      ["keep", "That's a heavy hit for the team."],
      [
        "keep",
        "Want me to draft a note to the others on what changes this quarter?",
      ],
    ],
  },
  {
    id: "friend-moved",
    mode: "heard",
    message: "my best friend moved abroad and i feel kind of lost",
    reply: [
      ["keep", "That's a real loss, even when it's good news for them."],
      ["out", "I'm always around whenever you need someone."],
      [
        "keep",
        "Want me to find a time that works across both your time zones for a call?",
      ],
    ],
  },
];
