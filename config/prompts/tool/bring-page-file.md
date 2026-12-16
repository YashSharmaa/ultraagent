---
{
  "id": "tool/bring-page-file",
  "kind": "tool",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/code-agent/tools/bring_page_file.ts",
    "person": "founders"
  },
  "promise": [
    "Only what the page itself shows or links to is fetched, and only from a page this job may read.",
    "The machine has no network, so this is the only way anything from the web comes in."
  ],
  "tool": {
    "parameters": {
      "page": "The page the picture or file is on: its address as you were given it or read it, or the ref a search result gave you.",
      "file": "The picture's or the file's own address exactly as that page lists it (web_fetch's images, a picture this tool listed, or a link on the page). Left out, the page's own pictures are listed and nothing is fetched."
    }
  }
}
---
Bring one picture or file from a web page into this job's machine under /workspace/in, with where it came from: the page it is on, and its address exactly as that page lists it (web_fetch shows a page's pictures by address, each at the largest size the page lists it, gallery pictures a script keeps included, and its links). The machine has no network, so this is the only way anything from the web comes in. Where you do not have the picture's address, leave file out: the page's own pictures come back listed, its main one first, to bring by one of those. Only what the page itself shows or links to is fetched, and only from a page this job may read. Pictures, PDFs, Word, Excel and PowerPoint files, zips and plain text come in; an SVG or a web page does not. Hand it back with hand_back_file and its evidence_id as source_evidence, so they see the source.
