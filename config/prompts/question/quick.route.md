---
{
  "id": "question/quick.route",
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
    "kind": "choice",
    "questionId": "route_choice",
    "options": [
      {
        "value": "general_knowledge",
        "description": "Talk, advice, writing, translation, or a fact that stays true, answered from general knowledge and the conversation alone. Not for anything that changes from day to day, or anything held in the user's own accounts."
      },
      {
        "value": "quick_lookup_or_small_action",
        "description": "One or two quick steps: looking up something current, reading a link, checking or adding to the user's calendar, email, reminders or saved notes, or sending a short message. Not for operating a website, or comparing many options."
      },
      {
        "value": "many_steps",
        "description": "Real work that takes minutes: operating a website, booking, buying, cancelling, filling a form, comparing many options, or several steps in a row. Not for a single lookup, or setting one reminder."
      }
    ],
    "thresholds": {}
  }
}
---
What does doing what the user wants in `latest_message` take? Read `earlier_messages` for what it refers to, if there are any.
