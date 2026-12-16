---
{
  "id": "question/schedules.asks-change",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/schedules.ts changeAsked",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_change",
    "whenTrue": "They ask to change its words, and `after` is that change: reworded, cut, part dropped, only part kept, or what they said it should say.",
    "whenFalse": "They ask to keep it or part of it, or not to change, drop or remove something. Or they ask for words other than `after`, ask a question, pass on what a page, a note or someone else says, ask whether something is right, or ask for something else, such as doing something for them or another reminder.",
    "thresholds": {
      "asksFrom": {
        "value": 0.85,
        "safe": "up"
      }
    }
  }
}
---
In `message`, does the person themselves ask for their reminder or routine, which says `before`, to be changed so it says `after`, in any words, language or script?
