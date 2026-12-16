# Changelog

## Unreleased

- The first public release of the code. UltraAgent was built and run as a private beta until December 2026;
  this repository starts from that code, with the hosted service's own records left out.
- The landing page (`site/`) tells a short story under its hero, with photographs of example chats
  (illustrations made with AI, and said to be), and says what UltraAgent is in plain words. The README
  opens with the same plain definition and answers four questions; `CITATION.cff` names the licence.
- The landing page's photographs load faster: each comes in four widths as AVIF with WebP beside it, a
  blurred stand-in holds its place until it arrives, the page's script brings them in ahead of the scroll
  (never for a reader who saves data). No file is told to be kept without asking: a deployment in progress
  could hand a browser an old picture to keep, so every file is asked about again.
- The landing page's five photographs were remade to read as real: candid snapshots, with the chat on
  each phone the product's own screen and mark placed onto the picture. `site/src/shots/provenance.json`
  says how each was made, and the page still says they are illustrations made with AI.
- Security: vite moves from 8.3.5 to 8.3.7 in the lockfile, the release that fixes a critical advisory for
  its development server (GHSA-p4f5-76q4-ffq7), with the fixed bundler under it. If you run a copy, pull
  and run `pnpm install`.
- A link to the site now shows the site: its share picture is the page's own headline beside one of its
  photographs (`site/src/card.jpg`). The first photograph was remade too, so all five carry the product's
  own screen placed onto the picture.
