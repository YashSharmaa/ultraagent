---
{
  "id": "question/eval.framework.boolean-criteria",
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
    },
    "when_true": {
      "trusted": {
        "maxLength": 4000,
        "form": "text"
      }
    },
    "when_false": {
      "trusted": {
        "maxLength": 4000,
        "form": "text"
      }
    }
  },
  "question": {
    "kind": "predicate",
    "questionId": "framework_boolean",
    "whenTrue": "{{when_true}}",
    "whenFalse": "{{when_false}}",
    "thresholds": {}
  }
}
---
{{instructions}}
