/**
 * A write-once store on S3 Object Lock. Each object goes up in compliance mode with a retain
 * date and a checksum, refuses to replace anything that is there already, and is read back to
 * confirm the lock took, because a store that quietly ignored those headers would look the same
 * until the day someone needed the promise. AWS's documentation is the source for all of this,
 * and it has only met a fake: no bucket exists.
 */
import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import type { AnchorPort } from "@core/ports/anchor";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";

const requestLimitMs = 20_000;
const safeKey = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/u;

function statusError(response: Response) {
  return new PortError(
    "anchor.status",
    `The store answered ${String(response.status)}.`,
    { retryable: response.status >= 500 }
  );
}

function decodeXml(text: string) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function tagValues(xml: string, name: string) {
  return xml
    .split(`<${name}>`)
    .slice(1)
    .map((part) => decodeXml(part.split(`</${name}>`)[0] ?? ""));
}

export function createS3ObjectLockAnchorPort(deps: AdapterDeps): AnchorPort {
  const settings = () => {
    const {
      AUDIT_ANCHOR_S3_ENDPOINT: endpoint,
      AUDIT_ANCHOR_S3_BUCKET: bucket,
      AUDIT_ANCHOR_S3_REGION: region,
      AUDIT_ANCHOR_S3_ACCESS_KEY_ID: accessKeyId,
      AUDIT_ANCHOR_S3_SECRET_ACCESS_KEY: secretAccessKey,
    } = deps.env;
    if (!endpoint || !bucket || !region || !accessKeyId || !secretAccessKey) {
      throw new PortError(
        "anchor.not_configured",
        "The anchor bucket is not configured.",
        { retryable: true }
      );
    }
    return { endpoint, bucket, region, accessKeyId, secretAccessKey };
  };

  const urlFor = (key?: string) => {
    const { endpoint, bucket } = settings();
    const base = `${endpoint.replace(/\/$/u, "")}/${bucket}`;
    if (key === undefined) return new URL(base);
    if (!safeKey.test(key) || key.includes("..")) {
      throw new PortError(
        "anchor.bad_key",
        "That is not a key this store takes."
      );
    }
    return new URL(`${base}/${key}`);
  };

  const send = async (
    method: string,
    url: URL,
    ctl: Ctl,
    options: {
      readonly body?: Uint8Array;
      readonly headers?: Readonly<Record<string, string>>;
    } = {}
  ) => {
    const { region, accessKeyId, secretAccessKey } = settings();
    const signed = await new AwsClient({
      accessKeyId,
      secretAccessKey,
      region,
      service: "s3",
    }).sign(url, {
      method,
      headers: options.headers,
      body: options.body ? Buffer.from(options.body) : undefined,
    });
    return deps.fetch(signed, {
      // A redirect would send this to a bucket nobody attested to.
      redirect: "error",
      signal: AbortSignal.any([
        ctl.signal,
        AbortSignal.timeout(requestLimitMs),
      ]),
    });
  };

  return {
    async put(key, document, { retainUntil }, ctl) {
      const url = urlFor(key);
      const response = await send("PUT", url, ctl, {
        body: document,
        headers: {
          "content-type": "application/json",
          // S3 refuses a write with a retention date and no checksum.
          "x-amz-checksum-sha256": createHash("sha256")
            .update(document)
            .digest("base64"),
          "x-amz-object-lock-mode": "COMPLIANCE",
          "x-amz-object-lock-retain-until-date": retainUntil,
          // Written once. Writing a key again would be a new version over the old one.
          "if-none-match": "*",
        },
      });
      await response.body?.cancel();
      if (response.status === 412) {
        throw new PortError(
          "anchor.already_there",
          "That key has been written, and it is never written twice."
        );
      }
      if (!response.ok) throw statusError(response);

      // A store that ignored the headers would have said yes as well.
      const check = await send("HEAD", url, ctl);
      await check.body?.cancel();
      if (!check.ok) throw statusError(check);
      const mode = check.headers.get("x-amz-object-lock-mode");
      const until = check.headers.get("x-amz-object-lock-retain-until-date");
      if (mode !== "COMPLIANCE" || !until) {
        throw new PortError(
          "anchor.not_locked",
          "The store took that object and did not lock it."
        );
      }
      return { key, lockedUntil: until };
    },

    async get(key, ctl) {
      const response = await send("GET", urlFor(key), ctl);
      if (response.status === 404) {
        await response.body?.cancel();
        return undefined;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw statusError(response);
      }
      return new Uint8Array(await response.arrayBuffer());
    },

    async list(prefix, ctl) {
      const keys: string[] = [];
      let token: string | undefined;
      /* oxlint-disable eslint/no-await-in-loop -- A listing is read one page at a time. */
      do {
        const url = urlFor();
        url.searchParams.set("list-type", "2");
        url.searchParams.set("prefix", `${prefix}/`);
        if (token) url.searchParams.set("continuation-token", token);
        const response = await send("GET", url, ctl);
        if (!response.ok) {
          await response.body?.cancel();
          throw statusError(response);
        }
        const xml = await response.text();
        keys.push(...tagValues(xml, "Key"));
        token = xml.includes("<IsTruncated>true</IsTruncated>")
          ? tagValues(xml, "NextContinuationToken")[0]
          : undefined;
      } while (token);
      /* oxlint-enable eslint/no-await-in-loop */
      return keys;
    },
  };
}
