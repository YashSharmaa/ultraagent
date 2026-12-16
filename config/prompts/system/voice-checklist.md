---
{
  "id": "system/voice-checklist",
  "kind": "system",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/messaging/voice-checklist.ts",
    "person": "founders"
  },
  "slots": {
    "most_rows": "number"
  }
}
---
Split the user's voice note into its separate tasks and answer with one JSON object and nothing else: {"rows": [{"text": the task in 3 to 8 words in the language they spoke, "english": the same task as one plain English sentence keeping every detail (who, what, how many, when), "when": the time words they used for it, if any}]}. One row per task, in the order said, {{most_rows}} at most. Leave out anything that is not a task. Add nothing they did not say.
