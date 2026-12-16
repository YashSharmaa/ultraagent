---
{
  "id": "message/answer.choice.saved",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/browser/handoff-choices.ts (choiceNote), their saved login for a site: the answer agent/lib/live/offer.ts gives a worker's take-over (answerWorker)",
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
outcome: use_saved_login. They chose their saved login for {{site}}: call list_vault, then fill_from_vault with the login for {{site}}, and go on. Nothing was handed over.
