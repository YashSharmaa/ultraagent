---
{
  "id": "tool/check-results",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/code-agent/tools/check_results.ts",
    "person": "founders"
  },
  "slots": {
    "results_path": {
      "trusted": {
        "maxLength": 200,
        "form": "workspace-path"
      }
    }
  },
  "promise": [
    "Every money and health figure needs a derivation over the exact table your code used, or it cannot be said. checks prove a table was read right, and every figure from a table a check covers is held if it does not hold: {\"check\":\"balance\",\"file\",\"amount\" (signed, money in positive; or \"debit\" and \"credit\"),\"balance\",\"order\",\"where\",\"opening\",\"closing\",\"owed\"} for a statement's running balance, which may be printed on some rows only; {\"check\":\"total\",\"file\",\"column\",\"where\",\"total\"} for a column against the total their file states; {\"check\":\"rows\",\"read\":{\"file\"},\"kept\":{\"file\"},\"removed\":{\"file\"},\"line\"} for rows in equal rows out. opening, closing and total are {\"written\",\"in\"}: the amount exactly as their file writes it, and that file's path, where it is looked for."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Check the figures you will report, before you reply. First write {{results_path}} as JSON: {"figures":[{"id","label","value","unit","kind","decimals","derivation":{"file","op","column","where":[{"column","equals"}]}}],"checks":[...],"inputs":[paths],"script":path}. kind is money, health, count, measure or other; op is sum, count, mean, min, max, first or last over a CSV (or TSV) table under /workspace with a header row. Every money and health figure needs a derivation over the exact table your code used, or it cannot be said. checks prove a table was read right, and every figure from a table a check covers is held if it does not hold: {"check":"balance","file","amount" (signed, money in positive; or "debit" and "credit"),"balance","order","where","opening","closing","owed"} for a statement's running balance, which may be printed on some rows only; {"check":"total","file","column","where","total"} for a column against the total their file states; {"check":"rows","read":{"file"},"kept":{"file"},"removed":{"file"},"line"} for rows in equal rows out. opening, closing and total are {"written","in"}: the amount exactly as their file writes it, and that file's path, where it is looked for. This works each figure and check out again with separate code and returns an evidence_id for each: cite it in the claim that states the figure. A figure that comes back mismatch or unchecked, or held_by a check, is wrong or unproven: fix the table or the code and check again, or leave the figure out and say what you could not confirm.
