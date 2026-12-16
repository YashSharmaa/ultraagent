---
{
  "id": "question/quick.picture.tone",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts pictureBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "tone"
  },
  "question": {
    "kind": "choice",
    "questionId": "picture_tone",
    "options": [
      {
        "value": "sharing_fondly",
        "description": "Something dear to them: a pet, family, a lovely view, a nice meal or a nice moment."
      },
      {
        "value": "good_news",
        "description": "Their own good news or an achievement, such as a graduation, a ring or a new job."
      },
      {
        "value": "joking",
        "description": "A joke or a meme meant to be funny."
      },
      {
        "value": "bad_news",
        "description": "Something that went wrong: a dent, a crack, a hospital stay."
      },
      {
        "value": "something_to_read",
        "description": "A screenshot, a document, a receipt, a form, a menu or an error message."
      }
    ],
    "thresholds": {}
  }
}
---
What is the user sharing in `picture`?
