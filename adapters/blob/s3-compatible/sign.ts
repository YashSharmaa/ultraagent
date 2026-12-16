/**
 * AWS Signature Version 4, which every S3-compatible store takes. It is short enough to
 * own, and owning it means every request goes through the composition's egress path,
 * which the vendor SDK would step around. Checked against AWS's published examples.
 */
import { createHash, createHmac } from "node:crypto";

export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface SignableRequest {
  readonly method: string;
  readonly url: URL;
  /** Lower-case names. Every one of them gets signed, along with `host`. */
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadSha256: string;
}

export function sha256Hex(data: Uint8Array | string) {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Uint8Array | string, data: string) {
  return createHmac("sha256", key).update(data).digest();
}

/** RFC 3986, which is what S3 expects and `encodeURIComponent` is nearly. */
function encodeQueryPart(value: string) {
  return encodeURIComponent(value).replaceAll(
    /[!'()*]/gu,
    (char) => `%${char.codePointAt(0)?.toString(16).toUpperCase() ?? ""}`
  );
}

function canonicalQuery(url: URL) {
  return [...url.searchParams.entries()]
    .map(([name, value]) => [encodeQueryPart(name), encodeQueryPart(value)])
    .toSorted(([left = ""], [right = ""]) =>
      left < right ? -1 : left > right ? 1 : 0
    )
    .map(([name, value]) => `${name ?? ""}=${value ?? ""}`)
    .join("&");
}

/** The `Authorization` header and the two headers it depends on. */
export function signS3Request(
  request: SignableRequest,
  credentials: S3Credentials,
  region: string,
  at: Date
) {
  const stamp = at.toISOString().replaceAll(/[-:]|\.\d{3}/gu, "");
  const day = stamp.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const signed = {
    ...request.headers,
    host: request.url.host,
    "x-amz-content-sha256": request.payloadSha256,
    "x-amz-date": stamp,
  };
  const headers = Object.entries(signed).toSorted(([left], [right]) =>
    left < right ? -1 : 1
  );
  const names = headers.map(([name]) => name);
  const canonical = [
    request.method,
    request.url.pathname,
    canonicalQuery(request.url),
    ...headers.map(([name, value]) => `${name}:${value.trim()}`),
    "",
    names.join(";"),
    request.payloadSha256,
  ].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonical)].join(
    "\n"
  );
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), "s3"),
    "aws4_request"
  );
  const signature = hmac(signingKey, toSign).toString("hex");
  return {
    ...signed,
    authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope},SignedHeaders=${names.join(";")},Signature=${signature}`,
  };
}
