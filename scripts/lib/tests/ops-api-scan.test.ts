/**
 * The operator API's planted-words scan, on bodies made to hide a word: escaped, gzipped, spread
 * over a stream's frames. A scanner that cannot find a planted word proves nothing when it finds
 * none, so this holds it to finding each one.
 */
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { apiPaths, scanBody, scanOperatorApi } from "../ops-api-scan";

const canary = "PLANTEDPERSONWORDS";

function encode(text: string) {
  return new TextEncoder().encode(text);
}

describe("the operator API scan", () => {
  it("finds a planted word raw, escaped in JSON, and gzipped", () => {
    expect(scanBody("raw", encode(`{"a":"${canary}"}`), [canary])).toEqual([
      { where: "raw", canary, as: "raw" },
    ]);
    expect(
      scanBody("escaped", encode('{"a":"\\u0050LANTEDPERSONWORDS"}'), [canary])
    ).toEqual([{ where: "escaped", canary, as: "decoded" }]);
    expect(
      scanBody("gzip", new Uint8Array(gzipSync(`{"a":"${canary}"}`)), [canary])
    ).toEqual([{ where: "gzip", canary, as: "raw" }]);
    expect(scanBody("clean", encode('{"a":"web_search"}'), [canary])).toEqual(
      []
    );
  });

  it("asks every endpoint and reads the stream, and says what came back empty", async () => {
    const asked: string[] = [];
    const fake: typeof fetch = (target) => {
      const url = target instanceof Request ? target.url : target.toString();
      asked.push(url);
      if (url.includes("/stream")) {
        const frames = new TextEncoder().encode(
          `event: hello\ndata: {"v":1}\n\nevent: tick\ndata: {"topics":{"overview":"${canary}"}}\n\n`
        );
        return Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(frames);
                controller.close();
              },
            })
          )
        );
      }
      if (url.endsWith("/traces")) {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      return Promise.resolve(new Response('{"v":1,"data":{}}'));
    };
    const scan = await scanOperatorApi({
      baseUrl: "https://example.com",
      cookie: "ops_session=x",
      canaries: [canary],
      streamMs: 1000,
      fetch: fake,
    });
    expect(asked).toHaveLength(apiPaths.length + 1);
    expect(scan.answers).toBe(apiPaths.length - 1);
    expect(scan.empty).toEqual(["/ops/api/v1/traces 503"]);
    expect(scan.frames).toBe(2);
    expect(scan.hits).toEqual([{ where: "stream", canary, as: "raw" }]);
  });
});
