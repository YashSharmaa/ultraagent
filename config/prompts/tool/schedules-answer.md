---
{
  "id": "tool/schedules-answer",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/schedules.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
Resume a scheduled task that is waiting for input. During scheduled reporting, use existing conversation context when it clearly answers the request. During an interactive turn, pass the user's answer exactly as given.
