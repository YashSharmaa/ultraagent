---
{
  "id": "tool/people-group",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/people-links.ts",
    "person": "founders"
  },
  "promise": [
    "\"make\" a group with these members; \"add\" or \"remove\" members (theirs only); \"rename\" it to newName; \"end\" it; \"leave\" one they are in."
  ],
  "tool": {
    "parameters": {
      "action": "\"make\" a group with these members; \"add\" or \"remove\" members (theirs only); \"rename\" it to newName; \"end\" it; \"leave\" one they are in.",
      "group": "The group's name: \"team\".",
      "members": "Each by handle with its \"@\" or by the name they use for them."
    }
  }
}
---
A named group of people here they're connected to, each reached in their own chat ("make a group called team with @x and @y", "add @y to team", "leave team"). Not a work team and not a group chat. Each member joins with their own tap. The answer goes to their chat in fixed words.
