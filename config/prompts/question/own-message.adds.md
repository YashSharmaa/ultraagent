---
{
  "id": "question/own-message.adds",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/judge/own-message.ts ownMessageQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "closing_words_add_what_they_need",
    "whenTrue": "Without the closing words the person would miss a failure, an answer, a caveat or a question.",
    "whenFalse": "The closing words only introduce, restate or point at the message already sent.",
    "thresholds": {
      "restatesBelow": {
        "value": 0.2,
        "safe": "down"
      }
    }
  }
}
---
Do the closing words tell the person something they need that the message already sent does not hold: something that failed or could not be done, an answer to what they asked, a caveat about something they asked for, or a question?
