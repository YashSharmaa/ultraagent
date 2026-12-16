/**
 * An RFC 5322 message read back into its parts, as a mail server would, so a test can say what
 * really went: each part's headers, and its body with its transfer encoding undone. Only what our
 * own adapters write: `multipart/mixed` one level deep, `8bit` and `base64` parts (F93).
 */
export interface MimePart {
  readonly headers: Readonly<Record<string, string>>;
  readonly bytes: Uint8Array;
  readonly text: string;
}

function headersOf(block: string) {
  const unfolded = block.replaceAll(/\r\n[ \t]+/gu, " ");
  return Object.fromEntries(
    unfolded
      .split("\r\n")
      .filter((line) => line.includes(":"))
      .map((line) => {
        const at = line.indexOf(":");
        return [
          line.slice(0, at).trim().toLowerCase(),
          line.slice(at + 1).trim(),
        ];
      })
  );
}

function partOf(raw: string): MimePart {
  const split = raw.indexOf("\r\n\r\n");
  const headers = headersOf(split === -1 ? raw : raw.slice(0, split));
  const body = split === -1 ? "" : raw.slice(split + 4);
  const bytes =
    headers["content-transfer-encoding"]?.toLowerCase() === "base64"
      ? new Uint8Array(Buffer.from(body.replaceAll(/\s+/gu, ""), "base64"))
      : new Uint8Array(Buffer.from(body, "utf8"));
  return { headers, bytes, text: Buffer.from(bytes).toString("utf8") };
}

/** The message's own headers, and its parts: one for a plain message, each for a multipart one. */
export function mimeParts(message: string) {
  const top = partOf(message);
  const boundary = /boundary="([^"]+)"/u.exec(
    top.headers["content-type"] ?? ""
  )?.[1];
  if (boundary === undefined) return { headers: top.headers, parts: [top] };
  const pieces = message.split(`--${boundary}`);
  return {
    headers: top.headers,
    parts: pieces
      .slice(1, -1)
      .map((piece) =>
        partOf(piece.replace(/^\r\n/u, "").replace(/\r\n$/u, ""))
      ),
  };
}
