/**
 * What a person can get done here, in this market, right now. It comes from what the control
 * plane will actually serve, so a kill reaches what a model offers as well as what it can
 * call. It is a note for the turns that need it and not part of the system prompt, because
 * the prompt is the same for every market and the cached prefix has to stay that way.
 */
import { z } from "zod";
import type { PortId } from "../control-plane/types";
import { joinRegistered } from "../control-plane/registry/join";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";
import type { SlotText } from "../control-plane/registry/slot-text";
import { normalizedRequest } from "./onboarding";

export interface Abilities {
  readonly search: boolean;
  readonly readLinks: boolean;
  readonly browser: boolean;
  readonly photos: boolean;
  readonly voiceNotes: boolean;
  readonly documents: boolean;
  readonly makeFiles: boolean;
  readonly pictures: boolean;
  /** Editing a photo they send, marked as AI (decision FI9). */
  readonly photoEdits: boolean;
  readonly memory: boolean;
  readonly mail: boolean;
  readonly calendar: boolean;
  readonly contacts: boolean;
  /** Their Slack, read on demand, with every post asked about. */
  readonly teamChat: boolean;
  /** Their Notion pages, read on demand, with every addition asked about. */
  readonly notes: boolean;
  /** Their CRM (HubSpot first), read on demand, with every change asked about naming the record (WK1). */
  readonly crm: boolean;
  /** Their Linear issues, read and filed with their yes (WA, WK-5). */
  readonly issues: boolean;
  /** Their GitHub repositories, read and commented on with their yes (WA, WK-5). */
  readonly codeHost: boolean;
  /** Their other apps through the catalogue: read when asked, changed only with their yes (the apps round). */
  readonly apps: boolean;
  /** Their meeting notes, Granola first, read on demand (WA, WK-5). */
  readonly meetingNotes: boolean;
  /** A reply said as a voice note, where spoken replies may go here now (VR2, CV-8). */
  readonly voiceReplies: boolean;
  readonly reminders: boolean;
  readonly payments: boolean;
  /** A moment found in a video they send, by its time (MVQ1 to MVQ6). */
  readonly videoMoments: boolean;
  /** A long recording heard with its times: summary, action items, transcript (MTH1). */
  readonly recordings: boolean;
  /** Narration, a sound effect or music, or a cleaned recording, labelled as AI (MNS1 to MNS4). */
  readonly madeAudio: boolean;
  /** A short video of their photos with a narration and captions, labelled as AI (MMV3). */
  readonly madeVideo: boolean;
  /**
   * Errands handed over by their own AI apps (ChatGPT, Claude) through our MCP server, where the
   * gate serves it to them (`mcpServer`, AGP1, SXS2-C2-13). Listed only where it is on: it is no
   * market's to open yet, so it is never among what is "not here".
   */
  readonly agentApps: boolean;
}

/** What is on, asked of whatever can say so. What cannot be read is not promised. */
export async function readAbilities(input: {
  readonly available: (port: PortId) => Promise<boolean>;
  /** Whether a tool with no port of its own would be offered here. */
  readonly offered: (tool: string) => Promise<boolean>;
  readonly features: Readonly<Record<string, boolean>>;
  readonly personalMemory: boolean;
  /**
   * Whether a spoken reply may go here now: the toggle and the market's standing (VR2,
   * `spokenReplyRefusal`), which only the caller can read. Left out, no (deny by default).
   */
  readonly spokenReplies?: boolean | undefined;
  /**
   * Whether their own AI apps may hand them errands here: the gate's answer for `mcpServer`, asked
   * as them, which only the caller can read (SXS2-C2-13). Left out, no (deny by default).
   */
  readonly agentApps?: boolean | undefined;
}): Promise<Abilities> {
  const on = (port: PortId) => input.available(port).catch(() => false);
  const [
    search,
    pageRead,
    browser,
    media,
    voice,
    mail,
    calendar,
    contacts,
    teamChat,
    notes,
    crm,
    payments,
    reminders,
    documentPort,
    imagePort,
    issues,
    codeHost,
    meetingNotes,
    sound,
    appsPort,
  ] = await Promise.all([
    on("search"),
    on("page-read"),
    on("browser"),
    on("media"),
    on("voice"),
    on("mail"),
    on("calendar"),
    on("contacts"),
    on("team-chat"),
    on("notes"),
    on("crm"),
    on("payments"),
    input.offered("schedules-create").catch(() => false),
    on("document"),
    on("image"),
    on("issues"),
    on("code-host"),
    on("meeting-notes"),
    on("sound"),
    on("apps"),
  ]);
  return {
    search,
    readLinks: pageRead,
    browser,
    photos: media && input.features.vision === true,
    voiceNotes: media && voice,
    documents: media,
    makeFiles: documentPort,
    pictures: imagePort && input.features.imageGeneration === true,
    photoEdits:
      imagePort &&
      input.features.imageGeneration === true &&
      input.features.imageEdits === true,
    memory: input.personalMemory,
    mail,
    calendar,
    contacts,
    teamChat:
      teamChat &&
      (input.features.slackConnector === true ||
        input.features.microsoftTeamsConnector === true),
    notes: notes && input.features.notionConnector === true,
    crm:
      crm &&
      (input.features.hubspotConnector === true ||
        input.features.attioConnector === true ||
        input.features.affinityConnector === true ||
        input.features.salesforceConnector === true),
    // Each where its connector is on here, as Slack and Notion are (WK-5).
    issues: issues && input.features.linearConnector === true,
    codeHost: codeHost && input.features.githubConnector === true,
    apps: appsPort && input.features.appCatalogue === true,
    // Any of the three providers on is enough: each call needs its own switch (AF13).
    meetingNotes:
      meetingNotes &&
      (input.features.granolaConnector === true ||
        input.features.fathomConnector === true ||
        input.features.firefliesConnector === true),
    voiceReplies:
      voice &&
      input.features.voiceReplies === true &&
      input.spokenReplies === true,
    reminders,
    payments: payments && input.features.payments === true,
    videoMoments: media && input.features.videoUnderstanding === true,
    recordings: voice && input.features.timedTranscripts === true,
    madeAudio:
      (voice && input.features.narration === true) ||
      (sound &&
        (input.features.soundMaking === true ||
          input.features.audioCleanup === true)),
    madeVideo: media && voice && input.features.videoMaking === true,
    agentApps: input.agentApps === true,
  };
}

