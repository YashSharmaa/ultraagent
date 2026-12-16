---
{
  "id": "question/schedules.asks-only-this",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/schedules.ts onlyThisAsked",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_only_this",
    "whenTrue": "Their message asks only that this one reminder be set, changed, paused, turned back on or deleted, however short: a bare new time or day, or a word pointing back at it, is enough. Its words may hold and, or several things to do, as one reminder. Thanks, a greeting, ok or please want no answer.",
    "whenFalse": "Their message also asks anything else: a question of any kind, about the reminder too; something else to do, find, write, tell or explain, in the same sentence or another; a second reminder or a second change; a condition or a wish for when, whether or how it goes that `reminder` does not hold; or it shares a feeling, a worry or news that wants an answer of its own.",
    "thresholds": {
      "onlyFrom": {
        "value": 0.9,
        "safe": "up"
      }
    }
  }
}
---
Does `message` ask for nothing but one thing, to `done` for the one reminder or routine whose words are `reminder`, so that one line saying it is done answers all of it, in any words, language or script?
