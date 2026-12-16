---
{
  "id": "question/quiet.answer",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/quiet-scope.ts quietScopeOf",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "quiet_choice",
    "options": [
      {
        "value": "in_touch",
        "description": "The first choice in `choices`: only people they have written to."
      },
      {
        "value": "anyone",
        "description": "The second choice in `choices`: everyone who wrote to them."
      },
      {
        "value": "everything",
        "description": "The third choice in `choices`: newsletters and automated senders too."
      },
      {
        "value": "none",
        "description": "The reply picks none of the choices: it asks something, changes the subject or is unclear."
      }
    ],
    "thresholds": {
      "choiceFrom": {
        "value": 0.6,
        "safe": "up"
      }
    }
  }
}
---
They were asked `question` with the choices in `choices`. Which choice does their `reply` pick?
