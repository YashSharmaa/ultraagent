---
{
  "id": "tool/personal-info.update",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/memory/personal_info.ts",
    "person": "founders"
  },
  "promise": [
    "This tool cannot read Personal Info; recalled values are already present in context.",
    "Never store credentials, payment details, tokens, or one-time codes."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Update model-readable Personal Info after the user explicitly states or corrects reusable form information. This tool cannot read Personal Info; recalled values are already present in context. Pass null to remove a field. Never store credentials, payment details, tokens, or one-time codes.
