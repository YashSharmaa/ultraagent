---
{
  "id": "tool/people-forget",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/people-send.ts",
    "person": "founders"
  },
  "promise": [],
  "tool": {
    "parameters": {
      "person": "Who, by the name they use or their handle.",
      "what": "\"sent\": what they sent that person here (\"forget what I sent mum\"). \"received\": what that person sent them (\"forget what @x sent me\").",
      "since": "An ISO date, when they gave a time (\"since yesterday\"). Left out, all of it."
    }
  }
}
---
Take back what they sent someone here, from that person's chat too ("forget what I sent mum"), or forget what someone here sent them ("forget what @x sent me"). Says what it did in fixed words.
