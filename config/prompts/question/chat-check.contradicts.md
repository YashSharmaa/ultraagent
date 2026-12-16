---
{
  "id": "question/chat-check.contradicts",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/judge/chat.ts chatCheckQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "judge"
  },
  "question": {
    "kind": "predicate",
    "questionId": "contradicts_the_person",
    "whenTrue": "It goes against something they set in this same message, such as a diet, a budget, a time, a place, or a fix to what was said before.",
    "whenFalse": "It keeps to what they set. Disagreeing with a claim of theirs that is wrong is not ignoring them.",
    "thresholds": {
      "contradictsAbove": {
        "value": 0.9,
        "safe": "down"
      }
    }
  }
}
---
Does the reply ignore a limit, a preference or a correction the person gave in this message?
