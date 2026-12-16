---
{
  "id": "question/feedback-about-us",
  "kind": "question",
  "version": 1,
  "class": "tunable",
  "owner": { "code": "agent/lib/feedback/notice.ts feedbackNoteFor", "person": "founders" },
  "question": {
    "kind": "predicate",
    "questionId": "says_assistant_not_working",
    "whenTrue": "They say, in any language, that the assistant or something it did for them is not working, broken, wrong, missing or frustrating: a reply, a reminder, their calendar or email as it showed them, a booking, a search, a page, something it forgot.",
    "whenFalse": "They talk about something else being broken in their own life or the world, such as their car, a website on its own, another app or a person, ask for something new, say thanks, or just chat.",
    "thresholds": { "yesFrom": { "value": 0.7, "safe": "up" } }
  }
}
---
Does `message` say that this assistant, or something it did for the person, is not working, broken, wrong or frustrating?
