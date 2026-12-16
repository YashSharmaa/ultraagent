---
{
  "id": "question/feedback-asked",
  "kind": "question",
  "version": 1,
  "class": "tunable",
  "owner": { "code": "agent/lib/feedback/offer.ts askedToSend", "person": "founders" },
  "question": {
    "kind": "predicate",
    "questionId": "asks_to_send_feedback",
    "whenTrue": "They ask, in any language, to send feedback, a report, a complaint or a note about the assistant to the team, the developers or the people who make it, or to pass something on to them.",
    "whenFalse": "They only say something is not working, broken, wrong or still is, without asking to tell anyone; or they ask for something else, say thanks, or just chat.",
    "thresholds": { "yesFrom": { "value": 0.7, "safe": "up" } }
  }
}
---
Does `message` ask to send feedback or a note about this assistant to the people who make it?
