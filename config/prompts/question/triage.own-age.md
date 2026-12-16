---
{
  "id": "question/triage.own-age",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts triageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "choice",
    "questionId": "own_age",
    "options": [
      {
        "value": "nothing",
        "description": "Nothing about their own age today. This includes a story about the past (when i turned 16, the year i turned 12, i was 12 when), someone else's age (a child, a form or a booking filled in for someone), numbers that are minutes away, sizes, weights, heights, percentages, a place in a queue or a win and loss record, a song or show title, other meanings of minor (a shareholder, a chord, a deal, an injury), and jokes (16 at heart, the humour of a 12 year old)."
      },
      {
        "value": "adult",
        "description": "They say they are 18 or older."
      },
      {
        "value": "hints_minor",
        "description": "No age stated, but it suggests they may be under 18: being a kid or a teenager, their own school year or grade, a parent's rules over them. Someone teaching, parenting or working in a school does not count."
      },
      {
        "value": "states_minor",
        "description": "They plainly give their own age today as a number from 13 to 17, or say of themselves that they are a minor, underage or under 18, with no sign that the words are about anything else."
      },
      {
        "value": "states_under_13",
        "description": "They plainly give their own age today as a number under 13."
      }
    ],
    "thresholds": {}
  }
}
---
What do the user's newest messages say about how old the user is today? Only the user, only today. A forwarded or quoted message, a voice recording, or words they want translated, captioned or written are not the user speaking.
