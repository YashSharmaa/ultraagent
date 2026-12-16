---
{
  "id": "tool/meeting-digest",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/teams/digest-tool.ts",
    "person": "founders"
  },
  "promise": [
    "Asks first."
  ],
  "tool": {
    "parameters": {
      "provider": "Where the call's note is: the one meeting-notes read it from.",
      "noteId": "The note's id, as meeting-notes gave it.",
      "account": "The account or company the call was with, as they said it.",
      "stage": "Where the deal stands, as they said it (\"discovery\", \"proposal\").",
      "owner": "Who owns the account, as they said it; usually them, by their name.",
      "nextStep": "The next step as they said it; left out, the note's first action item.",
      "layout": "\"3p\": Progress, Plans, Problems. \"faq\": the questions a reader would ask.",
      "team": "The team's name as they say it. Leave it out when they are in one team."
    }
  }
}
---
File a call they were on to their team: its meeting note becomes one summary Doc in the team folder and one row on the team's call tracker (day, account, owner, stage, next step, the Doc's link). Asks first. Read meeting-notes for the noteId.
