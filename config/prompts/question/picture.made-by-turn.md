---
{
  "id": "question/picture.made-by-turn",
  "kind": "question",
  "version": 3,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/picture-ask.ts madeByTurnQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "choice",
    "questionId": "what_the_job_is_asked_to_make",
    "options": [
      {
        "value": "spoken_audio",
        "description": "A voice note, a narration or words read aloud in a voice, made as audio."
      },
      {
        "value": "sound_or_music",
        "description": "A sound effect or a piece of music, made as audio."
      },
      {
        "value": "video",
        "description": "A video or slideshow of their photos, made for them."
      },
      {
        "value": "file_from_chat",
        "description": "A document, sheet, deck, PDF or other file made only from what they wrote or sent here, with nothing to look up on the web."
      },
      {
        "value": "picture_from_page",
        "description": "A photo or picture of a real person, place or thing for them to see, sent as it is: one found by searching for it, or the one on a web page they mean (an article's, a post's, a product's or a place's own picture). Not one to draw or make."
      },
      {
        "value": "something_else",
        "description": "Anything else: research, a comparison, a site, a calculation, a chart, or a file built from what is found on the web."
      }
    ],
    "thresholds": {}
  }
}
---
What does what the person said in `person_asked`, for the job in `job`, ask to be made? Choose something_else when it needs pages searched on the web, a site used, figures worked out over a file, a picture drawn or changed, or anything not listed; the picture on one page named is picture_from_page.
