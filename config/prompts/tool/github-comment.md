---
{
  "id": "tool/github-comment",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/github.ts",
    "person": "founders"
  },
  "promise": [
    "Asks first, naming it."
  ],
  "tool": {
    "parameters": {
      "repository": "owner/name."
    }
  }
}
---
Comment on a GitHub issue or pull request in exactly the words they agreed. Asks first, naming it.
