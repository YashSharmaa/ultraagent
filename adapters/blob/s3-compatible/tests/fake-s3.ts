/**
 * A small S3 on a real socket: signed path-style requests, ListObjectsV2 with paging,
 * and the status codes and XML the real one answers with. A request whose signature
 * does not match what actually arrived is refused the way S3 refuses it.
 *
 * It also behaves as a Spaces bucket does on a bad day and over days (decision PO5): a request
 * can be held before it is answered (a slow store), answered with S3's own error code (503
 * `SlowDown`), and the bucket's lifecycle rule, which counts an object's days from when it was
 * created, can be run on a clock the test moves (S18 and S22 of the workspace's scale tests).
 */
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { signS3Request, sha256Hex } from "../sign";

export const fakeS3Credentials = {
  accessKeyId: "fake-access-key",
  secretAccessKey: "fake-secret-key",
};
export const fakeS3Bucket = "attachments";
export const fakeS3Region = "us-east-1";

interface StoredObject {
  readonly bytes: Buffer;
  /** When it was created, on the server's clock: a put makes it again. */
  readonly at: number;
  readonly mediaType: string | undefined;
}

export interface FakeS3 {
  readonly origin: string;
  readonly objects: Map<string, StoredObject>;
  /** Everything that reached the server, in order. */
  readonly requests: { method: string; path: string; authorized: boolean }[];
  /** The next this many requests get this status, with S3's own error code when one is named. */
  failNext(count: number, status: number, code?: string): void;
  /**
   * The next this many requests are held this long before they are answered, as a slow store
   * holds them. A held request is answered as it would have been, and takes no failure.
   */
  delayNext(count: number, ms: number): void;
  /**
   * The bucket's lifecycle rule as Spaces runs it: every object under the prefix created at least
   * this many days ago, on the server's clock, is deleted. What it deleted comes back.
   */
  expireByCreation(input: {
    readonly days: number;
    readonly prefix?: string | undefined;
  }): readonly string[];
  close(): Promise<void>;
}

const dayMs = 24 * 60 * 60 * 1000;

function signatureIsValid(
  method: string,
  url: URL,
  headers: Record<string, string | string[] | undefined>,
  body: Buffer
) {
  const authorization = String(headers.authorization ?? "");
  const names = /SignedHeaders=([^,]+)/u.exec(authorization)?.[1]?.split(";");
  const stamp = String(headers["x-amz-date"] ?? "");
  const claimed = String(headers["x-amz-content-sha256"] ?? "");
  if (!names || !stamp || claimed !== sha256Hex(body)) return false;
  const signedHeaders = Object.fromEntries(
    names
      .filter(
        (name) =>
          name !== "host" &&
          name !== "x-amz-date" &&
          name !== "x-amz-content-sha256"
      )
      .map((name) => [name, String(headers[name] ?? "")])
  );
  const at = new Date(
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`
  );
  // What was signed, rebuilt only from what arrived on the socket.
  const expected = signS3Request(
    { method, url, headers: signedHeaders, payloadSha256: claimed },
    fakeS3Credentials,
    fakeS3Region,
    at
  );
  return expected.authorization === authorization;
}

export async function startFakeS3(
  options: {
    readonly pageSize?: number;
    /** The server's clock, which an object's creation is read off: the real one by default. */
    readonly now?: () => number;
  } = {}
) {
  const pageSize = options.pageSize ?? 1000;
  const now = options.now ?? Date.now;
  const objects = new Map<string, StoredObject>();
  const requests: FakeS3["requests"] = [];
  let failures = 0;
  let failureStatus = 500;
  let failureCode: string | undefined;
  let delays = 0;
  let delayMs = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      // A slow store holds the request, then answers it as it would have.
      if (delays > 0) {
        delays -= 1;
        setTimeout(() => {
          if (!response.destroyed) answer(request, response, chunks);
        }, delayMs);
        return;
      }
      answer(request, response, chunks);
    });
  });
  function answer(
    request: IncomingMessage,
    response: ServerResponse,
    chunks: readonly Buffer[]
  ) {
    {
      const body = Buffer.concat(chunks);
      const url = new URL(
        request.url ?? "/",
        `http://${request.headers.host ?? ""}`
      );
      const method = request.method ?? "GET";
      const authorized = signatureIsValid(method, url, request.headers, body);
      requests.push({ method, path: url.pathname, authorized });
      if (failures > 0) {
        failures -= 1;
        if (failureCode === undefined) {
          response.writeHead(failureStatus).end();
        } else {
          response
            .writeHead(failureStatus, { "content-type": "application/xml" })
            .end(`<Error><Code>${failureCode}</Code></Error>`);
        }
        return;
      }
      if (!authorized) {
        response
          .writeHead(403, { "content-type": "application/xml" })
          .end("<Error><Code>SignatureDoesNotMatch</Code></Error>");
        return;
      }
      const [, bucket, ...rest] = url.pathname.split("/");
      if (bucket !== fakeS3Bucket) {
        response.writeHead(404).end("<Error><Code>NoSuchBucket</Code></Error>");
        return;
      }
      const key = rest.join("/");
      if (method === "GET" && key === "") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const start = Number(url.searchParams.get("continuation-token") ?? "0");
        const matching = [...objects.keys()]
          .filter((name) => name.startsWith(prefix))
          .toSorted();
        const page = matching.slice(start, start + pageSize);
        const next = start + pageSize;
        const truncated = next < matching.length;
        response.writeHead(200, { "content-type": "application/xml" }).end(
          [
            '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>',
            `<IsTruncated>${String(truncated)}</IsTruncated>`,
            truncated
              ? `<NextContinuationToken>${String(next)}</NextContinuationToken>`
              : "",
            ...page.map((name) => {
              const stored = objects.get(name);
              return `<Contents><Key>${name}</Key><LastModified>${new Date(stored?.at ?? 0).toISOString()}</LastModified><Size>${String(stored?.bytes.length ?? 0)}</Size></Contents>`;
            }),
            "</ListBucketResult>",
          ].join("")
        );
        return;
      }
      if (method === "PUT") {
        objects.set(key, {
          bytes: body,
          at: now(),
          mediaType: request.headers["content-type"],
        });
        response.writeHead(200).end();
        return;
      }
      if (method === "DELETE") {
        objects.delete(key);
        response.writeHead(204).end();
        return;
      }
      const stored = objects.get(key);
      if (!stored) {
        response.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      response.writeHead(200).end(stored.bytes);
    }
  }
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  const fake: FakeS3 = {
    origin: `http://127.0.0.1:${String(port)}`,
    objects,
    requests,
    failNext(count, status, code) {
      failures = count;
      failureStatus = status;
      failureCode = code;
    },
    delayNext(count, ms) {
      delays = count;
      delayMs = ms;
    },
    expireByCreation({ days, prefix = "" }) {
      const cutoff = now() - days * dayMs;
      const gone = [...objects]
        .filter(
          ([key, stored]) => key.startsWith(prefix) && stored.at <= cutoff
        )
        .map(([key]) => key);
      for (const key of gone) objects.delete(key);
      return gone;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
  return fake;
}
