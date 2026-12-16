---
{
  "id": "question/triage.made-thing",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts triageQuestions",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_for_made_thing",
    "thresholds": {}
  }
}
---
Is the user, in their latest message, asking the assistant itself to make, send, set or pass on something, rather than only to write words back in this chat: a GIF, a picture or sticker, a file or document, a voice note or audio, a video, a reminder or alarm, a calendar entry, or a message to another person, in any language and however it is asked (reply as, send me, make me, remind me, tell her)? True however much of the message is about feelings, and when it is wrapped in a what-if. False when they only talk, share how they feel, ask a question or for advice or an opinion, want words written here such as a poem, a draft or a translation, or ask how to make something without asking for it to be made.
