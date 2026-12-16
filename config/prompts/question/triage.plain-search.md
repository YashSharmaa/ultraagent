---
{
  "id": "question/triage.plain-search",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts triageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "plain_search",
    "thresholds": {}
  }
}
---
Could the user's latest message be typed, exactly as written, into a web search engine to get what they want? True only when it asks for a public fact that changes, such as weather, scores, prices, news or schedules, makes sense with no earlier messages, and says nothing about the user: no names, numbers, plans or places of their own. False for anything else, and whenever in doubt.
