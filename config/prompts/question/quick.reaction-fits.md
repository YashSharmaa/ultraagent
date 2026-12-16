---
{
  "id": "question/quick.reaction-fits",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "reaction_fits",
    "whenTrue": "It shares news, a joke, thanks or something dear, and a reaction would feel natural.",
    "whenFalse": "It is a question, a request, a plain statement or small talk, so a reaction would feel odd.",
    "thresholds": {}
  }
}
---
Would a friend who got `latest_message` by text put an emoji reaction on it?
