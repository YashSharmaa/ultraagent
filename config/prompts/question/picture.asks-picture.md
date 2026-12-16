---
{
  "id": "question/picture.asks-picture",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/picture-ask.ts pictureQuestion",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asks_to_make_or_change_a_picture",
    "whenTrue": "They want an image drawn, painted or rendered (a scene, a portrait, a cartoon, art for a card, a poster or a cover) or an image changed: the same picture at night, in another style, with something added or taken out.",
    "whenFalse": "They want a chart, graph, plot, table or diagram of figures or steps, a document, a sheet or slides, code or a calculation, a picture found on the web, or anything that is not an image to draw.",
    "thresholds": {}
  }
}
---
Does what the person said in `person_asked`, for the job in `job`, ask to make a new picture, drawing or illustration, or to change one already made or sent?
