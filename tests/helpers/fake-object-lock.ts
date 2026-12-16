/**
 * A bucket with Object Lock in compliance mode, built from AWS's documentation: a locked
 * object cannot be deleted or replaced, a write with a retention date must carry a checksum,
 * and `If-None-Match: *` refuses a key that exists. It has met no real bucket, because none
 * exists, so everything here is what the documents say S3 does.
 */
const authorizationPattern = /^AWS4-HMAC-SHA256 Credential=/u;

interface Stored {
  readonly bytes: Uint8Array;
  readonly mode: string | null;
  readonly until: string | null;
}

export function startFakeObjectLock(
  options: {
    readonly ignoresLock?: boolean;
    readonly pageSize?: number;
    readonly down?: () => boolean;
  } = {}
) {
  const objects = new Map<string, Stored>();
  const requests: { readonly method: string; readonly authorized: boolean }[] =
    [];
  const pageSize = options.pageSize ?? 1000;

  const fakeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    requests.push({
      method: request.method,
      authorized: authorizationPattern.test(
        request.headers.get("authorization") ?? ""
      ),
    });
    if (options.down?.()) return new Response(null, { status: 503 });
    // The first path segment is the bucket. The rest is the key.
    const key = url.pathname.split("/").slice(2).join("/");

    if (request.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const after = url.searchParams.get("continuation-token") ?? "";
      const keys = [...objects.keys()]
        .filter((name) => name.startsWith(prefix) && name > after)
        .toSorted();
      const page = keys.slice(0, pageSize);
      const truncated = keys.length > page.length;
      return new Response(
        `<ListBucketResult><IsTruncated>${String(truncated)}</IsTruncated>${page
          .map((name) => `<Contents><Key>${name}</Key></Contents>`)
          .join("")}${
          truncated
            ? `<NextContinuationToken>${page.at(-1) ?? ""}</NextContinuationToken>`
            : ""
        }</ListBucketResult>`
      );
    }

    const stored = objects.get(key);
    if (request.method === "PUT") {
      if (request.headers.get("if-none-match") === "*" && stored) {
        return new Response(null, { status: 412 });
      }
      const mode = request.headers.get("x-amz-object-lock-mode");
      const until = request.headers.get("x-amz-object-lock-retain-until-date");
      if ((mode || until) && !request.headers.get("x-amz-checksum-sha256")) {
        return new Response(null, { status: 400 });
      }
      if (stored?.mode === "COMPLIANCE") {
        return new Response(null, { status: 403 });
      }
      objects.set(key, {
        bytes: new Uint8Array(await request.arrayBuffer()),
        mode: options.ignoresLock ? null : mode,
        until: options.ignoresLock ? null : until,
      });
      return new Response(null, { status: 200 });
    }
    if (request.method === "HEAD") {
      if (!stored) return new Response(null, { status: 404 });
      const headers = new Headers();
      if (stored.mode) headers.set("x-amz-object-lock-mode", stored.mode);
      if (stored.until) {
        headers.set("x-amz-object-lock-retain-until-date", stored.until);
      }
      return new Response(null, { status: 200, headers });
    }
    if (request.method === "GET") {
      return stored
        ? new Response(Buffer.from(stored.bytes))
        : new Response(null, { status: 404 });
    }
    if (request.method === "DELETE") {
      return new Response(null, {
        status: stored?.mode === "COMPLIANCE" ? 403 : 204,
      });
    }
    return new Response(null, { status: 405 });
  };

  return {
    fetch: fakeFetch,
    requests,
    locked: (key: string) => {
      const stored = objects.get(key);
      return stored ? { mode: stored.mode, until: stored.until } : undefined;
    },
    keys: () => [...objects.keys()],
    bytes: (key: string) => objects.get(key)?.bytes,
    /** What only someone with the bucket's root could do, and only with the lock off. */
    overwrite: (key: string, bytes: Uint8Array) => {
      const stored = objects.get(key);
      if (stored) objects.set(key, { ...stored, bytes });
    },
    forget: (key: string) => {
      objects.delete(key);
    },
  };
}
