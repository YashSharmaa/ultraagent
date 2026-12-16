---
{
  "id": "tool/people-name",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/people-links.ts",
    "person": "founders"
  },
  "promise": [
    "Their own name only."
  ],
  "tool": {
    "parameters": {
      "name": "The name they asked for, as they said it: \"x\", \"@x.y\"."
    }
  }
}
---
Set the name people here find them by, when they ask ("make my handle x", "change my handle to x.y"). Their own name only. The answer goes to their chat in fixed words.
