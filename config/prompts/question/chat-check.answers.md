---
{
  "id": "question/chat-check.answers",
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
    "questionId": "answers_what_was_asked",
    "whenTrue": "It answers the question, does what was asked, or responds sensibly to what they said, even if briefly.",
    "whenFalse": "It talks about something else, or leaves what they plainly asked unanswered.",
    "thresholds": {
      "answersBelow": {
        "value": 0.08,
        "safe": "up"
      }
    }
  }
}
---
Does the reply respond to what the person's message asked or said?
