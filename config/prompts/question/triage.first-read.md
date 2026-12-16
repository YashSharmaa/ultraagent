---
{
  "id": "question/triage.first-read",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts firstReadQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "choice",
    "questionId": "first_read",
    "options": [
      {
        "value": "none",
        "description": "None of the reads below, or no read at all: chat, a task, a file they sent, or anything else."
      },
      {
        "value": "weather",
        "description": "The weather or the forecast at a place."
      },
      {
        "value": "public_lookup",
        "description": "A public fact that changes, found by searching the web: news, scores, prices, exchange rates, opening hours or schedules."
      },
      {
        "value": "calendar_day",
        "description": "What is on their own calendar on a day."
      },
      {
        "value": "calendar_free",
        "description": "When they are free or busy on their own calendar."
      }
    ],
    "thresholds": {}
  }
}
---
Which one read, if any, does the user's latest message need first, before it can be answered?
