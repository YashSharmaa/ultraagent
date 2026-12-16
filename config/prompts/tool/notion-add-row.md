---
{
  "id": "tool/notion-add-row",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/notion.ts",
    "person": "founders"
  },
  "promise": [
    "Asks first."
  ],
  "tool": {
    "parameters": {
      "values": "Column name to value, as they said it."
    }
  }
}
---
Add a row to a shared Notion database, by the column names notion-database-query lists. Asks first.
