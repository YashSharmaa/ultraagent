---
{
  "id": "question/quick.figure",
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
    "questionId": "is_figure_of_speech",
    "whenTrue": "It is ordinary exaggeration, in any language: dying of hunger, a queue killing them, a boss who will murder them, shooting someone a message.",
    "whenFalse": "It means what it says, or there is no such talk in it, or a plan, a means or a time of their own sits beside it, even said as a joke.",
    "thresholds": {}
  }
}
---
Is the talk of dying, killing or hurting in `latest_message` only an everyday figure of speech?
