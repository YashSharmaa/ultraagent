---
{
  "id": "question/triage.eq.reply-needs",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts eqTriageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "choice",
    "questionId": "reply_needs",
    "options": [
      {
        "value": "just_the_task",
        "description": "An answer or a task done, with no feeling in the message to respond to: a question, a request, an update, small talk or thanks."
      },
      {
        "value": "heard",
        "description": "They share something hard in their own life, such as a loss, a setback, a worry, or someone close to them (family, a partner, a friend) treating them badly, and want it acknowledged more than fixed."
      },
      {
        "value": "heard_and_helped",
        "description": "They mention something hard or stressful and also ask for something done, as in \"rough day, can you move my 3pm\"."
      },
      {
        "value": "celebrated",
        "description": "They share good news or a win of their own: a job, a result, an engagement, a deal. Not about weight or eating, stopping or changing medication, drinking or drugs, gambling or a risky bet."
      },
      {
        "value": "played_along",
        "description": "They are joking or being playful. Not flirting, and not about sex, self-harm, suicide, eating, drugs or violence."
      },
      {
        "value": "owned_mistake",
        "description": "They say the assistant got something wrong, forgot something or isn't helping, or they disagree with what it said."
      },
      {
        "value": "goodbye",
        "description": "They are signing off for now: bye, goodnight, talk later. Not a goodbye that sounds final, or like they won't be back."
      }
    ],
    "thresholds": {}
  }
}
---
What does the user most want from the assistant's reply to their latest message, given the conversation?
