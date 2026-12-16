import { describe, expect, it } from "vitest";
import { createOpenGraphVideoPort, openGraphOf } from "../port";

const ctl = { market: "dev", signal: new AbortController().signal };

function portAnswering(answer: (url: string) => Response) {
  const asked: string[] = [];
  const port = createOpenGraphVideoPort({
    env: {},
    now: () => 0,
    routeFor: () => ({ model: "none" }),
    fetch: (input) => {
      const url = input instanceof Request ? input.url : String(input);
      asked.push(url);
      return Promise.resolve(answer(url));
    },
  });
  return { port, asked };
}

const reel = "https://www.instagram.com/reel/AbCdEfGh123/";
const request = (url: string, maxVideoBytes = 1_000_000) => ({
  url,
  maxVideoBytes,
  maxTranscriptChars: 1000,
});

describe("a Reel's own Open Graph tags (decision AC4)", () => {
  it("reads the tags a page declares, decoded, the first of each winning", () => {
    const tags = openGraphOf(
      '<meta property="og:title" content="Tom &amp; Jerry"><meta content="later" property="og:title"><meta name="og:video" content="https://x.cdninstagram.com/v.mp4?a=1&amp;b=2">'
    );
    expect(tags.get("og:title")).toBe("Tom & Jerry");
    expect(tags.get("og:video")).toBe(
      "https://x.cdninstagram.com/v.mp4?a=1&b=2"
    );
  });

  it("fetches the film only from the site's own servers", async () => {
    const film = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    const { port, asked } = portAnswering((url) =>
      url === reel
        ? new Response(
            '<meta property="og:title" content="Dosa at dawn"><meta property="og:video" content="https://scontent.cdninstagram.com/v/reel.mp4">',
            { status: 200 }
          )
        : new Response(film, {
            status: 200,
            headers: { "content-type": "video/mp4" },
          })
    );
    const read = await port.read(request(reel), ctl);
    expect(read.title).toBe("Dosa at dawn");
    expect(read.video?.bytes).toEqual(film);
    expect(asked).toEqual([
      reel,
      "https://scontent.cdninstagram.com/v/reel.mp4",
    ]);

    const { port: elsewhere, asked: askedElsewhere } = portAnswering(
      () =>
        new Response(
          '<meta property="og:title" content="x"><meta property="og:video" content="http://10.0.0.1/admin.mp4">',
          { status: 200 }
        )
    );
    const not = await elsewhere.read(request(reel), ctl);
    expect(not.video).toBeUndefined();
    expect(askedElsewhere).toEqual([reel]);
  });

  it("sends the site no share id from the link (finding 191)", async () => {
    const { port, asked } = portAnswering(
      () =>
        new Response('<meta property="og:title" content="Dosa at dawn">', {
          status: 200,
        })
    );
    const read = await port.read(request(`${reel}?igsh=xyz123`), ctl);
    expect(asked, "the share id went to the site").toEqual([reel]);
    expect(read.url).toBe(reel);
    // A Facebook watch link keeps the one thing in its query that names the video.
    const { port: facebook, asked: askedFacebook } = portAnswering(
      () =>
        new Response('<meta property="og:title" content="x">', { status: 200 })
    );
    await facebook.read(
      request("https://www.facebook.com/watch/?v=1234567&mibextid=abc"),
      ctl
    );
    expect(askedFacebook).toEqual([
      "https://www.facebook.com/watch/?v=1234567",
    ]);
  });

  it("turns away a sign-in wall and a redirect, and never fetches past them", async () => {
    const { port } = portAnswering(
      () => new Response("<title>Instagram</title>", { status: 200 })
    );
    await expect(port.read(request(reel), ctl)).rejects.toMatchObject({
      code: "video_link.turned_away",
    });
    const { port: moved } = portAnswering(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://www.instagram.com/accounts/login/" },
        })
    );
    await expect(moved.read(request(reel), ctl)).rejects.toMatchObject({
      code: "video_link.turned_away",
    });
  });

  it("reads only video addresses on the sites it knows", () => {
    const { port } = portAnswering(() => new Response(null));
    expect(port.handles(reel)).toBe(true);
    expect(
      port.handles("https://www.tiktok.com/@chef.k/video/7300000000000000000")
    ).toBe(true);
    expect(port.handles("https://www.instagram.com/someone/")).toBe(false);
    expect(port.handles("http://www.instagram.com/reel/AbCdEfGh123/")).toBe(
      false
    );
    expect(port.handles("https://shop.example/reel/AbCdEfGh123/")).toBe(false);
  });
});
