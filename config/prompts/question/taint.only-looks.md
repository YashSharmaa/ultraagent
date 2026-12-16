---
{
  "id": "question/taint.only-looks",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/taint.ts onlyLooksAndTells",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "only_looks_and_tells",
    "whenTrue": "Every step only finds, reads, checks, compares or works something out, then tells the person who set it what it found, or says nothing until their condition is met.",
    "whenFalse": "Any step does more than that: it sends, forwards, shares, posts or replies something to anyone else, emails, texts, calls or invites anyone, pays, buys, books or signs up for anything, or adds, changes, moves, archives or deletes anything, even something of their own.",
    "thresholds": {}
  }
}
---
The steps in `steps` run on their own at set times for the person who set them. Does every step only look something up and tell that person, with nothing done to or for anyone or anything else?
