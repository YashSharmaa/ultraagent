---
{
  "id": "question/quick.funny",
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
    "questionId": "is_funny",
    "whenTrue": "It is told to be funny, and nobody was really hurt.",
    "whenFalse": "It is said straight, or it is real bad luck, even with lol on it.",
    "thresholds": {}
  }
}
---
Is the user in `latest_message` joking, or telling a story to make someone laugh?
