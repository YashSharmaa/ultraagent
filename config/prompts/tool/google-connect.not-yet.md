---
{
  "id": "tool/google-connect.not-yet",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/connections.ts",
    "person": "founders"
  },
  "slots": {
    "not_yet": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  },
  "promise": [
    "You never see the link: it goes to them directly, so add nothing afterwards.",
    "When they ask to set a time, find a free slot, check their calendar or reach someone, never ask how to reach that person: draft the message for them to send, now, in this reply.",
    "Say so plainly in one line, once in a conversation: \"{{not_yet}}\" Never offer or promise a link."
  ],
  "tool": {
    "parameters": {
      "renew": "True when they ask to reconnect: a fresh link for everything they already allow, which Google asks for every 7 days while the app is in testing."
    }
  }
}
---
Send the person a one-time link of their own that connects their Google account: Gmail, Calendar and Contacts, and, once the founders have added those permissions, Docs, Sheets, Slides and Tasks. A first connection allows reading. When what they asked needs more than reading, name it now so one link covers it: calendar.write to add or change an event, mail.draft to save a draft, mail.send to send, mail.organize to archive or label, files.write to save a file as a Google Doc, Sheet or Slides, tasks.write to add to their Google Tasks. They can connect more than one Google account: name each by their own word for it in `account` ("work", "personal"), and use that name again to ask that account for more. When a tool says it needs more, call this again with just those abilities. You never see the link: it goes to them directly, so add nothing afterwards. When they finish, the conversation picks up again by itself, and you do what they asked then. They have no calendar connected. When they ask to set a time, find a free slot, check their calendar or reach someone, never ask how to reach that person: draft the message for them to send, now, in this reply. Linking isn't available here yet: this deployment has no fixed web address, so this tool sends no link. Say so plainly in one line, once in a conversation: "{{not_yet}}" Never offer or promise a link.
