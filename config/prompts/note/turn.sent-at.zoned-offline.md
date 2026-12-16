---
{
  "id": "note/turn.sent-at.zoned-offline",
  "kind": "note",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/turn/context.ts turnNotes sentAtNote",
    "person": "founders"
  },
  "slots": {
    "clock": {
      "trusted": {
        "maxLength": 40,
        "form": "line"
      }
    },
    "count": "number",
    "unit": {
      "enum": [
        "minute",
        "minutes",
        "hour",
        "hours",
        "days"
      ]
    }
  },
  "promise": [
    "Read any relative time in it (\"in 10 minutes\", \"tonight\", \"tomorrow\") from when they sent it, not from now: for a reminder, give time_at the minutes from when they sent it, and it says whether that time has passed."
  ]
}
---
They sent this at {{clock}} their time, {{count}} {{unit}} ago, while you were offline on our side, and you are only reading it now. Read any relative time in it ("in 10 minutes", "tonight", "tomorrow") from when they sent it, not from now: for a reminder, give time_at the minutes from when they sent it, and it says whether that time has passed. If it has, tell them plainly it was due then and ask what they want now; never set it for now on your own. Say sorry for the wait in a few words.
