---
{
  "id": "question/fine-print.conflict",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/commerce/fine-print.ts conflictQuestion",
    "person": "founders"
  },
  "slots": {
    "where": {
      "enum": [
        "product",
        "checkout"
      ]
    },
    "page_quote": "framed",
    "policy_name": "framed",
    "policy_quote": "framed"
  },
  "question": {
    "kind": "predicate",
    "questionId": "pair_",
    "whenTrue": "They cannot both be true for one order: a different threshold, cost, fee, time limit or rule, or one promises what the other takes away.",
    "whenFalse": "Both can be true for the same order: they agree, or one only adds detail the other leaves out, or they are about different things.",
    "thresholds": {}
  }
}
---
Do these two statements from the same store contradict each other for the same order? The {{where}} page says: <statement>{{page_quote}}</statement> The store's {{policy_name}} says: <statement>{{policy_quote}}</statement>
