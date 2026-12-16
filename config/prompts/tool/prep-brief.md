---
{
  "id": "tool/prep-brief",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/monitors.ts",
    "person": "founders"
  },
  "promise": [],
  "tool": {
    "parameters": {
      "eventId": "The meeting's id, from a list of their Google Calendar's events, when known.",
      "at": "Or its start time today where they are, 'HH:MM' ('my 2pm' is 14:00). Left out with no id: their next meeting with other people."
    }
  }
}
---
Prep them for a meeting ('prep me for my 2pm', 'who am I meeting next?'): one brief that fits a phone's screen, sent to them by this tool, with who's coming, the last email with each, the CRM's deal and note where they have one, a news item about the company, and what's open with them. It says what it couldn't find. After it, say nothing more about the meeting unless they ask.
