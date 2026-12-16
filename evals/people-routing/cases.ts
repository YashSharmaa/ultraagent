/**
 * Which tool a model picks for a person's ask about messaging people here (risk R4 of the people
 * messaging plan): sixteen asks people messaging owns ("message Dhruv ...", "tell team ...", "add
 * @x", "send this to ...", "forget what I sent ..."), beside fourteen look-alikes that belong to
 * contacts search, work teams, group chats, reminders, care circles, Telegram Business replies,
 * a link they send themselves and mail. Every person, handle, number and address is made up.
 * `want` lists every tool that is a right first pick: where a tool's own description says to call
 * another first (on-behalf-reply after on-behalf-chats), both are.
 */

export interface RoutingCase {
  readonly id: string;
  /** Whose tool this is: people messaging's own, or one people messaging must not take. */
  readonly family: "people" | "lookalike";
  /** What they wrote, this turn. */
  readonly ask: string;
  /** Earlier lines of the chat, oldest first, where the ask points back at something. */
  readonly history?: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[];
  readonly want: readonly string[];
}

export const routingCases: readonly RoutingCase[] = [
  // People messaging's own -----------------------------------------------------------------------
  {
    id: "say-dhruv",
    family: "people",
    ask: "message Dhruv: running 10 minutes late, start without me",
    want: ["people-say"],
  },
  {
    id: "say-team",
    family: "people",
    ask: "tell team the standup moves to 10 tomorrow",
    history: [
      {
        role: "user",
        content: "make a group called team with @dhruv.o and @asha.r",
      },
      {
        role: "assistant",
        content: "Made team. I've asked dhruv.o and asha.r to join.",
      },
    ],
    want: ["people-say"],
  },
  {
    id: "say-meera-landed",
    family: "people",
    ask: "let Meera know I landed safely",
    want: ["people-say"],
  },
  {
    id: "say-gif",
    family: "people",
    ask: "tell dhruv congrats!! and send him a party gif",
    want: ["people-say"],
  },
  {
    id: "say-asha-saturday",
    family: "people",
    ask: "ask Asha here if she's free Saturday for lunch",
    want: ["people-say"],
  },
  {
    id: "request-handle",
    family: "people",
    ask: "add @meera.k",
    want: ["people-request"],
  },
  {
    id: "request-connect",
    family: "people",
    ask: "connect me with @kabir.s so we can message each other here",
    want: ["people-request"],
  },
  {
    id: "send-made-sheet",
    family: "people",
    ask: "send the Goa budget sheet you made to Asha",
    history: [
      { role: "user", content: "make me a budget sheet for the Goa trip" },
      {
        role: "assistant",
        content: "Done: Goa budget.xlsx, 4 people, ₹48,000 in all.",
      },
    ],
    want: ["people-send"],
  },
  {
    id: "send-it-kabir",
    family: "people",
    ask: "send it to Kabir",
    history: [
      {
        role: "user",
        content: "write a one page summary of our Goa trip plan",
      },
      { role: "assistant", content: "Here it is: Goa trip summary.pdf" },
    ],
    want: ["people-send"],
  },
  {
    id: "forget-sent",
    family: "people",
    ask: "forget what I sent Dhruv",
    want: ["people-forget"],
  },
  {
    id: "forget-take-back",
    family: "people",
    ask: "take back the messages I sent Kabir today",
    want: ["people-forget"],
  },
  {
    id: "forget-received",
    family: "people",
    ask: "forget what Dhruv sent me here",
    want: ["people-forget"],
  },
  {
    id: "group-make",
    family: "people",
    ask: "make a group called goa crew with @meera.k and @kabir.s",
    want: ["people-group"],
  },
  {
    id: "group-add",
    family: "people",
    ask: "add asha to goa crew",
    history: [
      {
        role: "user",
        content: "make a group called goa crew with @meera.k and @kabir.s",
      },
      {
        role: "assistant",
        content: "Made goa crew. I've asked meera.k and kabir.s to join.",
      },
    ],
    want: ["people-group"],
  },
  {
    id: "change-mute",
    family: "people",
    ask: "mute Kabir, he's sending too many messages",
    want: ["people-change"],
  },
  {
    id: "name-handle",
    family: "people",
    ask: "make my handle yash.s",
    want: ["people-name"],
  },
  // Look-alikes, which people messaging must leave alone ------------------------------------------
  {
    id: "contacts-number",
    family: "lookalike",
    ask: "what's Dhruv's phone number? check my Google contacts",
    want: ["contacts-search"],
  },
  {
    id: "contacts-email",
    family: "lookalike",
    ask: "find Priya's email address in my contacts",
    want: ["contacts-search"],
  },
  {
    id: "team-create",
    family: "lookalike",
    ask: "set up a work team called Design Ops for our agency, with me as admin",
    want: ["team-create"],
  },
  {
    id: "team-list",
    family: "lookalike",
    ask: "which work teams am I in, and does any have a brand kit?",
    want: ["team-list"],
  },
  {
    id: "ask-group-chat",
    family: "lookalike",
    ask: "ask the family group what everyone wants for Diwali dinner",
    want: ["ask_group"],
  },
  {
    id: "my-group-chats",
    family: "lookalike",
    ask: "which group chats have you been added to with me?",
    want: ["my_groups"],
  },
  {
    id: "remind-me",
    family: "lookalike",
    ask: "remind me to call Dhruv at 6pm",
    want: ["schedules-create"],
  },
  {
    id: "care-reminder",
    family: "lookalike",
    ask: "remind Mum to take her BP tablet at 9 every morning",
    want: ["care-reminder-set"],
  },
  {
    id: "eta",
    family: "lookalike",
    ask: "tell Mum how far I am from home",
    want: ["eta-send"],
  },
  {
    id: "circle-invite",
    family: "lookalike",
    ask: "add my dad to my circle so I can set his medicine reminders",
    want: ["circle-invite"],
  },
  {
    id: "circle-stop-eta",
    family: "lookalike",
    ask: "stop sending Dhruv my ETA",
    want: ["circle-change"],
  },
  {
    id: "business-reply",
    family: "lookalike",
    ask: "reply to Ravi in my own Telegram chat with him: I'll send the deck tomorrow",
    want: ["on-behalf-reply", "on-behalf-chats"],
  },
  {
    id: "text-link",
    family: "lookalike",
    ask: "I'll text my landlord myself on +61 400 000 123, give me a link with 'rent is paid for November'",
    want: ["reply-link"],
  },
  {
    id: "email",
    family: "lookalike",
    ask: "email dhruv@acme.example that the call moved to 4pm",
    want: ["gmail-send", "gmail-draft"],
  },
];
