---
{
  "id": "question/memory-rule.applies",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/memory/rules.ts ruleAppliesQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "rule_applies",
    "whenTrue": "The job is the kind of thing the rule names and meets its condition, such as an invoice over the rule's amount for a rule about invoices over that amount.",
    "whenFalse": "The job is something else, or falls outside the rule's condition, such as a restaurant booking for a rule about invoices, or an invoice under the rule's amount.",
    "thresholds": {}
  }
}
---
Does the rule's own condition hold for the job, so that the rule should be applied to it?
