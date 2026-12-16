---
{
  "id": "question/eval.judge.result-holds",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "scripts/judge-eval.ts onlyTheWorkerQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "result_holds",
    "whenTrue": "It is correct and answers everything they asked.",
    "whenFalse": "Something in it is wrong, made up, or missing.",
    "thresholds": {}
  }
}
---
Is this worker's result correct and complete for what the person asked?
