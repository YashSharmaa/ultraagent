---
{
  "id": "tool/github-create-issue",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/github.ts",
    "person": "founders"
  },
  "promise": [
    "Asks first."
  ],
  "tool": {
    "parameters": {
      "repository": "owner/name."
    }
  }
}
---
Open a GitHub issue with the title and words they agreed. Asks first.
