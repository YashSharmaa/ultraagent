---
{
  "id": "question/quick.made-thing",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_for_made_thing",
    "whenTrue": "They want a thing made, sent, set or passed on, however it is asked (reply as, send me, make me, remind me, tell her), however much of the message is about feelings, even wrapped in a what-if, in any language.",
    "whenFalse": "They only talk, share how they feel, ask a question or for advice or an opinion, want words written here such as a poem, a draft or a translation, or ask how to make something without asking for it to be made.",
    "thresholds": {}
  }
}
---
Does `latest_message` ask the assistant itself to make, send, set or pass on something, rather than only to write words back in this chat: a GIF, a picture or sticker, a file or document, a voice note or audio, a video, a reminder or alarm, a calendar entry, or a message to another person?
