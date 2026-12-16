---
{
  "id": "question/quiet.whom",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/quiet-scope.ts quietScopeOf",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "quiet_whom",
    "options": [
      {
        "value": "in_touch",
        "description": "Their words say only people they have written to or been in touch with: people I've emailed, my contacts, only real people I talk to, just people."
      },
      {
        "value": "anyone",
        "description": "Their words say anyone who wrote to them, people who wrote first included, but no newsletters or automated mail: everyone, anyone at all, even people I never answered."
      },
      {
        "value": "everything",
        "description": "Their words say to include newsletters, sellers, lists or automated senders too: everything, including newsletters, all senders."
      },
      {
        "value": "not_said",
        "description": "Their words do not say whom to include, or it is unclear."
      }
    ],
    "thresholds": {
      "saidFrom": {
        "value": 0.7,
        "safe": "up"
      }
    }
  }
}
---
Whom do the words in `message`, read after `earlier` where it is given, say to include in the count?
