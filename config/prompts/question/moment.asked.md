---
{
  "id": "question/moment.asked",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/memory/moments.ts momentQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_check_in",
    "whenTrue": "Check in on me after, ask me how it went, message me after it, or a yes to the assistant's own offer to check in.",
    "whenFalse": "They only mention it, ask for help getting ready, or ask for a reminder before it.",
    "thresholds": {}
  }
}
---
In the person's newest message in `conversation`, do they ask the assistant to check in on them once the occasion is over, or say yes to the assistant's offer to?
