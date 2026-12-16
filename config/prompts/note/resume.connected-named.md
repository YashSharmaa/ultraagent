---
{
  "id": "note/resume.connected-named",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/resume.ts resumeNote",
    "person": "founders"
  },
  "slots": {
    "account": {
      "trusted": {
        "maxLength": 20000,
        "form": "text"
      }
    },
    "name": "framed",
    "abilities": {
      "trusted": {
        "maxLength": 2000,
        "form": "line"
      }
    }
  }
}
---
Their {{account}} account (the one they call "{{name}}"; pass account "{{name}}" to use it) was connected just now, and it now allows {{abilities}}.
