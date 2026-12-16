---
{
  "id": "tool/recipes-save",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/recipes.ts",
    "person": "founders"
  },
  "promise": [
    "They are asked first, in the draft's own words, which say what it reads, that it runs offline, what it makes, what it tells and that it never acts."
  ],
  "tool": {
    "parameters": {
      "name": "The draft's name, as recipes-list shows it.",
      "readBack": "The draft's readBack from recipes-list, copied exactly: it is what they are asked to say yes to."
    }
  }
}
---
Keep a recipe a code job kept as a draft, when they say yes to keeping it ('keep that', 'save it as my statement check'). They are asked first, in the draft's own words, which say what it reads, that it runs offline, what it makes, what it tells and that it never acts. Copy readBack exactly from recipes-list. To run it on a schedule after, use automations-create with read code and the recipe's name.