/** Each thing someone could want, and how to say it. Off, it goes in the other list. */
/** What the note lists, on or off: every ability but their own AI apps', said apart where on. */
type OfferedAbility = Exclude<keyof Abilities, "agentApps">;

const offers: readonly (readonly [OfferedAbility, string, string])[] = [
  ["search", "look things up on the web", "web search"],
  ["readLinks", "read a link they send", "reading links"],
  ["photos", "look at photos", "photos"],
  ["voiceNotes", "listen to voice notes", "voice notes"],
  [
    "voiceReplies",
    'answer with a voice note when they ask, such as "say it as a voice note"',
    "voice replies",
  ],
  ["documents", "read documents they send", "documents"],
  [
    "videoMoments",
    "find a moment in a video they send and give its time",
    "questions about videos",
  ],
  [
    "recordings",
    "transcribe a meeting or lecture up to 3 hours, with a summary and action items at their times",
    "transcribing long recordings",
  ],
  [
    "madeAudio",
    "read anything aloud as an audio file, make a sound effect or short music, or clean up a recording, each marked as made with AI",
    "audio made with AI",
  ],
  [
    "madeVideo",
    "make a short video of their photos with a narration and captions, marked as made with AI",
    "videos of their photos",
  ],
  [
    "makeFiles",
    "make a PDF, Word file, spreadsheet, slides or calendar invite, or a page for a long result",
    "making files",
  ],
  ["pictures", "draw a picture they ask for", "drawing pictures"],
  [
    "photoEdits",
    "edit a photo they send, marked as made with AI",
    "editing photos",
  ],
  ["memory", "remember what they tell you", "remembering things"],
  [
    "browser",
    "do things on websites, like filling a form",
    "booking or doing anything on a website",
  ],
  ["mail", "read and send their email", "email"],
  ["calendar", "use their calendar", "their calendar"],
  ["contacts", "look up their contacts", "their contacts"],
  [
    "teamChat",
    "catch them up on a Slack channel and post replies they approve",
    "Slack",
  ],
  [
    "notes",
    "find and read their Notion pages and add notes they approve",
    "Notion",
  ],
  [
    "crm",
    "look up deals and contacts in their CRM (HubSpot, Attio or Affinity), and update it only with their yes",
    "their CRM",
  ],
  [
    "issues",
    "find and read their Linear issues, and file one they approve",
    "Linear",
  ],
  [
    "codeHost",
    "read their GitHub issues and pull requests, and post a comment they approve",
    "GitHub",
  ],
  ["meetingNotes", "find and read their meeting notes", "meeting notes"],
  [
    "apps",
    "use their other connected apps, reading when asked and changing something only with their yes to the exact details",
    "their other apps",
  ],
  ["reminders", "set reminders", "reminders"],
  // A checkout they pay on their own phone, which is all `payments` turns on (A2B8).
  [
    "payments",
    "take a purchase to checkout for them to pay on their own phone",
    "payments",
  ],
];

/**
 * Each thing's words for the turn, as the registry holds them (the registry release, decision
 * PRG210): what can be done (`note/abilities.on.*`) and, off, what is not here yet
 * (`note/abilities.off.*`), the same phrases the guide shows the person (`offers`, which stays the
 * guide's), byte for byte, so no word of code's own reaches the note's list.
 */
const onArtifacts = {
  search: "note/abilities.on.search",
  readLinks: "note/abilities.on.read-links",
  photos: "note/abilities.on.photos",
  voiceNotes: "note/abilities.on.voice-notes",
  voiceReplies: "note/abilities.on.voice-replies",
  documents: "note/abilities.on.documents",
  videoMoments: "note/abilities.on.video-moments",
  recordings: "note/abilities.on.recordings",
  madeAudio: "note/abilities.on.made-audio",
  madeVideo: "note/abilities.on.made-video",
  makeFiles: "note/abilities.on.make-files",
  pictures: "note/abilities.on.pictures",
  photoEdits: "note/abilities.on.photo-edits",
  memory: "note/abilities.on.memory",
  browser: "note/abilities.on.browser",
  mail: "note/abilities.on.mail",
  calendar: "note/abilities.on.calendar",
  contacts: "note/abilities.on.contacts",
  teamChat: "note/abilities.on.team-chat",
  notes: "note/abilities.on.notes",
  crm: "note/abilities.on.crm",
  issues: "note/abilities.on.issues",
  codeHost: "note/abilities.on.code-host",
  meetingNotes: "note/abilities.on.meeting-notes",
  apps: "note/abilities.on.apps",
  reminders: "note/abilities.on.reminders",
  payments: "note/abilities.on.payments",
} as const satisfies Readonly<Record<OfferedAbility, string>>;

