---
{
  "id": "tool/set-spend-limits",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/purchases.ts",
    "person": "founders"
  },
  "promise": [
    "A limit only ever stops a purchase."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Set the most they want spent: for one purchase, in a day, and in 30 days, in one currency. Left out stays; 0 removes one. A limit only ever stops a purchase. Every purchase is still asked about.
