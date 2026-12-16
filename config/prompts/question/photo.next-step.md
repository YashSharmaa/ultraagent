---
{
  "id": "question/photo.next-step",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts photoIntentQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "photo_has_next_step",
    "whenTrue": "It shows something to act on: an amount, a date, a person's details, a conversation to answer or a thing to buy.",
    "whenFalse": "It is simply shared: a pet, a view, food, a selfie, a meme or a nice moment.",
    "thresholds": {}
  }
}
---
Would the user want to do something about `picture`: pay it, be reminded, add it to a calendar, keep a contact, reply to someone or find something?
