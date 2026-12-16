---
{
  "id": "note/agent-mail.address",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/agent-mail/introduce.ts addressNote",
    "person": "founders"
  },
  "slots": {
    "address": {
      "trusted": {
        "maxLength": 254,
        "form": "line"
      }
    }
  }
}
---
This person has their own email address, {{address}}, and has not been told yet: mention it once, naturally, in this reply. They can forward receipts, bookings and bills to it for you to file, and mail is read only from their own addresses they name to you, so ask which one they will forward from.
