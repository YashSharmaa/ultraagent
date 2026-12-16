/**
 * Every picture a page lists, at every size, with its words (decision HX121): the static markup's
 * `<img>` and `<picture>`, a lazy loader's attributes, and a gallery a script keeps as data, which
 * is how WS-27's hotel page lists its rooms. Read as text; nothing is run.
 */
import { describe, expect, it } from "vitest";
import { pagePictureLimits, picturesOfMarkup } from "../page-pictures";

const page = "https://hotel.example/hotel/sea-breeze";

describe("a page's pictures", () => {
  it("names each picture once, by its largest size, with every other size beside it", () => {
    const pictures = picturesOfMarkup(
      `<img src="/img/room-480.jpg" alt="The blue room"
            srcset="/img/room-480.jpg 480w, /img/room-1920.jpg 1920w, /img/room-960.jpg 960w">
       <img src="/img/room-480.jpg" alt="again">`,
      page
    );
    expect(pictures).toEqual([
      {
        src: "https://hotel.example/img/room-1920.jpg",
        alt: "The blue room",
        width: 1920,
        height: 0,
        also: [
          "https://hotel.example/img/room-960.jpg",
          "https://hotel.example/img/room-480.jpg",
        ],
      },
    ]);
  });

  it("keeps the markup's own size where no srcset says one, and leaves out data and script addresses", () => {
    const pictures = picturesOfMarkup(
      `<img src="/room.jpg#top" alt="Room" width="1200" height="800">
       <img src="data:image/png;base64,AAAA"><img src="javascript:alert(1)">`,
      page
    );
    expect(pictures).toEqual([
      {
        src: "https://hotel.example/room.jpg",
        alt: "Room",
        width: 1200,
        height: 800,
        also: undefined,
      },
    ]);
  });

  it("takes a lazy loader's address over a placeholder src, and a picture element's sources", () => {
    const pictures = picturesOfMarkup(
      `<img src="/blank.gif" data-src="/photos/pool.webp" alt="Pool">
       <picture><source srcset="/photos/spa-2x.avif 2x, /photos/spa.avif 1x">
         <img src="/photos/spa.jpg" alt="Spa"></picture>
       <noscript><img src="/photos/bar.jpg" alt="Bar"></noscript>
       <meta property="og:image" content="https://cdn.example/cover.jpg">`,
      page
    );
    expect(pictures.map(({ src, alt }) => [src, alt])).toEqual([
      ["https://hotel.example/photos/pool.webp", "Pool"],
      ["https://hotel.example/photos/spa-2x.avif", "Spa"],
      ["https://hotel.example/photos/bar.jpg", "Bar"],
      ["https://cdn.example/cover.jpg", undefined],
    ]);
    expect(pictures[0]?.also).toEqual(["https://hotel.example/blank.gif"]);
    expect(pictures[1]?.also).toEqual([
      "https://hotel.example/photos/spa.avif",
      "https://hotel.example/photos/spa.jpg",
    ]);
  });

  it("reads a gallery a script keeps as data, each object one picture with its own words, nothing run", () => {
    const pictures = picturesOfMarkup(
      `<div id="gallery"></div><script>
        // A lazy carousel, as WS-27's page has it.
        const pictures = [{"caption":"Deluxe Sea View Room","alt":"Deluxe Sea View Room, Sea Breeze Resort","src":"/cdn/img/r03-480.webp","srcset":"/cdn/img/r03-480.webp 480w, /cdn/img/r03-960.webp 960w, /cdn/img/r03-1920.webp 1920w"},
          {caption: 'Lobby at dusk', src: '/cdn/img/r00-480.webp', srcset: '/cdn/img/r00-480.webp 480w, /cdn/img/r00-1920.webp 1920w'}];
        for (const picture of pictures) { document.createElement("img").dataset.src = picture.src; }
      </script>`,
      page
    );
    expect(pictures).toEqual([
      {
        src: "https://hotel.example/cdn/img/r03-1920.webp",
        alt: "Deluxe Sea View Room, Sea Breeze Resort",
        width: 1920,
        height: 0,
        also: [
          "https://hotel.example/cdn/img/r03-960.webp",
          "https://hotel.example/cdn/img/r03-480.webp",
        ],
      },
      {
        src: "https://hotel.example/cdn/img/r00-1920.webp",
        alt: "Lobby at dusk",
        width: 1920,
        height: 0,
        also: ["https://hotel.example/cdn/img/r00-480.webp"],
      },
    ]);
  });

  it("names each address in a script's list as a picture of its own, and a caption is never an address", () => {
    const pictures = picturesOfMarkup(
      `<script type="application/ld+json">{"@type":"Hotel","name":"Sea Breeze","image":["https://hotel.example/a.jpg","https://hotel.example/b.png"]}</script>
       <script>var room = {title: "Suite for 2x", note: "sleeps 2 2x", hero: "/rooms/suite.jpg"};</script>`,
      page
    );
    // The captioned picture first, then the list's own, each by itself.
    expect(pictures.map(({ src, alt }) => [src, alt])).toEqual([
      ["https://hotel.example/rooms/suite.jpg", "Suite for 2x"],
      ["https://hotel.example/a.jpg", undefined],
      ["https://hotel.example/b.png", undefined],
    ]);
  });

  it("keeps a gallery's captioned pictures ahead of a bundle's loose icons, so the cap never hides them", () => {
    const icons = Array.from(
      { length: pagePictureLimits.maxPictures + 5 },
      (_, index) => `"/assets/icon-${String(index)}.png"`
    ).join(",");
    const pictures = picturesOfMarkup(
      `<script>var icons = [${icons}];</script>
       <script>window.gallery = [{"alt": "Deluxe Sea View Room", "src": "/rooms/deluxe-1920.jpg"}];</script>`,
      page
    );
    expect(pictures).toHaveLength(pagePictureLimits.maxPictures);
    expect(pictures[0]).toMatchObject({
      src: "https://hotel.example/rooms/deluxe-1920.jpg",
      alt: "Deluxe Sea View Room",
    });
  });

  it("stops at its limits", () => {
    const many = Array.from(
      { length: pagePictureLimits.maxPictures + 10 },
      (_, index) => `<img src="/p/${String(index)}.jpg">`
    ).join("");
    expect(picturesOfMarkup(many, page)).toHaveLength(
      pagePictureLimits.maxPictures
    );
  });
});
