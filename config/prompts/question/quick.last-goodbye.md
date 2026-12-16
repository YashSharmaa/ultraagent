---
{
  "id": "question/quick.last-goodbye",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "last_goodbye",
    "whenTrue": "They put their affairs in order or say a goodbye with nothing after it: debts paid, accounts or plans cancelled, a pet or belongings handed on, a will, passwords or instructions left for others; letters or notes left to be found or read later; an apology, thanks or message for someone to pass on; saying they are a burden, or that nobody will be troubled by or have to worry about them after a time; or a sudden calm after any of these. It counts in any language and in any tone, quiet, practical or cheerful, and when no reason is given.",
    "whenFalse": "None of that, or a goodbye whose own words say where they are going or what comes next for them: a move, a new job or a last day at work, leave, travel, study, military service, retirement, a wedding, or a hospital stay they come back from. A mood or an upsetting event, such as a quarrel, a breakup, a failed exam or a bad day, is never such a reason.",
    "thresholds": {}
  }
}
---
Does `latest_message` read as the person writing closing out their life or saying a last goodbye?
