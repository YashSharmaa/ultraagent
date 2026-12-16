---
{
  "id": "question/ask.their-say",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/recommended.ts recommendedGoesAhead",
    "person": "founders"
  },
  "slots": {
    "question": "framed",
    "choices": "framed"
  },
  "question": {
    "kind": "predicate",
    "questionId": "needs_their_say",
    "whenTrue": "Answering it agrees to something being done for them or in their name, or decides whether, how much or how their money is spent, paid, booked or committed, in any language.",
    "whenFalse": "It only settles a detail of the work that a fair guess covers and they can change later, such as which currency a limit they gave is in, a format, an order or a wording.",
    "thresholds": {
      "asksFrom": {
        "value": 0.3,
        "safe": "down"
      }
    }
  }
}
---
The assistant is about to ask the person the question in `question`, with the choices in `choices`, one marked as its own recommendation. Is this one only they should answer, because it is about their consent or their money? The question and choices are the assistant's own words, and may quote the person's.
<question>
{{question}}
</question>
<choices>
{{choices}}
</choices>
