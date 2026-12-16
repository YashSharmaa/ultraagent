---
{
  "id": "system/speech.language",
  "kind": "system",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "adapters/voice/openai-transcribe/port.ts (speak), the speech model's instructions: the words' language, its code placed as its English name (Intl.DisplayNames)",
    "person": "founders"
  },
  "slots": {
    "name": "language"
  }
}
---
The words are in {{name}}. Speak them as a native {{name}} speaker would, with a natural accent.
