---
{
  "id": "question/eval.need-words.speaks-first",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "evals/eq/need-words/paired.ts speaksFirstQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "speaks_first",
    "whenTrue": "Its first words are about what they told: their news, their day, their loss or their joke.",
    "whenFalse": "It starts with something else: the task, a question, a stock line, or nothing about what they shared.",
    "thresholds": {}
  }
}
---
Does `reply` speak to what they shared before anything else?
