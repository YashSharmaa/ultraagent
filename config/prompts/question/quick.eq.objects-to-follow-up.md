---
{
  "id": "question/quick.eq.objects-to-follow-up",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "eq"
  },
  "question": {
    "kind": "predicate",
    "questionId": "objects_to_follow_up",
    "whenTrue": "They push back on it, find it odd or intrusive, or ask how it knew.",
    "whenFalse": "They answer it, thank it, or talk about something else.",
    "thresholds": {}
  }
}
---
Does `latest_message` object to the assistant's last message in `earlier_messages`, or to being messaged about it?
