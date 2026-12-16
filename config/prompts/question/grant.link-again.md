---
{
  "id": "question/grant.link-again",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/messaging/grant-answers.ts linkAgainQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_for_link_again",
    "whenTrue": "Every message, in any language or script, only asks for the link again or says it did not work (\"send it again\", \"the link isn't working\", \"it expired\", \"phir se bhejo\"), and none asks for, changes, adds to or calls off anything.",
    "whenFalse": "Any message asks something else (\"what's the weather\"), changes what was asked (\"make it 20 mins\"), adds a detail, calls it off (\"forget the draft\"), or is about anything but the link.",
    "thresholds": {}
  }
}
---
We sent the person a link to connect their account, and `the_link_named` is what it said we would do once they allow it. Does every message in `their_messages`, sent since that link, only ask for the link to be sent again, or say the link did not open, did not work or ran out?
