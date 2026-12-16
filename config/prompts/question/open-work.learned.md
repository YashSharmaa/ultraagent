---
{
  "id": "question/open-work.learned",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts openWorkQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "how_they_like_it",
    "options": [
      {
        "value": "nothing",
        "description": "No such request, or only once."
      },
      {
        "value": "decides",
        "description": "At least twice they told it to just pick or decide for them."
      },
      {
        "value": "compares",
        "description": "At least twice they asked to see the options."
      },
      {
        "value": "brief",
        "description": "At least twice they asked for shorter answers."
      },
      {
        "value": "detailed",
        "description": "At least twice they asked for more detail."
      }
    ],
    "thresholds": {}
  }
}
---
In their own messages in `conversation`, did the person at least twice tell the assistant how they like it to work?
