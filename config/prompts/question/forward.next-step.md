---
{
  "id": "question/forward.next-step",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts forwardQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "forward_has_next_step",
    "whenTrue": "It asks for money, an answer or an action, or has a date or a detail worth keeping.",
    "whenFalse": "It is only something to read, such as news or a joke, or it is a code.",
    "thresholds": {}
  }
}
---
Is there something the user will want to do about `forwarded`: pay, be reminded, put it in a calendar, reply, or keep a detail?
