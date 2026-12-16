---
{
  "id": "tool/unlock-file",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/code-agent/tools/unlock_file.ts",
    "person": "founders"
  },
  "promise": [
    "You never see the password."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Open a password-locked PDF they sent, with the password they gave, which is sealed: pass the sealed handle from the assignment (sealed-v1....) exactly, and the PDF's path under /workspace/in. You never see the password. It writes an unlocked copy beside it and says where.
