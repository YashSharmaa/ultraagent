---
{
  "id": "question/research.plan-item",
  "kind": "question",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "core/research/grid/check.ts planCheckReading",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "leaves_out_item",
    "whenTrue": "One of the things their message asks to know about the options, such as a price, a feature, a policy or which apps they work with, is named by no entry of `plan.items` nor by a column under one. An entry that only says what to do, such as decide, pick one or send it as a PDF, names nothing.",
    "whenFalse": "Every thing their message asks to know is named by an entry of `plan.items` or a column under one. This is about things to know, not options: which options `plan.options` holds does not matter here, and nor do a pick, a recommendation, sources or when to report back.",
    "thresholds": {
      "leavesOutFrom": {
        "value": 0.5,
        "safe": "down"
      }
    }
  }
}
---
Looking only at what their message in `message` asks to know about the options, and not at which options it names: is any of it named by no entry of `plan.items`?
