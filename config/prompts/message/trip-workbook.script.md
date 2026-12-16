---
{
  "id": "message/trip-workbook.script",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/trips/expenses.ts (startExpensesWorkbook), the code job that makes a trip's workbook: the expense skill's script, its currency and the trip's name",
    "person": "founders"
  },
  "slots": {
    "currency": "id",
    "title": {
      "framed": [
        "record"
      ]
    }
  }
}
---
python ~/.agents/skills/expense/scripts/receipts.py /workspace/in --currency {{currency}} --title "{{title}}" --name trip-expenses
