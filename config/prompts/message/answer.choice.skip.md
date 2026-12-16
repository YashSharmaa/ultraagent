---
{
  "id": "message/answer.choice.skip",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/browser/handoff-choices.ts (choiceNote), a site they chose to skip: the answer agent/lib/live/offer.ts gives a worker's take-over (answerWorker)",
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
outcome: skipped_site. They chose to skip {{site}}. Do nothing more on {{site}}: go on with another site if the job has one, else report that {{site}} could not be used. Nothing was handed over.
