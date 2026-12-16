---
{
  "id": "question/errand.asks-end",
  "kind": "question",
  "version": 3,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/errands/control.ts endAsked",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "errand_asks_end",
    "whenTrue": "They want it quiet for now, until a day or time, or for good: paused, held, parked, put off, skipped, stopped or ended, or no longer needed.",
    "whenFalse": "They want it to go off at another time or day instead, or to say other words, or they ask about something else.",
    "thresholds": {}
  }
}
---
Do the person's words in `message` ask to pause, hold, park, put off, skip, stop, turn off or end a reminder or routine of theirs, for now, until a day or time, or for good, in any words, language or script?
