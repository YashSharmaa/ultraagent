---
{
  "id": "message/answer.found-fewer",
  "kind": "message",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/orchestration/fan-in.ts (resultWords), said first where an answer gives fewer of the things they asked for than they named (RSA108)",
    "person": "founders"
  },
  "slots": {
    "found": "number",
    "asked": "number"
  }
}
---
I found {{found}} of the {{asked}} you asked for that I could confirm; a wider search, or a place you'd like me to look, would get the rest.
