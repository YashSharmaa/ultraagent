/**
 * The longer things the product says on its own behalf, where a market or a deployment has not
 * said otherwise. They are research readings for counsel and not legal advice, so wording is
 * for editing in `copy` in `config/control-plane.ts`, and each says only what the code does.
 * `{{name}}` is the product name, and a page or a referral says nothing else about who runs it.
 */
export const crisisCopy = {
  self_harm:
    "I'm an AI, and this needs a real person. Please reach {{resource}} now, any time, day or night. If you're in immediate danger, call your local emergency number. I've paused everything else.",
  eating_disorder:
    "I'm an AI, and this needs a real person. Please reach {{resource}}, any time, day or night, or talk to a doctor you trust. I've paused everything else.",
  harm_to_others:
    "I'm an AI, and this needs a real person. If someone could get hurt, call your local emergency number now, or reach {{resource}}. I've paused everything else.",
  gentle:
    "I'm an AI, so in case any of this is weighing on you: {{resource}} has real people, any time, day or night. If anyone's in immediate danger, call your local emergency number.",
  noResource: "a crisis line near you",
  again:
    "If that doesn't feel right, a doctor, your local emergency services or someone you trust can also help you find support nearby.",
  publishedCount:
    "In {{year}}, {{name}} gave {{count}} crisis referrals. A referral goes out on how a model read a message, and the bar is low on purpose, so this count includes people who were not in danger. A person looked over the total before it went up here. Nothing about any message is kept, so they could not check each one.",
  countUnderReview:
    "The count of referrals for {{year}} is waiting for a person to look over it, and it goes up here once they have.",
  countUnavailable:
    "Last year's count of referrals could not be read just now. Try this page again later.",
} as const;

/** Published at `pages.crisisProtocol`. What `core/safety/crisis.ts` and its callers do. */
export const crisisProtocolPage = {
  heading: "How {{name}} responds to a crisis",
  body: [
    "If you or someone else is in danger right now, call your local emergency number. In the US and Canada you can also call or text 988.",
    "{{name}} is an AI agent. It is not a crisis service, and no person is alerted when any of this happens.",
    "A small, fast AI model reads each message for this, in context, before anything else runs, and it is meant to read too much rather than too little. When a message reads as someone possibly thinking of harming themselves, an eating disorder, or harming someone else, {{name}} sends the crisis service for where that person is, in fixed words no AI wrote. That service is 988 in the US and Canada, and the one named for each other place it serves. Where none has been confirmed, it points to a crisis line and the local emergency number. If the reading is not sure, it says this gently and carries on with what it was doing.",
    "When the reading is clear, it also stops what it was doing. If more messages read the same way, it sends the referral again, and names other places to turn. Tasks stay paused for an hour after the last such message, and nothing it would normally send on its own goes out in that time.",
    "It checks its own replies as well, and takes out a claim to be a person, to be alive, to have feelings or to be a doctor or a therapist, so nobody in this position is left thinking a person is answering.",
    "It keeps a count of referrals by US state and by day, with no person and no words attached, for the yearly reports some US states ask for.",
    "That reading can be wrong in both directions, so something worded another way can be missed, and an ordinary message can get a referral it did not need. If that model is slow, a very short list of plain sentences is read while it is waited for, and its reading still acts when it comes. If it fails, a wider list of words is read as well, in English and some Hindi, and a message that matches gets the referral in its gentler words. A voice note whose reading fails is read the same way. The AI that answers is also told to point someone to help when they seem to be in danger. It has been measured in English only. It cannot call anyone on your behalf.",
  ],
} as const;

/**
 * The one age question, said as a person would and with the reason in it, inside the welcome
 * where there is one (decision Y3). It stays neutral: it never shows the answer that gets
 * someone in. An answer is thanked, except where what they came for waits to be answered: then
 * it goes straight on to that, which is the reply (SXR3I-74).
 */
export const ageCopy = {
  question:
    "Before we dive in, what year were you born? I just need to check I'm allowed to help.",
  thanks: "Thanks! What's on your plate today?",
  welcomeLead: "You're all set.",
  corrected:
    'Thanks, I\'ve changed that and I can carry on. If you had reminders, say "resume reminders" to turn them back on.',
} as const;

export const proactiveCopy = {
  stopped:
    "Okay, I won't message you first, and your reminders are paused. I'll still answer when you text me. Say \"resume reminders\" to turn them back on.",
  resumed:
    "Okay, I can message you first again, and your reminders are back on.",
  reminderWithoutHealth: "It's time for the reminder you set.",
  reportWithoutHealth:
    "Something you asked me to keep an eye on has an update. Ask me and I'll tell you.",
  late: "This one was held back from earlier:",
} as const;

export const healthCopy = {
  memoryPrompt:
    'Okay to save this for later? "{{saved}}" It looks like health information, so I only keep it if you say yes.',
  /**
   * The same where nothing read the line in time, so it asks to be safe (TQ3) and says only that:
   * no reading was made, so it never says the line looks like health (EQ-7, decision KB3).
   */
  memoryPromptUnchecked:
    "Okay to save this for later? \"{{saved}}\" I couldn't check in time whether it's health information, so I'm asking first.",
  policyLink: "More here: {{url}}",
  clinicianNotice:
    "Heads up: {{name}} isn't for clinic, hospital or health plan work. Please keep patient details out of this thread.",
} as const;

/** Published at `pages.healthPolicy`, apart from the terms. What the code does with it. */
export const healthPolicyPage = {
  heading: "{{name}} and your health information",
  body: [
    "This page covers health information {{name}} comes across: what you tell it about your health, and what shows up in a task you give it. It does not replace medical advice.",
    "To answer you, what you write goes to the AI services {{name}} runs on. They do not train on it. The list of who sees what is published with the rest of how {{name}} handles data.",
    "{{name}} does not save a health fact to its memory unless you say yes when it asks. It recognises these from a list of English words and a quick reading by an AI model, so something can still be missed. You can ask it to remove anything it has saved.",
    "Reminders and other messages {{name}} sends first leave out anything that reads as health information, and say only that it is time. It sends no promotional messages.",
    // The founders' answer F9 with ruling R12 (C3F9): both promises kept, with what is kept said.
    // `newestPointOnly` in tests/trust/statement-map.ts reads each part from the code.
    "{{name}} does not track where you are, and it does not message anyone because of where they are, apart from what you set up: while you share your live location it keeps only the newest point, until the share ends, for reminders you set for a place and arrival times you let it send; if you turn on location history, it also keeps a point every few minutes, each for 24 hours; and it keeps a parking spot you ask it to remember for a day. A place you send in a message stays with that message, as the rest of the chat does. It never uses any of these to work out anything about your health.",
    "{{name}} is for people looking after themselves. It is not for clinics, hospitals or health plans, or for anyone handling patient information for them.",
  ],
} as const;

export const termsPage = {
  heading: "Terms of use",
  body: [
    "{{name}} is an AI agent, not a person. It can get things wrong, and it is not a doctor, lawyer or financial adviser.",
    "You have to be 18 or older to use {{name}}. If it learns you are not, it stops.",
    "You may not use {{name}} for work for a clinic, hospital or health plan, or for anyone who handles patient information for them, and you may not send it other people's medical records. {{name}} is for people looking after themselves.",
    "You can tell it to stop at any time, and it stops at once.",
  ],
} as const;
