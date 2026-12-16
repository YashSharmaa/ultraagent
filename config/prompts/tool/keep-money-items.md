---
{
  "id": "tool/keep-money-items",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/money/keep-statement.ts",
    "person": "founders"
  },
  "promise": [
    "Keep the subscriptions a bank statement job found for the person's money desk, only when the assignment asks to keep them or track them there: our code reads them off this machine (the bank skill's review.py wrote /workspace/work/<name>/subscriptions.json, where <name> is the --name you gave it), checks each one's line against the statement in /workspace/in, and keeps those that hold, each with its line."
  ],
  "tool": {
    "parameters": {
      "name": "The --name review.py was run with."
    }
  }
}
---
Keep the subscriptions a bank statement job found for the person's money desk, only when the assignment asks to keep them or track them there: our code reads them off this machine (the bank skill's review.py wrote /workspace/work/<name>/subscriptions.json, where <name> is the --name you gave it), checks each one's line against the statement in /workspace/in, and keeps those that hold, each with its line. Say in your reply how many were kept for their money card.
