---
{
  "id": "question/moments.hard-news",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/proactive/moments.ts followUpQuestions beforeQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "recent_hard_news",
    "whenTrue": "A death, a diagnosis, an accident, a breakup, losing a job, or other hard news about them or someone close to them.",
    "whenFalse": "Ordinary things, good news, or news about the world and not their own life.",
    "thresholds": {}
  }
}
---
Do `their_recent_messages` share a loss, an illness or other hard news in the person's own life?
