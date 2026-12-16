---
{
  "id": "question/follow-up.told",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/proactive/moments.ts followUpQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "already_told",
    "whenTrue": "They said how it went, good or bad, or that it was cancelled, moved or did not happen.",
    "whenFalse": "Their messages since are about other things, or do not say how it went.",
    "thresholds": {}
  }
}
---
In `their_messages_since`, has the person already said how `occasion` went, or that it was cancelled or moved?
