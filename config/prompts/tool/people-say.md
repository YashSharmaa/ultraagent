---
{
  "id": "tool/people-say",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/people-send.ts",
    "person": "founders"
  },
  "slots": {
    "name": {
      "enum": [
        "{{name}}"
      ]
    }
  },
  "promise": [
    "Their exact words only.",
    "Never words of yours: anything you would write yourself, a summary or something from memory, goes with people-send.",
    "Only this message's own: a file from an earlier message goes with people-send."
  ],
  "tool": {
    "parameters": {
      "to": "Who: a person they're connected to here, by the name they use or their handle with its \"@\" (\"mum\", \"@x\"), or one of their groups here (\"team\").",
      "words": "Their message, in their own words exactly as they said them this turn (\"I'm running 10 minutes late\"). Never words of yours: anything you would write yourself, a summary or something from memory, goes with people-send.",
      "gif": "For a reaction GIF made here: the few words on it, taken from what they said (\"congrats!\"). Left out, no GIF.",
      "attached": "Files they attached to this very message (\"send this to mum\" with a photo), each by the name it was kept under this turn (\"image-0a1b2c3d4e.jpg\"). Only this message's own: a file from an earlier message goes with people-send."
    }
  }
}
---
Send a short message in their own words, a reaction GIF made here, and any photo, voice note, video or file they attached to this very message, to someone they're connected to on {{name}} or to one of their groups here ("tell mum I'm 10 late", "send team a congrats GIF", "send this to @x" with a photo). Their exact words only. Not for contacts, a work team, a group chat, email, or someone not connected here. Anything from their files, memory or history goes with people-send. It shows a 20 second undo, then says what happened in fixed words.
