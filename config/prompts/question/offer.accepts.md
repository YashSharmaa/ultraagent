---
{
  "id": "question/offer.accepts",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/offer.ts offerQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "takes_up_offer",
    "options": [
      {
        "value": "accepts",
        "description": "Says yes to it as offered: yes, sure, ok, go ahead, do it, please, haan, sí, vas-y, or anything else that agrees."
      },
      {
        "value": "picks_another",
        "description": "Says yes, but for another of the numbered options in `offer`."
      },
      {
        "value": "accepts_with_a_change",
        "description": "Says yes but changes something else: a size, a colour, a date, a store, a budget or a detail."
      },
      {
        "value": "something_else",
        "description": "Says no or not now, asks a question about it, or talks about something else."
      }
    ],
    "thresholds": {}
  }
}
---
The assistant's last message offered what is in `offer`. What does the person's reply in `latest_message` do with that offer, in whatever language or wording?
