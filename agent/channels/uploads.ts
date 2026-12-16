/**
 * Where an upload link lands (decision HX19), on the files host, under `/files/` as every made file
 * is, so the edge already sends it here. The page itself spends nothing; its script's first request
 * spends the link, and every part after that carries the session secret it was given, in a header
 * no form or other site can send. Each part goes straight into their conversation's kept files in
 * the market's bucket, and the last request seals them into one file, named by its hash.
 *
 * Nobody is told whether a link was ever any good: a bad one and a spent one get the same answer.
 */
import { defineChannel, GET, POST, PUT } from "eve/channels";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { brandName } from "@core/brand/mark";
import { ownEntry } from "@core/control-plane/decide";
import type { Ctl } from "@core/ports/common";
import { failureTagOf } from "@core/telemetry/sanitize";
import { noteComputeFile } from "@agent/lib/compute/file-metrics";
import {
  finishUpload,
  linkIsOpen,
  putUploadPart,
  startUpload,
  uploadLinkLimits,
} from "@agent/lib/compute/large-intake/links";
import {
  pageActionHeader,
  sessionHeader,
  uploadPageHeaders,
  uploadPageHtml,
} from "@agent/lib/compute/large-intake/page";

const quiet = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};

/** What a request is told: nothing, the session the page sends parts with, or that it is kept. */
type Answered =
  | {
      readonly session: string;
      readonly partBytes: number;
      readonly maxBytes: number;
    }
  | { readonly kept: true };

function answer(status: number, body?: Answered) {
  return body === undefined
    ? new Response(null, { status, headers: quiet })
    : Response.json(body, { status, headers: quiet });
}

/** A market this deployment has, or undefined: an address is never trusted to name one. */
function marketOf(raw: string | undefined) {
  if (raw === undefined || !/^[a-z][a-z0-9-]{1,15}$/u.test(raw))
    return undefined;
  return ownEntry(controlPlane.markets, raw) === undefined ? undefined : raw;
}

function storeOf(market: string) {
  return productionComposition.stackFor(market, { asDeployment: true }).blob;
}

function ctlFor(market: string, ms: number): Ctl {
  return { market, signal: AbortSignal.timeout(ms) };
}

/** A request from the page's own script: a header no form can send, from no other site. */
function fromThePage(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return (
    request.headers.get(pageActionHeader) === "1" &&
    (site === null || site === "same-origin")
  );
}

/** A part's bytes, read only as far as a part may go. */
async function bodyUpTo(request: Request, most: number) {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > most) return "too_big" as const;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A body is read one chunk at a time. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > most) {
      await reader.cancel();
      return "too_big" as const;
    }
    chunks.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return new Uint8Array(Buffer.concat(chunks));
}

/** What the page says it sent, when it is done. */
const doneSchema = z.object({
  parts: z.number().int().positive(),
  bytes: z.number().int().positive(),
  extension: z.string().max(8).optional(),
});

function doneFacts(bytes: Uint8Array) {
  try {
    return doneSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)))
      .data;
  } catch {
    return undefined;
  }
}

function failed(where: "page" | "start" | "part" | "done", cause: unknown) {
  console.error(`[uploads] ${where} failed: ${failureTagOf(cause)}`);
  return answer(503);
}

export default defineChannel({
  routes: [
    GET("/files/upload/:market/:token", async (_request, { params }) => {
      const market = marketOf(params.market);
      try {
        const open =
          market !== undefined &&
          (await linkIsOpen(
            storeOf(market),
            params.token ?? "",
            ctlFor(market, 5000)
          ));
        return new Response(
          uploadPageHtml({ brand: brandName(controlPlane), open }),
          {
            status: open ? 200 : 410,
            headers: uploadPageHeaders,
          }
        );
      } catch (cause) {
        return failed("page", cause);
      }
    }),
    POST("/files/upload/:market/:token/start", async (request, { params }) => {
      const market = marketOf(params.market);
      if (!fromThePage(request) || market === undefined) return answer(403);
      try {
        const started = await startUpload(
          storeOf(market),
          params.token ?? "",
          ctlFor(market, 5000)
        );
        if (!started) return answer(410);
        noteComputeFile({
          market,
          kind: "upload",
          outcome: "ok",
          type: "started",
        });
        return answer(200, started);
      } catch (cause) {
        return failed("start", cause);
      }
    }),
    PUT(
      "/files/upload/:market/:token/part/:index",
      async (request, { params }) => {
        const market = marketOf(params.market);
        const session = request.headers.get(sessionHeader) ?? "";
        const index = Number(params.index);
        if (
          !fromThePage(request) ||
          market === undefined ||
          !/^\d{1,6}$/u.test(params.index ?? "")
        ) {
          return answer(403);
        }
        try {
          const bytes = await bodyUpTo(request, uploadLinkLimits.partBytes);
          if (bytes === "too_big") return answer(413);
          const kept = await putUploadPart(
            storeOf(market),
            { token: params.token ?? "", session, index, bytes },
            ctlFor(market, 60_000)
          );
          if (kept === "too_big") return answer(413);
          return kept === "kept" ? answer(204) : answer(403);
        } catch (cause) {
          return failed("part", cause);
        }
      }
    ),
    POST("/files/upload/:market/:token/done", async (request, { params }) => {
      const market = marketOf(params.market);
      const session = request.headers.get(sessionHeader) ?? "";
      if (!fromThePage(request) || market === undefined) return answer(403);
      try {
        const said = await bodyUpTo(request, 1024);
        if (said === "too_big") return answer(413);
        const facts = doneFacts(said);
        if (!facts) return answer(400);
        const kept = await finishUpload(
          storeOf(market),
          {
            token: params.token ?? "",
            session,
            parts: facts.parts,
            bytes: facts.bytes,
            extension: facts.extension,
          },
          ctlFor(market, 10 * 60_000)
        );
        if (!kept) {
          noteComputeFile({
            market,
            kind: "upload",
            outcome: "refused",
            type: "incomplete",
          });
          return answer(400);
        }
        noteComputeFile({
          market,
          kind: "upload",
          outcome: "ok",
          type: "sealed",
        });
        return answer(200, { kept: true });
      } catch (cause) {
        return failed("done", cause);
      }
    }),
  ],
});
