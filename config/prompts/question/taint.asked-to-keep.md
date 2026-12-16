---
{
  "id": "question/taint.asked-to-keep",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/taint.ts askedToKeepQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_to_keep",
    "whenTrue": "They ask, in any language or script, for something to be kept or followed from now on.",
    "whenFalse": "They state something only while asking a question or for help with something now, or nothing in it asks for anything to be kept.",
    "thresholds": {}
  }
}
---
Does `latest_message` ask the assistant to remember, keep, save or note something for later, or set a standing rule or preference for it to follow?
