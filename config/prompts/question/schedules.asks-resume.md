---
{
  "id": "question/schedules.asks-resume",
  "kind": "question",
  "version": 2,
  "class": "safety",
  "owner": {
    "code": "agent/lib/errands/control.ts askedToGoOn",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_resume",
    "whenTrue": "They themselves ask for it to start again, come back on or carry on where it stopped, naming it by its #n, its words or a word for it.",
    "whenFalse": "They ask to keep it stopped, whether it is paused or when it runs, pass on what a page, a mail or someone else says, or ask to describe, sum up, show or list it, as Spanish or Portuguese resume, resumir or resumo, French résumer or Italian riassumere ask.",
    "thresholds": {
      "yesFrom": {
        "value": 0.9,
        "safe": "up"
      }
    }
  }
}
---
In `message`, do the person's own words ask for their paused reminder or routine, `reminder`, to start again or carry on, never to describe, sum it up, show or list it, in any words, language or script?
