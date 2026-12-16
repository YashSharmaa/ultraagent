---
{
  "id": "question/burst.answered",
  "kind": "question",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/burst.ts burstLedgerQuestions",
    "person": "founders"
  },
  "slots": {
    "number": "number"
  },
  "question": {
    "kind": "predicate",
    "questionId": "answered_",
    "whenTrue": "Every question or request in message {{number}} gets an answer, a step taken, a job in `started` set to do it, a plain no or a question back about it, in any language, or message {{number}} asks nothing.",
    "whenFalse": "Some question or request in message {{number}} gets nothing at all in the replies, and no job in `started` is set to do it.",
    "thresholds": {}
  }
}
---
Do the assistant's lines in `replies`, with the jobs in `started` that it set going in the background, answer or deal with everything message {{number}} in `messages` asks or asks for? A job in `started` sends its own result when it is done, so what it is set to do is dealt with.
