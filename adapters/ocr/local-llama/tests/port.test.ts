/**
 * Local OCR's wire (MX13): a page goes only to an address on this machine or its private network,
 * each model is asked in its card's own words for text or for a table, and a reply without text
 * is refused. A fake fetch stands in for `llama-server`; nothing leaves the test.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dataHandlingSchema } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import { localOcrHandling } from "../handling";
import { createLocalOcr } from "../port";

const image = {
  bytes: new Uint8Array([137, 80, 78, 71]),
  mimeType: "image/png" as const,
};

/** What the adapter sends, read back as the server would. */
const sentSchema = z.looseObject({
  temperature: z.number(),
  messages: z.array(
    z.object({
      role: z.string(),
      content: z.array(
        z.looseObject({
          type: z.string(),
          text: z.string().optional(),
          image_url: z.object({ url: z.string() }).optional(),
        })
      ),
    })
  ),
});
type Sent = z.infer<typeof sentSchema>;

/** What `llama-server` answers a chat completion with, or a broken answer. */
interface Reply {
  readonly choices: readonly {
    readonly message: { readonly content: string };
  }[];
}

function recordingFetch(reply: Reply) {
  const calls: { url: string; body: Sent }[] = [];
  const fake: typeof fetch = (input, init) => {
    calls.push({
      url: input instanceof Request ? input.url : input.toString(),
      body: sentSchema.parse(JSON.parse(z.string().parse(init?.body))),
    });
    return Promise.resolve(Response.json(reply));
  };
  return { fetch: fake, calls };
}

const answer = { choices: [{ message: { content: " Total 1,234.00 " } }] };

function promptOf(body: Sent | undefined) {
  const parts = body?.messages[0]?.content ?? [];
  return {
    text: parts.find((part) => part.type === "text")?.text,
    image: parts.find((part) => part.type === "image_url")?.image_url?.url,
  };
}

describe("local OCR", () => {
  it("asks PaddleOCR-VL by default, in its own words, and trims the reading", async () => {
    const { fetch, calls } = recordingFetch(answer);
    let clock = 1000;
    const ocr = createLocalOcr({
      env: { OCR_LOCAL_URL: "http://127.0.0.1:61504" },
      fetch,
      now: () => (clock += 250),
    });
    const text = await ocr.read(image, "text");
    const table = await ocr.read(image, "table");
    expect(calls[0]?.url).toBe("http://127.0.0.1:61504/v1/chat/completions");
    expect(promptOf(calls[0]?.body).text).toBe("OCR:");
    expect(promptOf(calls[1]?.body).text).toBe("Table Recognition:");
    expect(promptOf(calls[0]?.body).image).toBe(
      "data:image/png;base64,iVBORw=="
    );
    expect(calls[0]?.body.temperature).toBe(0);
    expect(text).toEqual({
      text: "Total 1,234.00",
      ms: 250,
      model: "paddleocr-vl-1.6",
    });
    expect(table.model).toBe("paddleocr-vl-1.6");
  });

  it("asks GLM-OCR in its own words when chosen", async () => {
    const { fetch, calls } = recordingFetch(answer);
    const ocr = createLocalOcr({
      env: {
        OCR_LOCAL_URL: "http://10.0.4.7:8080",
        OCR_LOCAL_MODEL: "glm-ocr",
      },
      fetch,
      now: () => 0,
    });
    await ocr.read(image, "text");
    expect(promptOf(calls[0]?.body).text).toBe("Text Recognition:");
    expect(ocr.model).toBe("glm-ocr-q8_0");
  });

  it("sends tables to the table server, in its model's words, when one is set", async () => {
    const { fetch, calls } = recordingFetch(answer);
    const ocr = createLocalOcr({
      env: {
        OCR_LOCAL_URL: "http://127.0.0.1:61504",
        OCR_LOCAL_TABLE_URL: "http://127.0.0.1:61503",
      },
      fetch,
      now: () => 0,
    });
    const text = await ocr.read(image, "text");
    const table = await ocr.read(image, "table");
    expect(calls.map((call) => call.url)).toEqual([
      "http://127.0.0.1:61504/v1/chat/completions",
      "http://127.0.0.1:61503/v1/chat/completions",
    ]);
    expect(promptOf(calls[1]?.body).text).toBe("Table Recognition:");
    expect([text.model, table.model, ocr.model]).toEqual([
      "paddleocr-vl-1.6",
      "glm-ocr-q8_0",
      "paddleocr-vl-1.6+glm-ocr-q8_0",
    ]);
  });

  it("never sends a table to a table server off this machine", async () => {
    const { fetch, calls } = recordingFetch(answer);
    const ocr = createLocalOcr({
      env: {
        OCR_LOCAL_URL: "http://127.0.0.1:61504",
        OCR_LOCAL_TABLE_URL: "https://x.example.com",
      },
      fetch,
      now: () => 0,
    });
    await expect(ocr.read(image, "table")).rejects.toBeInstanceOf(PortError);
    expect(calls).toEqual([]);
  });

  it("never sends a page to an address off this machine", async () => {
    const { fetch, calls } = recordingFetch(answer);
    const ocr = createLocalOcr({
      env: { OCR_LOCAL_URL: "https://ocr.example.com" },
      fetch,
      now: () => 0,
    });
    await expect(ocr.read(image, "text")).rejects.toBeInstanceOf(PortError);
    expect(calls).toEqual([]);
  });

  it("refuses a reply with no text", async () => {
    const { fetch } = recordingFetch({ choices: [] });
    const ocr = createLocalOcr({
      env: { OCR_LOCAL_URL: "http://127.0.0.1:61504" },
      fetch,
      now: () => 0,
    });
    await expect(ocr.read(image, "text")).rejects.toBeInstanceOf(PortError);
  });

  it("declares its data handling to the schema: first-party, no training, nothing kept", () => {
    const parsed = dataHandlingSchema.parse({
      ...localOcrHandling,
      port: "document",
    });
    expect(parsed.adapterId).toBe("local-llama-ocr");
    expect(parsed.training.usesContentByDefault).toBe(false);
    expect(parsed.retention.defaultContentDays).toBe(0);
  });
});
