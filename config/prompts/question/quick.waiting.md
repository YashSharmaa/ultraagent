---
{
  "id": "question/quick.waiting",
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
    "kind": "predicate",
    "questionId": "waiting_for_reply",
    "whenTrue": "They asked something, asked for something, answered a question, opened a topic or shared news.",
    "whenFalse": "They only closed the exchange, such as saying thanks, ok or a laugh, and nothing is left to answer.",
    "thresholds": {}
  }
}
---
Is the user waiting for the assistant to write something back to `latest_message`?
