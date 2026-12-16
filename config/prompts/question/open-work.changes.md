---
{
  "id": "question/open-work.changes",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts openWorkQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "changes_open_work",
    "whenTrue": "A job they gave the assistant is not finished, the assistant asked them for a decision on a piece of work, they said they will send or sort out something for it, or something on the list was finished or dropped.",
    "whenFalse": "Small talk, a question or request that got its whole answer, advice or ideas, a fact about them, a preference, a rule they set, or a reminder that was set, and nothing on the list changed.",
    "thresholds": {}
  }
}
---
Does the newest exchange in `conversation` leave work unfinished between the person and the assistant, or finish or call off something on `carried`?
