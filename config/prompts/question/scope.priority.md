---
{
  "id": "question/scope.priority",
  "kind": "question",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/research/scope.ts whatToAsk",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_priority",
    "whenTrue": "They ask you to choose or recommend one of the options on several of the items in `plan`, and say nothing of which matters most to them or how to weigh them.",
    "whenFalse": "Their message says what matters most to them, such as the cheapest, the most private or a must-have; asks about one thing only; asks only for the facts or a table and leaves the choice to them; says to weigh the items equally; or leaves the weighing to you.",
    "thresholds": {
      "askFrom": {
        "value": 0.6,
        "safe": "up"
      }
    }
  }
}
---
Does their message in `message` leave open which of the items in `plan` matters most to them, where that is needed to choose for them?
