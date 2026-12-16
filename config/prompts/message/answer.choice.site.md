---
{
  "id": "message/answer.choice.site",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/browser/handoff-choices.ts (choiceNote), a step they will do on the site themselves: the answer agent/lib/live/offer.ts gives a worker's take-over (answerWorker)",
    "person": "founders"
  },
  "slots": {
    "site": {
      "framed": [
        "record"
      ]
    }
  }
}
---
outcome: sent_site. They chose to do this on {{site}} themselves, and its link went to them. Report that this step is theirs on {{site}}, and stop. Nothing was handed over.
