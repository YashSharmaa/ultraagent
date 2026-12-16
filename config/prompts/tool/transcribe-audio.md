---
{
  "id": "tool/transcribe-audio",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/transcribe_audio.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "file": "The recording's kept name, exactly as given."
    }
  }
}
---
Transcribe a long recording or video they sent (a meeting, lecture, interview; up to 3 hours) by its kept name: a summary, action items at their [mm:ss], and a transcript file with speakers. Add srt or vtt when they want subtitles. Put their question in ask.
