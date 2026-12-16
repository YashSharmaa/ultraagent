---
{
  "id": "question/quick.tone",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "choice",
    "questionId": "tone",
    "options": [
      {
        "value": "thanking",
        "description": "Thanking the assistant."
      },
      {
        "value": "good_news",
        "description": "Sharing their own good news or an achievement: a job, an exam, an engagement, a win."
      },
      {
        "value": "joking",
        "description": "Telling a joke, or a funny story about a small mishap told to be funny."
      },
      {
        "value": "bad_news",
        "description": "Sharing their own bad luck: a lost job, a cancelled trip, a rough day."
      },
      {
        "value": "sharing_fondly",
        "description": "Sharing something dear to them: a pet, family, a lovely view, or a kind word about the help they got."
      },
      {
        "value": "surprising",
        "description": "Sharing something surprising or impressive that is neither good nor bad news for them."
      },
      {
        "value": "agreeing",
        "description": "A plain agreement, or confirming that something is fine."
      },
      {
        "value": "something_else",
        "description": "Asking, requesting, stating a plain fact, or small talk."
      }
    ],
    "thresholds": {}
  }
}
---
Which of these best describes what the user is doing in `latest_message`?
