---
{
  "id": "question/triage.picture-reaction",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts pictureQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "tone"
  },
  "question": {
    "kind": "choice",
    "questionId": "reaction",
    "options": [
      {
        "value": "none",
        "description": "No reaction. The default: questions, requests, plain statements, small talk, anything about the assistant itself, anything unclear."
      },
      {
        "value": "like",
        "description": "A plain acknowledgement: they agreed, or confirmed that something is fine."
      },
      {
        "value": "love",
        "description": "Something dear to them that they are sharing fondly: a pet, family, a lovely view, a kind word about the help they got."
      },
      {
        "value": "laugh",
        "description": "A joke, or a funny story about a small mishap that is told to be funny. Not someone's real bad luck, even with lol on it."
      },
      {
        "value": "emphasize",
        "description": "Surprising or impressive, and neither good nor bad news for them."
      },
      {
        "value": "thanks",
        "description": "They are thanking the assistant."
      },
      {
        "value": "celebrate",
        "description": "Their good news or an achievement: a job, an exam, an engagement, a win."
      },
      {
        "value": "sad",
        "description": "Their bad news, short of death or danger: lost a job, a cancelled trip, a rough day. Never for death, serious illness or someone at risk, where the answer is none."
      }
    ],
    "thresholds": {}
  }
}
---
Which emoji reaction would someone texting back put on this picture from the user, with any words they sent? Never joke about how a person looks. A screenshot, a document, a receipt or anything to read gets none, unless their words say it is good news.
