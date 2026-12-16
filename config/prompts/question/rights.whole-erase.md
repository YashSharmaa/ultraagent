---
{
  "id": "question/rights.whole-erase",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/rights/erase-scope.ts wholeEraseQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_whole_erase",
    "whenTrue": "They ask in their own words for their account, all their data, or everything you hold or know about them to be deleted, or say yes where `we_asked` asked exactly that.",
    "whenFalse": "They ask to forget or clear only some kinds of things, such as reminders, schedules, history, part of the chat, what you remember or a connection, or to begin again, without asking for the account itself or everything to be deleted.",
    "thresholds": {}
  }
}
---
Does what the person said in `person_said`, in any language and in reply to `we_asked` where that is given, ask for their whole account, or everything held about them, to be deleted?