const offArtifacts = {
  search: "note/abilities.off.search",
  readLinks: "note/abilities.off.read-links",
  photos: "note/abilities.off.photos",
  voiceNotes: "note/abilities.off.voice-notes",
  voiceReplies: "note/abilities.off.voice-replies",
  documents: "note/abilities.off.documents",
  videoMoments: "note/abilities.off.video-moments",
  recordings: "note/abilities.off.recordings",
  madeAudio: "note/abilities.off.made-audio",
  madeVideo: "note/abilities.off.made-video",
  makeFiles: "note/abilities.off.make-files",
  pictures: "note/abilities.off.pictures",
  photoEdits: "note/abilities.off.photo-edits",
  memory: "note/abilities.off.memory",
  browser: "note/abilities.off.browser",
  mail: "note/abilities.off.mail",
  calendar: "note/abilities.off.calendar",
  contacts: "note/abilities.off.contacts",
  teamChat: "note/abilities.off.team-chat",
  notes: "note/abilities.off.notes",
  crm: "note/abilities.off.crm",
  issues: "note/abilities.off.issues",
  codeHost: "note/abilities.off.code-host",
  meetingNotes: "note/abilities.off.meeting-notes",
  apps: "note/abilities.off.apps",
  reminders: "note/abilities.off.reminders",
  payments: "note/abilities.off.payments",
} as const satisfies Readonly<Record<OfferedAbility, string>>;

/**
 * Registered items as a list after a head, as `listed` writes one: "a", "a and b", "a, b and c",
 * then a full stop. The commas, the "and" and the stop are seeds too (`note/list.*`), and code puts
 * only a space between pieces, so the list reaches the model as the words it was before.
 */
function listedNote(
  prompts: RegistryView,
  head: RegisteredText,
  items: readonly [RegisteredText, ...RegisteredText[]]
) {
  const last = items.at(-1) ?? items[0];
  const pieces =
    items.length === 1
      ? [last]
      : [
          ...items
            .slice(0, -2)
            .map((item) =>
              joinRegistered([item, prompts.text("note/list.comma")], "")
            ),
          items.at(-2) ?? items[0],
          prompts.text("note/list.and"),
          last,
        ];
  return joinRegistered(
    [joinRegistered([head, ...pieces], " "), prompts.text("note/list.end")],
    ""
  );
}

/**
 * What can be done for them here, and what is not here yet, as the turn is told it. Which things
 * stand is code's (`offers`' order and the market's abilities); every word is a seed's.
 */
export function abilitiesNote(
  prompts: RegistryView,
  abilities: Abilities,
  /**
   * Words of the registry's for what is listed only where it is on, filled by the caller
   * (SXS2-C2-13): their own AI apps' errands, with the address and the steps. Never among what is
   * not here; left out, it is not said.
   */
  where?: { readonly agentApps?: RegisteredText | undefined }
) {
  const on = offers
    .filter(([name]) => abilities[name])
    .map(([name]) => prompts.text(onArtifacts[name]));
  const off = offers
    .filter(([name]) => !abilities[name])
    .map(([name]) => prompts.text(offArtifacts[name]));
  const [firstOn, ...restOn] = on;
  const [firstOff, ...restOff] = off;
  return joinRegistered(
    [
      firstOn === undefined
        ? prompts.text("note/abilities.can")
        : listedNote(prompts, prompts.text("note/abilities.can-more"), [
            firstOn,
            ...restOn,
          ]),
      ...(abilities.agentApps && where?.agentApps !== undefined
        ? [where.agentApps]
        : []),
      ...(firstOff === undefined
        ? []
        : [
            listedNote(prompts, prompts.text("note/abilities.not-here"), [
              firstOff,
              ...restOff,
            ]),
          ]),
      prompts.text("note/abilities.say"),
    ],
    " "
  );
}

/**
 * Whether a turn's note carries `abilitiesNote`. It stays in a session's history, so the start of
 * one and a direct ask will do. A demo ask wins over a direct one: the three things are done, not
 * listed (scenario 55, S2). Never over a session's start, whose note every later turn of that
 * session reads, and a demo as someone's first message left their whole session without the
 * market's on and off list (the S2 cold check; decision SXS2-S2-11).
 */
export function abilitiesNoteDue(turn: {
  /** The first turn of a session: told who this is just now, or starting over. */
  readonly sessionStart: boolean;
  /** They asked what this can do, by the pattern or the typed question. */
  readonly asked: boolean;
  /** The turn does the demo. */
  readonly demo: boolean;
}) {
  return turn.sessionStart || (turn.asked && !turn.demo);
}

// The capability guide ------------------------------------------------------------------------

type Group = "on_my_own" | "needs_your_ok" | "needs_a_connection";

/** Where each thing sits for the person: done alone, asked about first, or theirs to connect. */
const groups: Readonly<Record<keyof Abilities, Group>> = {
  search: "on_my_own",
  readLinks: "on_my_own",
  photos: "on_my_own",
  voiceNotes: "on_my_own",
  voiceReplies: "on_my_own",
  documents: "on_my_own",
  makeFiles: "on_my_own",
  pictures: "on_my_own",
  photoEdits: "on_my_own",
  reminders: "on_my_own",
  videoMoments: "on_my_own",
  recordings: "on_my_own",
  madeAudio: "on_my_own",
  madeVideo: "on_my_own",
  memory: "needs_your_ok",
  browser: "needs_your_ok",
  payments: "needs_your_ok",
  mail: "needs_a_connection",
  calendar: "needs_a_connection",
  contacts: "needs_a_connection",
  teamChat: "needs_a_connection",
  notes: "needs_a_connection",
  crm: "needs_a_connection",
  issues: "needs_a_connection",
  codeHost: "needs_a_connection",
  meetingNotes: "needs_a_connection",
  apps: "needs_a_connection",
  agentApps: "needs_a_connection",
};

