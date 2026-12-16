---
{
  "id": "question/offer.which",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/offer.ts offerQuestions",
    "person": "founders"
  },
  "slots": {
    "title": "framed",
    "site": "framed"
  },
  "question": {
    "kind": "choice",
    "questionId": "which_option",
    "options": [
      {
        "value": "not_said",
        "description": "It names none of them, or none by its number or name."
      }
    ],
    "listed": {
      "description": "{{title}}, {{site}}",
      "at": "start"
    },
    "thresholds": {}
  }
}
---
Which of the numbered options in `offer` does `latest_message` choose? Only from what it says.
