---
{
  "id": "question/connect.says-finished",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts connectWordsQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "says_connect_finished",
    "whenTrue": "They say, in any language, that they connected it, signed in, finished or did it.",
    "whenFalse": "They ask for something else, such as their email, a reminder or a new task, or talk about something unrelated.",
    "thresholds": {}
  }
}
---
Does `message` say the person has done their part of connecting the account named in `link`?