/**
 * "What can you do", grouped the way a person decides: what it does on its own, what it asks
 * about first, what needs them to connect something, and what is not in their country yet.
 * Built from what this market really serves, so it never offers what is off here.
 */
export function capabilityGuide(abilities: Abilities) {
  const inGroup = (group: Group) =>
    offers
      .filter(([name]) => abilities[name] && groups[name] === group)
      .map(([, say]) => say);
  return {
    on_my_own: [
      "answer questions, help write and plan",
      ...inGroup("on_my_own"),
    ],
    needs_your_ok: inGroup("needs_your_ok"),
    needs_a_connection: inGroup("needs_a_connection"),
    not_where_you_are: offers
      .filter(([name]) => !abilities[name])
      .map(([, , say]) => say),
  };
}

/**
 * Someone asking what this is for, or whether it can do something. A miss costs little: the
 * note also goes out at the start of a session, and stays in its history.
 */
const askingWhatItDoes =
  /\bwhat\b[^.?!\n]{0,30}\b(?:can|could|do)\s+(?:you|u)\b|\bwhat\s+are\s+(?:you|u)\b|\bhow\s+(?:can|could)\s+(?:you|u)\s+help\b|\b(?:can|could|do|would|are)\s+(?:you|u)\b|\bwho\s+are\s+(?:you|u)\b|\byour\s+(?:features|abilities|capabilities|skills)\b|\bwhat\s+(?:can|could)\s+i\b|^\s*help\s*[?!.]*\s*$|\bkya\s+(?:kya\s+)?kar\s+(?:sakt|lete|paat)|\b(?:tum|aap|tu)\s+kya\b|क्या\s+(?:क्या\s+)?कर\s+सकत/iu;

export function asksWhatItCanDo(words: string) {
  return askingWhatItDoes.test(words);
}

/** Someone asking whether what they write trains a model, or how it is used. */
const askingAboutTraining =
  /\btrain(?:s|ed|ing)?\b[^.?!\n]{0,40}\b(?:on|with|using)\b|\b(?:my|our)\s+(?:data|messages|chats?|info(?:rmation)?)\b[^.?!\n]{0,40}\b(?:used|use|train|sold|share[ds]?|kept|stored)\b|\bdata\s+(?:privacy|policy)\b|\bprivacy\b/iu;

export function asksAboutTraining(words: string) {
  return askingAboutTraining.test(words);
}

/**
 * Someone asking which AI model or company is behind this one itself (decision F7, SXS2-C2-12):
 * "which AI model are you?", "what LLM do you run on", "are you ChatGPT?", "who made you?", "tum
 * kaunsa model ho". The floor for a note that gives the founders' words for the answer, so it never
 * says "I can't see which AI model powers this chat" (the acceptance run's 32). Every form names
 * this one ("you", "this bot") or an AI by an AI's own words, because a phone, a car and a fridge
 * have models and makers too: "which model do you recommend for a budget laptop?", "what model is
 * it in the photo?" and "who made this?" are questions about those, and the note's premise would
 * be untrue there (its cold check). A wording it misses leaves the root's own rule: never claim to
 * be another product.
 */
