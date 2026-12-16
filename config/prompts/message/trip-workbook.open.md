---
{
  "id": "message/trip-workbook.open",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/trips/expenses.ts (startExpensesWorkbook), the code job that makes a trip's workbook: the trip, its days and its receipts",
    "person": "founders"
  },
  "slots": {
    "title": {
      "framed": [
        "record"
      ]
    },
    "from_day": {
      "enum": [
        "Sun",
        "Mon",
        "Tue",
        "Wed",
        "Thu",
        "Fri",
        "Sat"
      ]
    },
    "from_date": "number",
    "from_month": {
      "enum": [
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec"
      ]
    },
    "to_day": {
      "enum": [
        "Sun",
        "Mon",
        "Tue",
        "Wed",
        "Thu",
        "Fri",
        "Sat"
      ]
    },
    "to_date": "number",
    "to_month": {
      "enum": [
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec"
      ]
    },
    "count": "number",
    "receipts": {
      "enum": [
        "receipt",
        "receipts"
      ]
    }
  }
}
---
Make an expenses workbook for their trip, {{title}} ({{from_day}} {{from_date}} {{from_month}} to {{to_day}} {{to_date}} {{to_month}}), from its {{count}} {{receipts}}. Each is a picture made for them, kept as a file of theirs: bring each one in with bring_file by its version id.
