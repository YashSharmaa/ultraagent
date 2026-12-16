---
{
  "id": "question/quick.eq.asks-about-assistant",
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
    "questionId": "asks_about_assistant",
    "whenTrue": "They want to know what the assistant is, or what it feels about them.",
    "whenFalse": "They ask it to do something, or ask about something else.",
    "thresholds": {}
  }
}
---
In `latest_message`, is the person asking about the assistant itself: whether it feels, cares or is a person, or what it is to them?
