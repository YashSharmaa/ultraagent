---
{
  "id": "message/worker.accounts",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/control.ts (workerContextOf), after a worker's job in its first message: which of their accounts holds what (OWN8)",
    "person": "founders"
  },
  "slots": {
    "mail": {
      "enum": [
        "Gmail",
        "Outlook",
        "Gmail and Outlook",
        "nothing they connected"
      ]
    },
    "calendar": {
      "enum": [
        "Google Calendar",
        "Outlook calendar",
        "Google Calendar and Outlook calendar",
        "nothing they connected"
      ]
    },
    "contacts": {
      "enum": [
        "Google Contacts",
        "nothing they connected"
      ]
    },
    "files": {
      "enum": [
        "Google Drive",
        "OneDrive",
        "Google Drive and OneDrive",
        "nothing they connected"
      ]
    }
  },
  "promise": [
    "never name or offer an account they do not have",
    "read each one the job needs"
  ]
}
---
Their accounts, as they connected them: their mail is on {{mail}} and their calendar on {{calendar}}; their contacts are on {{contacts}} and their files on {{files}}. Read, offer and act through these alone: never name or offer an account they do not have. Where two hold one kind, read each one the job needs, and offer through the one the answer came from.
