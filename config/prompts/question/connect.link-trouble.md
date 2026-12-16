---
{
  "id": "question/connect.link-trouble",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts connectWordsQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "says_connect_link_trouble",
    "whenTrue": "They say, in any language, that the link doesn't work, didn't open or has expired, ask for it again or for a new one, or say the sign-in page failed, couldn't sign them in or couldn't authenticate.",
    "whenFalse": "They say they finished or connected it, ask for something else, or talk about something unrelated.",
    "thresholds": {}
  }
}
---
Does `message` say the link in `link`, or the sign-in it opened, is not working, or ask for that link again?
