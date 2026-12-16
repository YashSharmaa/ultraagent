/**
 * The page reader for a message's pictures (MS item 7, F98; decisions WMS8 to WMS10, LO1). On for
 * the founders at `internal` (FD1), off elsewhere, and only where the market lists a page reader
 * that is available. Every read is timed (`ocr.read_ms`, by outcome) and bounded by
 * `localOcrConfig.readBudgetMs`, and a read past it marks the host stuck for the rest of the
 * message, so a stuck host costs a message that much, and then the picture goes on as before. All
 * of one message's reads stay within `messageBudgetMs`, room for a scanned statement's pages (CWS6).
 */
import { localOcrConfig } from "@config/settings";
import { ownEntry } from "@core/control-plane/decide";
import type { Ctl } from "@core/ports/common";
import type { OcrPort } from "@core/ports/ocr";
import { productionComposition } from "@compose/production";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** The reader and its thresholds for this message, or undefined: then pictures go as they did. */
export async function pictureReaderFor(stack: Pick<Stack, "ocr">, ctl: Ctl) {
  try {
    const { plane } = await productionComposition.source.effective();
    const on =
      ownEntry(plane.markets, ctl.market)?.status === "internal"
        ? localOcrConfig.enabled.internal
        : localOcrConfig.enabled.otherwise;
    if (!on) return undefined;
    const bounded: Ctl = {
      ...ctl,
      signal: AbortSignal.any([
        ctl.signal,
        AbortSignal.timeout(localOcrConfig.messageBudgetMs),
      ]),
    };
    const reader = await stack.ocr.reader(bounded);
    if (!reader) return undefined;
    /** A read past its budget: the host is taken as stuck for the rest of this message (CWS6). */
    let stuck = false;
    const timed: OcrPort = {
      model: reader.model,
      async read(image, mode, call) {
        if (stuck) {
          throw new Error(
            "The page reader ran past its budget on this message."
          );
        }
        const own = AbortSignal.timeout(localOcrConfig.readBudgetMs);
        const signal = call?.signal ? AbortSignal.any([call.signal, own]) : own;
        const started = performance.now();
        const label = (outcome: "ok" | "failed") => {
          traceMetric("ocr.read_ms", performance.now() - started, {
            market: ctl.market,
            kind: mode,
            outcome,
          });
        };
        try {
          const reading = await reader.read(image, mode, { signal });
          label("ok");
          return reading;
        } catch (cause) {
          label("failed");
          if (own.aborted) stuck = true;
          throw cause;
        }
      },
    };
    return {
      ocr: timed,
      pictureReading: {
        minChars: localOcrConfig.minChars,
        minFigures: localOcrConfig.minFigures,
        scannedPdfPages: localOcrConfig.scannedPdfPages,
      },
    };
  } catch (cause) {
    logFailure("picture reader", cause);
    return undefined;
  }
}
