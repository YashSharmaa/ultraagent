---
{
  "id": "question/handoff.word",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/browser/handoff.ts handoffWordQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "handoff_word",
    "options": [
      {
        "value": "done",
        "description": "They mean done, finished, your turn (heard as dumb, dun, don)."
      },
      {
        "value": "stop",
        "description": "They mean stop or cancel (heard as stuff, top, cancer)."
      },
      {
        "value": "neither",
        "description": "Anything else, or not sure."
      }
    ],
    "thresholds": {}
  }
}
---
A person has a browser open on their phone that they were handed. Read their chat message, which may be misheard dictation. Did they mean they are done and are handing the browser back, or that they want to stop, or something else?
