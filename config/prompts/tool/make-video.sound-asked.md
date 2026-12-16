---
{
  "id": "tool/make-video.sound-asked",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/make_video.ts",
    "person": "founders"
  },
  "slots": {
    "max_effects": "number"
  },
  "promise": [
    "Music or up to {{max_effects}} sound effects only when they ask, described only by the sound.",
    "Mood, genre, instruments and tempo; never an artist or a song."
  ],
  "tool": {
    "parameters": {
      "music": "Mood, genre, instruments and tempo; never an artist or a song.",
      "effects.whole": "Loop it under the whole video, such as rain."
    }
  }
}
---
Make a short vertical video of their kept photos with a narration you write, captions and an AI label, and send it. Music or up to {{max_effects}} sound effects only when they ask, described only by the sound. Leave music out when they say no music, and use what they ask for ('add rain and soft piano' is effects [{sound: steady light rain on a window, whole: true}] and music 'soft solo piano, calm').
