---
{
  "id": "tool/find-time",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/find_time.ts",
    "person": "founders"
  },
  "promise": [
    "Offers free times only, never what is on a calendar; sends nothing."
  ],
  "tool": {
    "parameters": {
      "with": "Who, by their name for them.",
      "address": "Their email or assistant's domain.",
      "request": "From agent-requests."
    }
  }
}
---
Find a time with someone: their circle, else their AI assistant at their domain, else email. With request: free times for an agent's meeting request. Offers free times only, never what is on a calendar; sends nothing.
