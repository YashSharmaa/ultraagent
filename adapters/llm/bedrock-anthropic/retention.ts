/**
 * Bedrock's retention mode is a setting per Region on the account, not a request field, so
 * there is nothing to put on a call that would carry it. What the code can do instead is
 * ask, and refuse to send a person's words until the answer is `none`. It asks through the
 * control plane because the runtime endpoint has no such route.
 */
import { AwsV4Signer } from "aws4fetch";
import { z } from "zod";
import { PortError } from "@core/ports/common";

/** A setting like this changes rarely, and a change has to be noticed soon. */
const verifiedForMs = 5 * 60 * 1000;

const retentionSchema = z.looseObject({ mode: z.string() });

export function retentionGuard(options: {
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly fetch: typeof fetch;
  readonly now: () => number;
}) {
  let verifiedAt: number | undefined;
  let checking: Promise<void> | undefined;

  const check = async () => {
    const url = `https://bedrock.${options.region}.amazonaws.com/data-retention`;
    const signed = await new AwsV4Signer({
      url,
      method: "GET",
      region: options.region,
      service: "bedrock",
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
    }).sign();
    const response = await options.fetch(url, {
      method: "GET",
      headers: signed.headers,
    });
    if (!response.ok) {
      throw new PortError(
        "bedrock.retention_unverified",
        `Could not read the retention mode (HTTP ${String(response.status)}).`,
        { retryable: true }
      );
    }
    const { mode } = retentionSchema.parse(await response.json());
    if (mode !== "none") {
      throw new PortError(
        "bedrock.retention_not_none",
        `This Region's retention mode is "${mode}", and it has to be "none".`,
        { retryable: true }
      );
    }
    verifiedAt = options.now();
  };

  return async () => {
    if (
      verifiedAt !== undefined &&
      options.now() - verifiedAt < verifiedForMs
    ) {
      return;
    }
    checking ??= check().finally(() => {
      checking = undefined;
    });
    await checking;
  };
}
