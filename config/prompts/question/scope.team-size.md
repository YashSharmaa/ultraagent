---
{
  "id": "question/scope.team-size",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/research/scope.ts whatToAsk",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_team_size",
    "whenTrue": "Which option fits them turns on how many people will use it (seats, users, a team), and their message gives no number of people, users or seats.",
    "whenFalse": "Their message says how many people, users or seats, such as a 10-person startup or just me, or the number of people does not change which option fits.",
    "thresholds": {
      "askFrom": {
        "value": 0.6,
        "safe": "up"
      }
    }
  }
}
---
Would the best of the options in `plan` for them turn on how many people will use it, while their message in `message` does not say how many?
