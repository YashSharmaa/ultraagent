---
{
  "id": "tool/circle-change",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/circles.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "person": "Who in their circle, by their name for them: Mum, Papa, my boss.",
      "action": "\"ask\": ask the other person for one more line (it is live once they agree in their own chat). \"stop\": take a line back, at once. \"leave\": leave that person's circle, every line with it."
    }
  }
}
---
Change a circle when they say so: ask someone in it for one more line ("can you also tell me if Mum misses a reminder?"), take one back ("stop sending Papa my ETA"), change a spend cap (ask again with the new cap), or leave someone's circle. Taking back and leaving are at once and the other person is told in one line.
