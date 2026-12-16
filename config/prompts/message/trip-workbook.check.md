---
{
  "id": "message/trip-workbook.check",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/trips/expenses.ts (startExpensesWorkbook), the code job that makes a trip's workbook: how it hands the workbook back",
    "person": "founders"
  }
}
---
Run check_results, hand back the workbook and the PDF report it makes with hand_back_file, and say what they came to from its own lines: every receipt accounted for, any counted once as a duplicate, and any that need a look, asked about together. Never type a figure into a cell yourself, and never make up a rate.
