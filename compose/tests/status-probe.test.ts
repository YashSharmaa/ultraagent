/**
 * The sign-up page probe (decision KI1): a plain GET of our own landing, right only on a 200 with
 * HTML, timed, and skipped rather than failed when the deployment has no address of its own.
 */
import { describe, expect, it } from "vitest";
import { signupProbe } from "../status";

const html = { "content-type": "text/html; charset=utf-8" };

function probeWith(
  answer: () => Promise<Response>,
  origin = "https://example.com"
) {
  const asked: string[] = [];
  let at = 0;
  const probe = signupProbe({
    origin: () => origin,
    fetch: (url) => {
      asked.push(url instanceof Request ? url.url : url.toString());
      at += 25;
      return answer();
    },
    clock: () => at,
  });
  return { probe, asked };
}

describe("the sign-up page probe", () => {
  it("asks our own landing and passes a 200 with HTML, timed", async () => {
    const { probe, asked } = probeWith(() =>
      Promise.resolve(new Response("<!doctype html>", { headers: html }))
    );
    expect(await probe()).toEqual({ ok: true, ms: 25 });
    expect(asked).toEqual(["https://example.com/"]);
  });

  it("fails a server error, a redirect, an answer that is not the page, and no answer", async () => {
    const answers = [
      () =>
        Promise.resolve(new Response("down", { status: 503, headers: html })),
      () =>
        Promise.resolve(
          new Response(null, { status: 302, headers: { location: "/x" } })
        ),
      () =>
        Promise.resolve(
          Response.json(
            { ok: true },
            { headers: { "content-type": "application/json" } }
          )
        ),
      () => Promise.reject(new Error("connection refused")),
    ];
    const found = await Promise.all(
      answers.map((answer) => probeWith(answer).probe())
    );
    expect(found.map((each) => each.ok)).toEqual([false, false, false, false]);
  });

  it("throws, so the check is skipped and not failed, when there is no address of our own", async () => {
    const probe = signupProbe({
      origin: () => {
        throw new Error("The application origin is unavailable.");
      },
      fetch: () => Promise.resolve(new Response("", { headers: html })),
    });
    await expect(probe()).rejects.toThrow("origin is unavailable");
  });
});
