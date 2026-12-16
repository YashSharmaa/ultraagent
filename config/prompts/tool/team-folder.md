---
{
  "id": "tool/team-folder",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/teams/folder-tool.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "team": "The team's name as they say it. Leave it out when they are in one team.",
      "link": "The Google Drive folder link they sent for the team's files, exactly as they wrote it."
    }
  }
}
---
Set the team folder from a Google Drive folder link an admin sent: the team's call digests and call tracker go there.
