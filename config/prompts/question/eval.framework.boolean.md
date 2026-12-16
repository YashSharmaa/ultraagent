---
{
  "id": "question/eval.framework.boolean",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "evals/judge-model.ts asQuestion",
    "person": "founders"
  },
  "slots": {
    "instructions": {
      "trusted": {
        "maxLength": 20000,
        "form": "text"
      }
    }
  },
  "question": {
    "kind": "predicate",
    "questionId": "framework_boolean",
    "thresholds": {}
  }
}
---
{{instructions}}
