---
{
  "id": "question/research.plan-pictured",
  "kind": "question",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "core/research/grid/check.ts planCheckReading",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "options_pictured",
    "whenTrue": "The options in `plan.options` are places, stays, venues or events, such as coworking spaces, hotels or restaurants, or physical things to buy, such as a phone or a cot. Places named by their chain or brand, such as gyms, cafes or hostels, are places too.",
    "whenFalse": "The options are apps, software, subscriptions, services, plans or providers, chosen on facts such as price, terms and features.",
    "thresholds": {
      "picturedFrom": {
        "value": 0.5,
        "safe": "down"
      }
    }
  }
}
---
Are the options in `plan.options` places, stays, venues, events or physical things to buy?
