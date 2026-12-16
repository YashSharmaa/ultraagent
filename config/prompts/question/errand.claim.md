---
{
  "id": "question/errand.claim",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/monitors/resolution.ts errandClaimQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "errand_claim",
    "options": [
      {
        "value": "yes",
        "description": "It answers the question with a yes."
      },
      {
        "value": "no",
        "description": "It answers the question with a no."
      },
      {
        "value": "depends",
        "description": "It says the answer depends on something: a condition, a case, a kind of ticket."
      },
      {
        "value": "unclear",
        "description": "It does not answer the question: it says something else, asks for something, or refuses."
      }
    ],
    "thresholds": {}
  }
}
---
The person emailed someone to ask the question in `question`. The reply's gist is in `reply`. What does the reply say to that question?
