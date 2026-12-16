---
{
  "id": "tool/split-bill",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/groups.ts",
    "person": "founders"
  },
  "promise": [
    "Whenever they ask who owes what or post a bill to split; never add or divide money yourself.",
    "Per person, skips (lines from 1 they did not have) or had (only what they had, quantity if only some: \"Papa only had the chicken and 2 naan\"); the others share the rest."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Whenever they ask who owes what or post a bill to split; never add or divide money yourself. Give label, people (the person you work for by first name), paid_by, and the total they said, or each printed line with its quantity, its charges and printed total. Per person, skips (lines from 1 they did not have) or had (only what they had, quantity if only some: "Papa only had the chicken and 2 naan"); the others share the rest. In a group it posts a card; in their chat it returns the shares.
