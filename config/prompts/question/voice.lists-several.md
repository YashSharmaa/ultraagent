---
{
  "id": "question/voice.lists-several",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts voiceListQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "voice_lists_several_things",
    "whenTrue": "Several to-dos in one breath, in any language: call someone, pay something, remind me, book something.",
    "whenFalse": "One request, a question, a story, or one task with its details.",
    "thresholds": {}
  }
}
---
Does `heard`, the transcript of the user's voice note, list two or more separate things the user wants done, each a task of its own?
