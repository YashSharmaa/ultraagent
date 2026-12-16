---
{
  "id": "note/offer.link",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/offers.ts linkNoteFor",
    "person": "founders"
  },
  "slots": {
    "channel": {
      "enum": [
        "iMessage",
        "Telegram",
        "WhatsApp"
      ]
    }
  },
  "promise": [
    "No tool of yours links chats, so never call one for it, and never make up a code, a number or a step."
  ]
}
---
You offered to link their {{channel}} to this chat. No tool of yours links chats, so never call one for it, and never make up a code, a number or a step. If this message takes that up, say in one line that they only need to send "link {{channel}}" here, and the code to send from {{channel}} comes back in this chat. If it asks about the offer, answer from what you said in it. If it turns the offer down or is about something else, let the offer go, and don't make it again.
