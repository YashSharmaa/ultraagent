import { z } from "zod";

/**
 * A fake GIPHY search for the reaction-GIF tests (decision MCH6): it answers as GIPHY's API page
 * describes, records every request, and never reaches GIPHY. Its GIFs are made-up ids on GIPHY's
 * address shape, nobody's content.
 */

const ratingField = z.looseObject({ rating: z.string().optional() });

interface FakeGiphyRequest {
  readonly url: URL;
  readonly redirect: RequestRedirect | undefined;
}

/** A GIF as GIPHY answers one, with its rating and two renditions. */
export function giphyGif(
  id: string,
  rating: string,
  host = "media0.giphy.com"
) {
  return {
    type: "gif",
    id,
    title: `${id} GIF`,
    rating,
    images: {
      original: {
        url: `https://${host}/media/v1.${id}/giphy.gif?cid=fake&rid=giphy.gif&ct=g`,
        width: "480",
        height: "270",
      },
      downsized: {
        url: `https://${host}/media/v1.${id}/giphy-downsized.gif?cid=fake&rid=giphy-downsized.gif&ct=g`,
        width: "480",
        height: "270",
        size: "1800000",
      },
    },
  };
}

export function startFakeGiphy(
  data: readonly unknown[] = [
    giphyGif("happyDance", "g"),
    giphyGif("cheekyWink", "pg-13"),
    giphyGif("tooMuch", "r"),
    giphyGif("elsewhere", "g", "cdn.example.com"),
  ]
) {
  const requests: FakeGiphyRequest[] = [];
  let status = 200;
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push({ url, redirect: init?.redirect });
    if (
      url.hostname !== "api.giphy.com" ||
      url.pathname !== "/v1/gifs/search"
    ) {
      return Promise.resolve(new Response("not found", { status: 404 }));
    }
    if (status !== 200) {
      return Promise.resolve(new Response("{}", { status }));
    }
    const rating = url.searchParams.get("rating");
    const order = ["g", "pg", "pg-13", "r"];
    // GIPHY's own filter, which lets nothing above the rating through, except where a test says
    // it slipped: the "r" GIF is always answered, so the adapter's own check is what is tested.
    const answered = data.filter((gif) => {
      const its = ratingField.safeParse(gif).data?.rating ?? "r";
      return its === "r" || order.indexOf(its) <= order.indexOf(rating ?? "r");
    });
    return Promise.resolve(
      Response.json({
        data: answered,
        pagination: {
          total_count: answered.length,
          count: answered.length,
          offset: 0,
        },
        meta: { status: 200, msg: "OK", response_id: "fake" },
      })
    );
  };
  return {
    fetch,
    requests,
    answerWith(next: number) {
      status = next;
    },
  };
}
