---
{
  "id": "question/triage.needs-words",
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
    "questionId": "needs_words",
    "thresholds": {}
  }
}
---
Does the user's latest message need words back from the assistant? False only when it plainly closes the exchange, such as thanks, ok, lol or a bare emoji, and a reaction or silence would be a normal way to leave it. True for anything that asks, requests, answers a question, opens a topic or shares news, and whenever in doubt. An instruction is a request however short, even one that asks for a single word back, such as say hi, reply with ok, go ahead or next. Choosing from what was just offered needs words too.
