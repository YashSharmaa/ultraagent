/**
 * Any store that speaks S3: AWS, Cloudflare R2, MinIO and the rest, addressed by path so
 * one setting covers all of them. This is what makes attachments work on any number of
 * replicas with no shared disk and no Docker.
 *
 * What the host must have: a private bucket in the cell's region, and a lifecycle rule
 * expiring objects after a few days. A session's own end purges its bytes, and the rule
 * catches what a crash or a late step leaves behind.
 */
import { setTimeout as wait } from "node:timers/promises";
import { assertBlobKey } from "@core/ports/blob";
import type { BlobEntry, BlobPort } from "@core/ports/blob";
import { PortDeadlineError, PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { sha256Hex, signS3Request } from "./sign";

/** One request. A deadline on the whole call can only be tighter than this. */
const requestLimitMs = 20_000;
const retryWaitsMs = [100, 400] as const;
const deleteBatch = 16;

function decodeXml(text: string) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function tagText(xml: string, name: string) {
  const open = xml.indexOf(`<${name}>`);
  if (open === -1) return undefined;
  const from = open + name.length + 2;
  const close = xml.indexOf(`</${name}>`, from);
  return close === -1 ? undefined : decodeXml(xml.slice(from, close));
}

function parseListing(xml: string) {
  const entries = xml
    .split("<Contents>")
    .slice(1)
    .flatMap((part): BlobEntry[] => {
      const key = tagText(part, "Key");
      if (key === undefined) return [];
      return [
        {
          key,
          bytes: Number(tagText(part, "Size") ?? "0"),
          modifiedAt: Date.parse(tagText(part, "LastModified") ?? "") || 0,
        },
      ];
    });
  return {
    entries,
    nextToken:
      tagText(xml, "IsTruncated") === "true"
        ? tagText(xml, "NextContinuationToken")
        : undefined,
  };
}

function missingSetting() {
  return new PortError(
    "blob.not_configured",
    "The S3 store is not configured."
  );
}

function failed(response: Response) {
  return new PortError(
    "blob.status",
    `The store answered ${String(response.status)}.`
  );
}

export function createS3BlobPort(deps: AdapterDeps): BlobPort {
  function settings() {
    const {
      BLOB_S3_ENDPOINT: endpoint,
      BLOB_S3_BUCKET: bucket,
      BLOB_S3_REGION: region,
      BLOB_S3_ACCESS_KEY_ID: accessKeyId,
      BLOB_S3_SECRET_ACCESS_KEY: secretAccessKey,
    } = deps.env;
    if (!endpoint || !bucket || !region || !accessKeyId || !secretAccessKey) {
      throw missingSetting();
    }
    return { endpoint, bucket, region, accessKeyId, secretAccessKey };
  }

  function urlFor(key: string | undefined) {
    const { endpoint, bucket } = settings();
    const base = endpoint.replace(/\/$/u, "");
    if (key === undefined) return new URL(`${base}/${bucket}`);
    assertBlobKey(key);
    return new URL(`${base}/${bucket}/${key}`);
  }

  async function attempt(
    method: string,
    url: URL,
    body: Uint8Array | undefined,
    headers: Readonly<Record<string, string>>,
    ctl: Ctl
  ) {
    const { region, accessKeyId, secretAccessKey } = settings();
    const signed = signS3Request(
      {
        method,
        url,
        headers,
        payloadSha256: sha256Hex(body ?? ""),
      },
      { accessKeyId, secretAccessKey },
      region,
      new Date(deps.now())
    );
    return deps.fetch(url, {
      method,
      headers: signed,
      // A redirect would send a person's bytes to a host nobody chose.
      redirect: "error",
      // A view of the bytes, which `fetch` takes as is. Nothing here copies a photo.
      body: body === undefined ? null : Buffer.from(body),
      signal: AbortSignal.any([
        ctl.signal,
        AbortSignal.timeout(requestLimitMs),
      ]),
    });
  }

  /** An idempotent request, tried again on what a store says is passing. */
  async function send(
    method: string,
    url: URL,
    ctl: Ctl,
    options: {
      readonly body?: Uint8Array;
      readonly headers?: Readonly<Record<string, string>>;
    } = {}
  ): Promise<Response> {
    const headers = options.headers ?? {};
    /* oxlint-disable eslint/no-await-in-loop -- Each try waits for the one before it. */
    for (let tries = 0; ; tries += 1) {
      const waitMs = retryWaitsMs[tries];
      ctl.signal.throwIfAborted();
      if (ctl.deadlineAt !== undefined && deps.now() > ctl.deadlineAt) {
        throw new PortDeadlineError();
      }
      try {
        const response = await attempt(method, url, options.body, headers, ctl);
        const passing = response.status === 429 || response.status >= 500;
        if (!passing || waitMs === undefined) return response;
        await response.body?.cancel();
      } catch (cause) {
        if (ctl.signal.aborted) throw cause;
        if (waitMs === undefined) {
          throw new PortError("blob.unreachable", "The store did not answer.", {
            cause,
          });
        }
      }
      await wait(waitMs, undefined, { signal: ctl.signal });
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  async function listAll(prefix: string, ctl: Ctl) {
    assertBlobKey(prefix);
    const found: BlobEntry[] = [];
    let token: string | undefined;
    /* oxlint-disable eslint/no-await-in-loop -- A listing is read one page at a time. */
    do {
      const url = urlFor(undefined);
      url.searchParams.set("list-type", "2");
      url.searchParams.set("prefix", `${prefix}/`);
      if (token) url.searchParams.set("continuation-token", token);
      const response = await send("GET", url, ctl);
      if (!response.ok) throw failed(response);
      const page = parseListing(await response.text());
      found.push(...page.entries);
      token = page.nextToken;
    } while (token);
    /* oxlint-enable eslint/no-await-in-loop */
    return found;
  }

  async function deleteOne(key: string, ctl: Ctl) {
    const response = await send("DELETE", urlFor(key), ctl);
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) throw failed(response);
  }

  return {
    async put(key, bytes, options, ctl) {
      const response = await send("PUT", urlFor(key), ctl, {
        body: bytes,
        headers: options.mediaType ? { "content-type": options.mediaType } : {},
      });
      await response.body?.cancel();
      if (!response.ok) throw failed(response);
    },

    async get(key, ctl) {
      const response = await send("GET", urlFor(key), ctl);
      if (response.status === 404) {
        await response.body?.cancel();
        return undefined;
      }
      if (!response.ok) throw failed(response);
      return new Uint8Array(await response.arrayBuffer());
    },

    delete: deleteOne,

    list: listAll,

    async deletePrefix(prefix, ctl) {
      const entries = await listAll(prefix, ctl);
      /* oxlint-disable eslint/no-await-in-loop -- A few at a time, so a big purge does not trip a rate limit. */
      for (let start = 0; start < entries.length; start += deleteBatch) {
        await Promise.all(
          entries
            .slice(start, start + deleteBatch)
            .map((entry) => deleteOne(entry.key, ctl))
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return entries.length;
    },

    // CopyObject: the store copies within the bucket, so no byte comes through here (C3A5).
    async copy(from, to, ctl) {
      assertBlobKey(from);
      const { bucket } = settings();
      const response = await send("PUT", urlFor(to), ctl, {
        headers: {
          "x-amz-copy-source": `/${bucket}/${from
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/")}`,
        },
      });
      if (response.status === 404) {
        await response.body?.cancel();
        throw new PortError("blob.not_found", "There is no such object.");
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw failed(response);
      }
      // S3 can answer 200 and still say in its body that the copy failed.
      const body = await response.text();
      if (body.includes("<Error>")) {
        throw new PortError("blob.status", "The store refused the copy.");
      }
    },
  };
}
