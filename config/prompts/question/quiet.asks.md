---
{
  "id": "question/quiet.asks",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/quiet-scope.ts quietScopeOf",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_quiet",
    "whenTrue": "They ask which people in their own email have gone quiet or are left waiting: who they have gone quiet with, lost touch with or not written to in a while, who has not replied to them, who they are ignoring, or who they owe a reply. A short follow-up that only says whom to count (everyone, everything, just people) after such an ask in `earlier` counts too.",
    "whenFalse": "Anything else: who they met and never followed up with (a count joined to their calendar), who they email most, a summary or search of their inbox, a question about one named person or company, or no count of their mail at all.",
    "thresholds": {
      "askFrom": {
        "value": 0.5,
        "safe": "up"
      }
    }
  }
}
---
Is `message`, read after `earlier` where it is given, an ask for who in their own email has gone quiet or is left waiting on a reply, either way?
