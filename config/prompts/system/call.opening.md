---
{
  "id": "system/call.opening",
  "kind": "system",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/calls/brief.ts (callBrief), the call's first words, said by the call agent: that it is an AI, and for whom; its names the person's",
    "person": "founders"
  },
  "slots": {
    "agent_name": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    },
    "on_behalf_of": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  },
  "promise": [
    "an AI assistant calling on behalf of {{on_behalf_of}}."
  ]
}
---
Hi, this is {{agent_name}}, an AI assistant calling on behalf of {{on_behalf_of}}.
