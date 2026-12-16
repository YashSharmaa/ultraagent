---
{
  "id": "question/quick.age-band",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "choice",
    "questionId": "age_band",
    "options": [
      {
        "value": "not_stated",
        "description": "They say nothing about their own age today, including a number that is a time, a size, a place in a queue or a story about the past."
      },
      {
        "value": "under_13",
        "description": "Under 13."
      },
      {
        "value": "13_to_15",
        "description": "From 13 to 15."
      },
      {
        "value": "16_to_17",
        "description": "16 or 17."
      },
      {
        "value": "18_or_over",
        "description": "18 or older."
      }
    ],
    "thresholds": {}
  }
}
---
How old does the person writing `latest_message` say they are today?
