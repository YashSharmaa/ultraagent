---
{
  "id": "message/research.part-brief",
  "kind": "message",
  "version": 2,
  "class": "safety",
  "owner": {
    "code": "agent/lib/research/comparison.ts (partBriefs), each option's worker's brief for a comparison planned as a grid, before the whole job it shares",
    "person": "founders"
  },
  "promise": [
    "Cover the option in option alone: other workers are covering the other options at the same time."
  ],
  "slots": {
    "plan": {
      "framed": [
        "model"
      ]
    },
    "option": {
      "framed": [
        "model"
      ]
    },
    "cover": {
      "framed": [
        "model"
      ]
    }
  }
}
---
[grid {{plan}}]
This is one option of a comparison. Cover the option in option alone: other workers are covering the other options at the same time. For each numbered item in cover, find what that option's own pages say first (its pricing, privacy or security, and integrations pages), then other sources, and search for each item you have not settled. Hand back each fact as a claim that names the option in the very words of option, whole, with any plan, edition or product line after them, never by another name for it alone, and a grid row for each item you found. An item you could not find goes in could_not_check, in its words. Give no pick and no compared: the comparison and the pick are put together from every option's rows. whole_job is the whole job the options share, for context.
<option>
{{option}}
</option>
<cover>
{{cover}}
</cover>
<whole_job>
