/**
 * Local OCR on this machine, served by llama.cpp's `llama-server` (MIT) with a document model's
 * vendor GGUF and its vision projector (MX13): PaddleOCR-VL 1.6 (Apache-2.0) by default, or
 * GLM-OCR (MIT). `scripts/local-models/serve.ts` starts them. The address is the operator's, from
 * `OCR_LOCAL_URL`, and must be on this machine or its private network: anything else is refused
 * before the page is sent, since this adapter's promise is that no vendor sees the page. Since
 * round l12 the product reads pages on OpenAI (`adapters/ocr/openai-vision`, LO1), and this one
 * serves the test lanes and a way back (L4).
 *
 * Tables may go to a second server (`OCR_LOCAL_TABLE_URL`, `OCR_LOCAL_TABLE_MODEL`), because the
 * two models are best at different things here (MX15): PaddleOCR-VL read Devanagari with a 5%
 * letter error rate against GLM-OCR's 31%, and GLM-OCR read every statement row of 1,203 against
 * PaddleOCR-VL's 1,183.
 *
 * Each model is asked in its own words, as its card gives them: PaddleOCR-VL "OCR:" and "Table
 * Recognition:", GLM-OCR "Text Recognition:" and "Table Recognition:".
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { OcrMode, OcrPort } from "@core/ports/ocr";

const ocrModels = {
  "paddleocr-vl": {
    name: "paddleocr-vl-1.6",
    prompts: { text: "OCR:", table: "Table Recognition:" },
  },
  "glm-ocr": {
    name: "glm-ocr-q8_0",
    prompts: { text: "Text Recognition:", table: "Table Recognition:" },
  },
} as const satisfies Record<
  string,
  { name: string; prompts: Record<OcrMode, string> }
>;
type OcrModelId = keyof typeof ocrModels;

/** A full statement page takes seconds here; past this the server is stuck. */
const readLimitMs = 120_000;
/** A dense statement page is about 2,500 tokens of table. */
const maxTokens = 6000;

/**
 * Loopback, or a private IPv4 address written out. Never a name other than `localhost`: a one-word
 * name is not proof of a private network, since DNS can answer it with a public address (`uz`
 * does), and then a person's words would leave this machine (decision R3BY3).
 */
function isPrivateEndpoint(address: string) {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (host === "localhost" || host === "::1") return true;
  const four = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (four) {
    const [a, b] = [Number(four[1]), Number(four[2])];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return false;
}

const replySchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string() }) }))
    .min(1),
});

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x80_00) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x80_00));
  }
  return btoa(binary);
}

/**
 * Once more on a connection the server had already closed (as the memory-search adapter, MX2):
 * the composition keeps connections open longer than `llama-server` does. A read is safe to send
 * twice; an abort or a timeout is never retried.
 */
async function fetchOnceMore(
  fetcher: typeof fetch,
  url: URL,
  init: RequestInit
) {
  try {
    return await fetcher(url, { ...init, redirect: "error" });
  } catch (error) {
    if (!(error instanceof TypeError) || init.signal?.aborted === true) {
      throw error;
    }
    return fetcher(url, { ...init, redirect: "error" });
  }
}

function modelFrom(
  chosen: string | undefined,
  fallback: OcrModelId
): OcrModelId {
  return chosen === "glm-ocr" || chosen === "paddleocr-vl" ? chosen : fallback;
}

export function createLocalOcr(
  deps: Pick<AdapterDeps, "env" | "fetch" | "now">
): OcrPort {
  const textModel =
    ocrModels[modelFrom(deps.env.OCR_LOCAL_MODEL, "paddleocr-vl")];
  const tableAddress = deps.env.OCR_LOCAL_TABLE_URL;
  const tableModel =
    tableAddress === undefined || tableAddress === ""
      ? textModel
      : ocrModels[modelFrom(deps.env.OCR_LOCAL_TABLE_MODEL, "glm-ocr")];
  const serverFor = (mode: OcrMode) =>
    mode === "table" && tableModel !== textModel
      ? { address: tableAddress, model: tableModel }
      : { address: deps.env.OCR_LOCAL_URL, model: textModel };
  return {
    model:
      tableModel === textModel
        ? textModel.name
        : `${textModel.name}+${tableModel.name}`,
    async read(image, mode, call) {
      const { address, model } = serverFor(mode);
      if (address === undefined || !isPrivateEndpoint(address)) {
        throw new PortError(
          "ocr.endpoint",
          "The local OCR address is missing or not on this machine.",
          { retryable: false }
        );
      }
      const url = new URL(
        "v1/chat/completions",
        address.endsWith("/") ? address : `${address}/`
      );
      const limit = AbortSignal.timeout(readLimitMs);
      const started = deps.now();
      const response = await fetchOnceMore(deps.fetch, url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          temperature: 0,
          max_tokens: maxTokens,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${image.mimeType};base64,${base64(image.bytes)}`,
                  },
                },
                { type: "text", text: model.prompts[mode] },
              ],
            },
          ],
        }),
        signal: call?.signal ? AbortSignal.any([call.signal, limit]) : limit,
      });
      if (!response.ok) {
        throw new PortError(
          "ocr.unavailable",
          `The local OCR answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const parsed = replySchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new PortError(
          "ocr.malformed",
          "The local OCR's reply had no text.",
          { retryable: false }
        );
      }
      return {
        text: parsed.data.choices[0]?.message.content.trim() ?? "",
        ms: deps.now() - started,
        model: model.name,
      };
    },
  };
}
