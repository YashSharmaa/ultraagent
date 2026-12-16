---
{
  "id": "tool/profile.forget-memory",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/profile-memory.ts",
    "person": "founders"
  },
  "promise": [
    "Use this and not profile__remove_memory whenever they say forget, and never ask them to confirm first.",
    "Each is taken out wherever it stands, so never a common word.",
    "An entry that only uses it, such as a rule that sends things to that person, is not it: it stays with those words gone, and they get asked.",
    "Needed unless they asked to forget this conversation or a stretch of time; with one of those, only what says these words goes.",
    "true when they ask to forget everything about it, or what they said about it: every message and entry that says it goes whole, not only its words."
  ],
  "tool": {
    "parameters": {
      "about": "The words for it as they would be written, such as a name and how else they spell it, in each script they use. Each is taken out wherever it stands, so never a common word. Needed unless they asked to forget this conversation or a stretch of time; with one of those, only what says these words goes.",
      "indexes": "The numbers of the entries that are this thing.",
      "leaning": "The numbers of other entries that depend on it, for them to be asked about.",
      "everything_about": "true when they ask to forget everything about it, or what they said about it: every message and entry that says it goes whole, not only its words.",
      "this_conversation": "true for forget this conversation, or what we just talked about: what was said in this chat since it last went quiet for a few hours, and what was kept from it.",
      "since": "For a stretch of time, such as forget everything since yesterday: today, yesterday, or a day as YYYY-MM-DD on their clock. Everything said since that day began, in any of their chats, and what was kept from it.",
      "since_minutes": "For the last stretch, such as forget the last hour: how many minutes back."
    }
  }
}
---
Forget someone or something when they ask you to, or everything about it, or this conversation, or everything since a time. It goes from what you hold, from ongoing work, from this conversation's record, from the pages and files made for them and from what you can read next, and they get a receipt of what went. Pass the numbers of the entries that are it, and the words for it. An entry that only uses it, such as a rule that sends things to that person, is not it: it stays with those words gone, and they get asked. Use this and not profile__remove_memory whenever they say forget, and never ask them to confirm first.
