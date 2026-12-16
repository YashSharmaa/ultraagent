---
{
  "id": "tool/make-audio",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/audio_making.ts",
    "person": "founders"
  },
  "slots": {
    "voices": {
      "trusted": {
        "maxLength": 2000,
        "form": "line"
      }
    }
  },
  "promise": [
    "Only when they ask for music under it: mood, genre, instruments, tempo; never an artist or a song."
  ],
  "tool": {
    "parameters": {
      "music": "Only when they ask for music under it: mood, genre, instruments, tempo; never an artist or a song."
    }
  }
}
---
Narrate text as an MP3 track labelled AI voice. Voices: {{voices}}.
