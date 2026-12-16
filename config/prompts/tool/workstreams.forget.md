---
{
  "id": "tool/workstreams.forget",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/memory/workstreams.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
Forget a workstream when the user asks. Read it first and pass its current revision. Erases saved content and source references; existing conversation history is unchanged. Does not cancel any running job or schedule.