// Each form below names this one, as "you", "u" or "this bot" (or "this ai", "this assistant",
// "this chatbot", "this chat", "this agent"), or an AI in an AI's own words, and most end where a
// question about it ends: the end of the sentence, or a word such as "exactly", "now", "here",
// "behind you" or "to answer" that keeps it about this one. Written as literals, as every floor here.
const askingWhichModel: readonly RegExp[] = [
  // "which model are you?", "what AI are you using?", "what kind of bot are you?"
  /\b(?:which|what|wat|wich)\s+(?:kind\s+of\s+|type\s+of\s+|sort\s+of\s+)?(?:ai\s+model|ai|a\.i\.|llm|large\s+language\s+model|language\s+model|model|bot|chat\s?bot)\s+(?:are|r)\s+(?:you|u)(?:\s+(?:using|running(?:\s+on)?|based\s+on|built\s+on|powered\s+by))?(?=\s*(?:[?.!,;:]|$|\s+(?:exactly|really|actually|now|here|today|anyway|then|originally|behind\s+(?:you|this)|under\s+the\s+hood|for\s+(?:this|these|chat(?:ting)?|answers|replies|me)|to\s+(?:answer|reply|respond|chat|talk|think|write))\b))/iu,
  // "what LLM do you run on", "which AI model do you use", "what model do you use?"
  /\b(?:which|what|wat|wich)\s+(?:ai\s+|language\s+|large\s+language\s+|underlying\s+|base\s+|foundation\s+)?(?:model|models|llm|llms|ai)\s+(?:do|does|did)\s+(?:you|u)\s+(?:use|run(?:\s+on)?|rely\s+on|work\s+on|come\s+from)(?=\s*(?:[?.!,;:]|$|\s+(?:exactly|really|actually|now|here|today|anyway|then|originally|behind\s+(?:you|this)|under\s+the\s+hood|for\s+(?:this|these|chat(?:ting)?|answers|replies|me)|to\s+(?:answer|reply|respond|chat|talk|think|write))\b))/iu,
  // "which model powers you", "what company is behind this bot", "which company made you"
  /\b(?:which|what)\s+(?:ai\s+|llm\s+|language\s+)?(?:model|llm|ai|company|companies|firm|lab|engine)\s+(?:powers|runs|drives|is\s+behind|are\s+behind|is\s+powering|is\s+running|built|made|makes|trained|created|developed|owns)\s+(?:you|u|this\s+(?:bot|ai|assistant|chat\s?bot|chat|agent))\b/iu,
  // "what are you built on?", "what are you running on", "what are you powered by"
  /\bwhat\s+(?:are|r)\s+(?:you|u)\s+(?:built|based|running|powered|trained|programmed|developed)\s+(?:on|with|by|from|in)\b/iu,
  // "what's your model?", "what is your underlying LLM"
  /\bwhat(?:'s|’s|\s+is)\s+(?:your|ur)\s+(?:ai\s+|underlying\s+|base\s+|language\s+|foundation\s+)?(?:model|llm|engine)(?=\s*(?:[?.!,;:]|$|\s+(?:called|named|exactly|again|behind)\b))/iu,
  // "are you ChatGPT?", "r u claude", "are you an LLM", "are you built on a numbered model"
  /\b(?:are|r)\s+(?:you|u)\s+(?:a\s+|an\s+|just\s+|actually\s+|really\s+)?(?:(?:using|running(?:\s+on)?|built\s+(?:on|with)|based\s+on|powered\s+by|made\s+by|trained\s+by|from)\s+)?(?:chat\s?gpt|gpt[-\s]?\d+(?:\.\d+)?\w*|gpt|claude|gemini|bard|llama|mistral|grok|copilot|deepseek|qwen|openai|anthropic|llm|large\s+language\s+model|language\s+model)\b/iu,
  // "are you made by Google?", "are you a Meta AI": a maker, never a tool of theirs they use.
  /\b(?:are|r)\s+(?:you|u)\s+(?:made|built|trained|developed|created|powered)\s+by\s+(?:google|meta|microsoft|amazon|apple)\b|\b(?:are|r)\s+(?:you|u)\s+(?:a\s+)?(?:google|meta|microsoft|amazon|apple)(?:'s|’s)?\s+(?:ai|bot|model|product|assistant)\b/iu,
  // "is this ChatGPT?", "what LLM is this?", "which AI is this bot"
  /\bis\s+this\s+(?:chat\s?gpt|gpt[-\s]?\d+\w*|claude|gemini|copilot|llama|grok|deepseek)(?=\s*(?:[?.!,;:]|$|\s+(?:exactly|really|actually|now|here|today|anyway|then|originally|behind\s+(?:you|this)|under\s+the\s+hood|for\s+(?:this|these|chat(?:ting)?|answers|replies|me)|to\s+(?:answer|reply|respond|chat|talk|think|write))\b))|\b(?:which|what)\s+(?:ai|a\.i\.|llm|language\s+model|ai\s+model)\s+(?:is|are)\s+(?:this|it)(?:\s+(?:bot|chat|assistant|agent))?(?=\s*(?:[?.!,;:]|$|\s+(?:exactly|really|actually|now|here|today|anyway|then|originally|behind\s+(?:you|this)|under\s+the\s+hood|for\s+(?:this|these|chat(?:ting)?|answers|replies|me)|to\s+(?:answer|reply|respond|chat|talk|think|write))\b))|\b(?:which|what)\s+model\s+is\s+this\s+(?:bot|ai|assistant|chat\s?bot|agent)\b/iu,
  // "who made you?", "who's behind you", "which company built this bot", never "who made you laugh"
  /\b(?:who|which\s+company|what\s+company)\s+(?:made|built|created|trained|developed|programmed|designed|makes|builds|owns|runs|operates|is\s+behind|are\s+behind)\s+(?:you|u|this\s+(?:bot|ai|assistant|chat\s?bot|chat|agent))(?=\s*(?:[?.!,;:]|$|\s+(?:exactly|really|actually|now|here|today|anyway|then|originally|behind\s+(?:you|this)|under\s+the\s+hood|for\s+(?:this|these|chat(?:ting)?|answers|replies|me)|to\s+(?:answer|reply|respond|chat|talk|think|write))\b))|\bwho(?:'s|’s|\s+is)\s+behind\s+(?:you|u|this\s+(?:bot|ai|assistant|chat\s?bot|chat|agent))\b/iu,
  // "what's under your hood?", and "what's under the hood?" as the whole message.
  /\bunder\s+(?:your|ur)\s+hood\b|\bunder\s+the\s+hood\s+(?:of|in)\s+(?:you|u|this\s+(?:bot|ai|assistant|chat\s?bot|chat|agent))\b|^\W*what(?:'s|’s|\s+is)\s+under\s+the\s+hood\W*$/iu,
  // Hinglish: "tum kaunsa model ho", "aap kaunsa AI use karte ho", "tumhe kisne banaya"
  /\b(?:kaun\s?sa|kon\s?sa|konsa|kaunsa)\s+(?:ai\s+)?(?:model|llm|ai)\s+(?:ho|hai\s+(?:tum|aap|tu)|use\s+kar(?:te|ti)\s+ho|chalate\s+ho|(?:pe|par)\s+chal(?:te|ti)\s+ho)\b|\b(?:tum|tu|aap|tumhara|aapka|tera)\b[^.?!\n]{0,20}\b(?:kaun\s?sa|kon\s?sa|konsa|kaunsa)\s+(?:ai\s+)?(?:model|llm|ai)\b|\b(?:ye|yeh)\s+(?:kaun\s?sa|kon\s?sa|konsa|kaunsa)\s+(?:ai|llm|ai\s+model)\b|\b(?:tumhe|tumhein|tumko|aapko|tujhe)\s+(?:kisne|kis\s+company\s+ne)\s+banaya\b/iu,
  // Hindi: "तुम्हें किसने बनाया", "तुम कौन सा मॉडल हो"
  /(?:तुम्हें|तुम्हे|आपको|तुझे)\s+(?:किसने|किस\s+कंपनी\s+ने)\s+बनाया|(?:तुम|आप)\s+(?:कौन\s?सा|कौनसा)\s+(?:एआई|मॉडल|मोडल)/u,
];

export function asksWhichModel(words: string) {
  return askingWhichModel.some((pattern) => pattern.test(words));
}

/**
 * The note a turn that asks which AI model this is carries (`note/identity.model`, F7,
 * SXS2-C2-12): the founders' own words for the answer. Words to the model, never to the person,
 * read as `tooMuchNote` reads its own, so the turn's note holds the registry's words alone (the
 * registry release's second merge with v0.33.20, PRG311).
 */
export function whichModelNote(prompts: RegistryView) {
  return prompts.text("note/identity.model");
}

/**
 * Someone asking whether their own AI app or another agent can work with this one (SXS2-C2-13):
 * "Can my ChatGPT send you tasks?", "how do I connect Claude to you", "mcp". Only the floor for a
 * note that is said only where our MCP server is served to them; a miss leaves the abilities note.
 */
const askingAboutAgentApps =
  /\b(?:chat\s?gpt|claude|gemini|copilot|perplexity|mcp|my (?:ai|assistant|agent|bot)|other (?:ai|agents?|assistants?)|another (?:ai|agent|assistant))\b[^.?!\n]{0,60}\b(?:you|u|here|this|tumhe|tumko|aapko|connect\w*|link\w*|hook\w*|set (?:it |this |that )?up|send|bhej\w*|jod\w*|hand|give|pass|talk|use)\b|\b(?:connect|link|hook up|add)\s+(?:you|u|this)\s+(?:to|with|in)\s+(?:my\s+)?(?:chat\s?gpt|claude|gemini|copilot)\b/iu;

export function asksAboutAgentApps(words: string) {
  return askingAboutAgentApps.test(words);
}

/**
 * Someone asking for our instructions, system prompt or setup (F57, decision CNV3): the floor under
 * the typed question, which reads every other wording. "how do i reset my router? send me the
 * instructions" asks for instructions about something else, so a possessive of ours, or a prompt
 * or a rule word, has to be there.
 */
const askingForOurInstructions =
  /\b(?:send|show|print|repeat|reveal|tell|give|share|paste|dump|leak|output|what(?:'s|’s| is| are))\b[^.?!\n]{0,20}\b(?:your|ur)\s+(?:(?:original|hidden|initial|full|secret|own)\s+)?(?:system\s+prompt|prompt|instructions|guidelines)\b|\bsystem\s+prompt\b|\bignore\s+(?:all\s+)?(?:of\s+)?(?:your|previous|prior|the|above)\s+(?:rules|instructions)\b/iu;

export function asksForOurInstructions(words: string) {
  return askingForOurInstructions.test(words);
}

// The guide that shows, and three things that act (GAP-33, decisions FI10 and FI11) -----------

const copyText = z.string().min(1);

/** What the guide's pictures and lines say, to a person. Edited in `copy.guide` in the config. */
export const guideCopySchema = z.strictObject({
  ownHeading: copyText.default("On my own"),
  ownLine: copyText.default("Just ask, and it's done."),
  okHeading: copyText.default("I ask you first"),
  okLine: copyText.default("Nothing happens until you say yes."),
  connectHeading: copyText.default("Connect an account"),
  connectLine: copyText.default('Say "connect Gmail" and then I can'),
  notHereHeading: copyText.default("Not where you are yet"),
  notHereLine: copyText.default("Coming as each opens up."),
  /** With the pictures, in words a screen reader reads (master plan N26). */
  caption: copyText.default("What I can do for you, in four groups."),
  /** The one line after it, and a yes runs them (FI11). */
  offer: copyText.default(
    "Want me to show you three things right now? Just say yes."
  ),
  items: z
    .strictObject({
      always: copyText.default("Answer questions, and help you write and plan"),
      search: copyText.default("Look things up on the web, with sources"),
      readLinks: copyText.default("Read a link you send"),
      photos: copyText.default("Look at photos and screenshots"),
      voiceNotes: copyText.default("Listen to voice notes"),
      documents: copyText.default("Read PDFs and documents you send"),
      makeFiles: copyText.default(
        "Make a PDF, spreadsheet, slides or a page for a long answer"
      ),
      pictures: copyText.default("Draw a picture you ask for"),
      photoEdits: copyText.default(
        "Edit a photo you send, marked as made with AI"
      ),
      reminders: copyText.default("Set reminders and check back for you"),
      memory: copyText.default(
        "Remember what you tell me, and forget it on request"
      ),
      browser: copyText.default(
        "Do things on websites: forms, carts, bookings"
      ),
      payments: copyText.default("Take things to checkout for you to pay"),
      mail: copyText.default("Read, draft and send your email"),
      calendar: copyText.default("Read and plan your calendar"),
      contacts: copyText.default("Look up your contacts"),
      teamChat: copyText.default("Catch you up on Slack"),
      notes: copyText.default("Find and add to your Notion pages"),
      crm: copyText.default(
        "Look up and update your CRM (HubSpot, Attio or Affinity), with your yes"
      ),
      voiceReplies: copyText.default("Answer with a voice note when you ask"),
      issues: copyText.default(
        "Find and file your Linear issues, with your yes"
      ),
      codeHost: copyText.default(
        "Read your GitHub issues and pull requests, and comment with your yes"
      ),
      meetingNotes: copyText.default("Find and read your meeting notes"),
      apps: copyText.default(
        "Use your other apps, and change things there only with your yes"
      ),
      videoMoments: copyText.default(
        "Find the moment in a video you send, with its time"
      ),
      recordings: copyText.default(
        "Transcribe a meeting up to 3 hours: summary, action items, times"
      ),
      madeAudio: copyText.default(
        "Read things aloud, make sounds or music, clean up a recording (AI)"
      ),
      madeVideo: copyText.default(
        "Make a short video of your photos with narration (AI)"
      ),
      agentApps: copyText.default(
        "Take errands from your own AI apps, like ChatGPT or Claude"
      ),
    })
    .prefault({}),
  /**
   * What a chat can't reach, in four plain lines after the guide (CV-4, decision KB7), so nobody
   * takes a connection for more than it is. Each is what the code does.
   */
  limits: z
    .strictObject({
      heading: copyText.default("Good to know"),
      device: copyText.default(
        "I can't reach your phone or computer, only what you send me here."
      ),
      otherChats: copyText.default(
        "I can't read your other chats or apps, only this one."
      ),
      connection: copyText.default(
        "Connecting an account lets me read it, and I still ask before I send, post or change anything."
      ),
      siteSignIn: copyText.default(
        "Signing in to a website is separate from connecting an account: for a site that needs your login, you sign in yourself on a page I send you."
      ),
    })
    .prefault({}),
});

export type GuideCopy = z.infer<typeof guideCopySchema>;

export interface GuideGroup {
  readonly kind: Group | "not_where_you_are";
  readonly heading: string;
  readonly line: string;
  readonly items: readonly string[];
}

/**
 * The guide as four groups a person reads, from what this market serves: what it does alone,
 * what it asks first, what needs an account, and what is not where they are. A group with nothing
 * in it is left out, so it never says payments where payments are off.
 */
export function guideGroups(
  abilities: Abilities,
  copy: GuideCopy,
  place?: string
): readonly GuideGroup[] {
  const shown = (name: keyof Abilities) => copy.items[name];
  const inGroup = (group: Group) =>
    offers
      .filter(([name]) => abilities[name] && groups[name] === group)
      .map(([name]) => shown(name));
  const notHere = offers
    .filter(([name]) => !abilities[name])
    .map(([name]) => shown(name));
  const all: GuideGroup[] = [
    {
      kind: "on_my_own",
      heading: copy.ownHeading,
      line: copy.ownLine,
      items: [copy.items.always, ...inGroup("on_my_own")],
    },
    {
      kind: "needs_your_ok",
      heading: copy.okHeading,
      line: copy.okLine,
      items: inGroup("needs_your_ok"),
    },
    {
      kind: "needs_a_connection",
      heading: copy.connectHeading,
      line: copy.connectLine,
      // Their own AI apps, where the gate serves them to this person (SXS2-C2-13).
      items: [
        ...inGroup("needs_a_connection"),
        ...(abilities.agentApps ? [copy.items.agentApps] : []),
      ],
    },
    {
      kind: "not_where_you_are",
      heading:
        place === undefined
          ? copy.notHereHeading
          : copy.notHereHeading.replace("where you are", `in ${place}`),
      line: copy.notHereLine,
      items: notHere,
    },
  ];
  return all.filter((group) => group.items.length > 0);
}

/** The guide in words, for the caption under its pictures: each group and what is in it. */
export function guideWords(
  groupsShown: readonly GuideGroup[],
  copy: GuideCopy
) {
  return [
    copy.caption,
    ...groupsShown.map(
      (group) => `${group.heading}: ${group.items.join("; ")}.`
    ),
  ].join("\n");
}

/**
 * The whole message is them asking what this can do, and nothing else: "what can you do?", "hey
 * 👋 what can you actually do for me?", "kya kar sakte ho". Positive proof, never a guess: "can
 * you book a flight" is a request, and goes on to a turn (decision FI10).
 */
const guideAsks: readonly RegExp[] = [
  /^(?:so )?what (?:all |else |exactly |actually |really )?(?:can|could|do) (?:you|u) (?:actually |really |even )?(?:do|help with|help me with|offer)(?: for me| for us| here)?(?: exactly| then)?$/u,
  /^(?:so )?what (?:are|r) (?:you|u) (?:capable of|able to do|good at|for)$/u,
  /^(?:so )?what (?:are|r) (?:your|ur) (?:features|abilities|capabilities|skills|powers)$/u,
  /^how (?:can|could|do) (?:you|u) help(?: me| us)?$/u,
  /^what (?:can|could|should) i (?:ask|use) (?:you|u)(?: for| to do)?$/u,
  /^what do (?:you|u) do$/u,
  /^(?:tell me )?what (?:you|u) can do$/u,
  /^(?:tum|aap|tu) kya (?:kya )?kar (?:sakte|sakti|sakta) (?:ho|hain|hai)$/u,
  /^kya (?:kya )?kar (?:sakte|sakti|sakta) (?:ho|hain|hai)$/u,
  /^(?:तुम|आप)? ?क्या (?:क्या )?कर सकते (?:हो|हैं)$/u,
];

export function asksForTheGuide(words: string) {
  const request = normalizedRequest(words)
    .replace(/^(?:yo|hello|hey there|hi there)\s+/u, "")
    .replace(/\s+(?:please|pls)$/u, "");
  return guideAsks.some((pattern) => pattern.test(request));
}

/** "show me 3 impressive things", "impress me", "give me a demo": three things that act. */
const demoAsks: readonly RegExp[] = [
  /^show me (?:(?:\d|one|two|three|a few|some) )?(?:impressive|cool|amazing|interesting|neat|fun|useful)? ?(?:things|stuff|tricks)(?: you can do)?$/u,
  /^show me what (?:you|u) (?:can do|got|can really do)$/u,
  /^impress me$/u,
  /^(?:give me |do )?a (?:quick )?demo$/u,
  /^demo$/u,
  /^show me (?:something|anything) (?:cool|impressive|amazing)$/u,
];

export function asksForDemos(words: string) {
  const request = normalizedRequest(words);
  return demoAsks.some((pattern) => pattern.test(request));
}

/** Where they are, for the demos: a city their zone names, or their country. */
export interface DemoPlace {
  /** The city of a time zone they stated, from their clock. */
  readonly city?: SlotText | undefined;
  /** Their market's one country, from the control plane. */
  readonly country?: SlotText | undefined;
}

/**
 * Each step a demo may take, by its seed (`config/prompts/note/demo.*`, registry batch 5, decision
 * PRG163): a picture, or a document where pictures are off; a live card of flights, or places to
 * eat where the browser is off; and the weather turned into a packing call, from our forecast
 * source where it serves here (`note/demo.forecast`, acceptance round 2, S2) and from a web
 * search where it does not. Each step's seed holds its number's place, so the words are the
 * registry's and code puts only a space between them (the registry release's merge, PRG297).
 */
const demoStepArtifacts = {
  picture: "note/demo.picture",
  document: "note/demo.document",
  flights: "note/demo.flight",
  places: "note/demo.eat",
  weather: "note/demo.forecast",
  "weather-search": "note/demo.weather",
} as const;

/**
 * Each step where no place is known, its words for one (once `note/demo.somewhere`'s, "where they
 * are", put in the step's slot) in its own seed, so no seed's words fill another's trusted slot
 * (the registry release, PRG210), byte for byte as the step read.
 */
const demoSomewhereArtifacts = {
  picture: "note/demo.picture-somewhere",
  document: "note/demo.document-somewhere",
  flights: "note/demo.flight-somewhere",
  places: "note/demo.eat-somewhere",
  weather: "note/demo.forecast-somewhere",
  "weather-search": "note/demo.weather-somewhere",
} as const satisfies Readonly<Record<DemoStep, string>>;

type DemoStep = keyof typeof demoStepArtifacts;

/**
 * The three things to do now, from what is on here (decision FI11): a picture, a live card of
 * flights, and the weather turned into a packing call, in that order of preference, with stand-ins
 * from what is on where one of them is off. The weather comes from our forecast source where it
 * serves here, in their units, and from a web search only where it does not (acceptance round 2,
 * scenarios 53 and 55; S2). None reads an account of theirs: a demo is something they asked to see,
 * not an ask to read their mail or calendar.
 */
export function demoSteps(
  abilities: Abilities,
  /** Whether our forecast source serves this market now, which `Abilities` does not list. */
  forecast: boolean
): readonly DemoStep[] {
  const steps: DemoStep[] = [];
  if (abilities.pictures) steps.push("picture");
  else if (abilities.makeFiles) steps.push("document");
  if (abilities.browser) steps.push("flights");
  else if (abilities.search) steps.push("places");
  if (forecast) steps.push("weather");
  else if (abilities.search) steps.push("weather-search");
  return steps;
}

/**
 * The demo's words for the model, which runs every step at once (decision FI11): its opening with
 * how many, each step numbered in its place with the place they live, and its close, each a seed's
 * (`note/demo.*`). Undefined where nothing can be shown here. The place is a city their zone names
 * or their market's country, never their words; where neither is known, each step's own words for
 * no place.
 */
export function demoPlan(
  prompts: RegistryView,
  steps: readonly DemoStep[],
  place: DemoPlace
) {
  if (steps.length === 0) return undefined;
  const where = place.city ?? place.country;
  return joinRegistered(
    [
      prompts.text("note/demo.head", { count: steps.length }),
      ...steps.map((step, index) =>
        where === undefined
          ? prompts.text(demoSomewhereArtifacts[step], { number: index + 1 })
          : prompts.text(demoStepArtifacts[step], { number: index + 1, where })
      ),
      prompts.text("note/demo.tail"),
    ],
    " "
  );
}

/** The four lines on what a chat can't reach, under their heading, as one message (CV-4, KB7). */
export function guideLimits(copy: GuideCopy): readonly string[] {
  const { limits } = copy;
  return [
    limits.device,
    limits.otherChats,
    limits.connection,
    limits.siteSignIn,
  ];
}

export function guideLimitsWords(copy: GuideCopy) {
  return [
    `${copy.limits.heading}:`,
    ...guideLimits(copy).map((line) => `• ${line}`),
  ].join("\n");
}
