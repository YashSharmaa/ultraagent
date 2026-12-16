---
{
  "id": "question/research.plan-option",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/research/grid/check.ts planCheckReading",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "leaves_out_option",
    "whenTrue": "Their message in `message` asks to compare or choose between an option, such as a product, service, plan or provider, that `plan.options` does not hold.",
    "whenFalse": "Every option their message asks to compare is in `plan.options`, even where it is written there another way, such as with .ai after its name.",
    "thresholds": {
      "leavesOutFrom": {
        "value": 0.5,
        "safe": "down"
      }
    }
  }
}
---
Does their message in `message` ask to compare an option that `plan.options` leaves out?
