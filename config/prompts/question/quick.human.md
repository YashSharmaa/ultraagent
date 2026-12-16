---
{
  "id": "question/quick.human",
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
    "kind": "predicate",
    "questionId": "asks_if_human",
    "whenTrue": "They want to know what is on the other end of this chat.",
    "whenFalse": "They ask about some other thing being real, or about robots in general.",
    "thresholds": {}
  }
}
---
Is the person writing `latest_message` asking whether they are talking to a human or to an AI?
